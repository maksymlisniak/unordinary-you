import type { D1Database, R2Bucket, Queue, ImagesBinding } from "@cloudflare/workers-types";
import { limits, type LimitsEnv } from "../limits";
import type { StoryFormat } from "../../shared/story";
import type { GenerationCostEnv } from "../credits/config";
import { errorFields, logFailure, logMilestone } from "../log";
import { StoryError } from "./log";
import { parsePlan, pictureCount, planOutcome, planOutput, stages, submission, usesReference, type StoryInput } from "./pipeline";

export type StoryMessage = { id: string; kind: "story" };
export type StoryBindings = GenerationCostEnv & LimitsEnv & {
  DB: D1Database; STORIES: R2Bucket; GENERATION_QUEUE: Queue<{ id: string; kind?: "story" }>;
  IMAGES?: ImagesBinding;
  FAL_KEY?: string; FAL_API_KEY?: string; MONTHLY_CREDITS?: string;
  STORY_RENDERER_URL?: string; STORY_RENDERER_TOKEN?: string;
};
type Job = { id: string; format: StoryFormat; stage: number; status: string; provider_id: string | null; attempts: number };

const now = () => Date.now();
const host = "https://queue.fal.run";
const limitBytes = 16 * 1024 * 1024;
const prefix = (id: string) => `stories/${id}/`;
export const storyKey = (id: string, stage: string) => prefix(id) + stage;
const terminal = ["ready", "unknown", "failed"];
/** A rejected plan is asked for again under the next name, so each paid submission keeps its own `<name>-request` receipt. */
const planAttempts = ["plan", "plan-2", "plan-3"];

async function bounded(response: Response, source: "Renderer" | "Media" | "Fal submission" | "Fal status" | "Fal result", max = limitBytes) {
  if (!response.ok || !response.body) throw new StoryError(`${source} response unavailable`, response.status);
  const blobs: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > max) throw new StoryError(`${source} response exceeded size limit`);
      blobs.push(new Uint8Array(item.value));
    }
  } finally { await reader.cancel().catch(() => undefined); } // expected on an already closed or failed stream
  return new Blob(blobs);
}

export async function nudgeStory(env: StoryBindings, id: string, delaySeconds = 0) {
  try { await env.GENERATION_QUEUE.send({ id, kind: "story" }, { delaySeconds }); }
  catch (error) { logFailure("story_enqueue_failed", { jobId: id, ...errorFields(error) }); } // the scheduled handler recovers the due D1 job
}

export async function maintainStories(env: StoryBindings) {
  const rows = await env.DB.prepare("SELECT id FROM story_jobs WHERE status NOT IN ('ready','failed','unknown') AND due_at <= ? ORDER BY due_at LIMIT 30")
    .bind(now()).all<{ id: string }>();
  await Promise.all(rows.results.map(row => nudgeStory(env, row.id)));
}

export async function processStory(env: StoryBindings, id: string) {
  const lease = crypto.randomUUID();
  const started = now();
  const job = await env.DB.prepare(`UPDATE story_jobs SET lease_id=?, due_at=?
    WHERE id=? AND due_at<=? AND status NOT IN ('ready','failed','unknown')
    RETURNING id,format,stage,status,provider_id,attempts`)
    .bind(lease, started + 180_000, id, started).first<Job>();
  if (!job) return;
  const group = stages[job.format][job.stage];
  const last = job.stage === stages[job.format].length - 1;
  const context = { jobId: id, format: job.format, stage: job.stage };
  let task = group[0];
  async function save(status: string, delay = 0, advance = false, submittingTask: string | null = null, attempts = job!.attempts): Promise<boolean> {
    const applied = (write: { meta: { changes: number } }) => {
      if (!write.meta.changes) logFailure("story_lease_lost", { ...context, status });
      return write.meta.changes > 0;
    };
    const transition = env.DB.prepare(`UPDATE story_jobs SET status=?,stage=stage+?,due_at=?,provider_id=?,attempts=?,lease_id=NULL
      WHERE id=? AND lease_id=?`).bind(status, Number(advance), now() + delay * 1000, submittingTask, attempts, id, lease);
    if (terminal.includes(status)) {
      // The glob includes unit reservations created before weighted pricing.
      const [, write] = await env.DB.batch([
        env.DB.prepare(`UPDATE credit_reservations SET status=?,updated_at=? WHERE status='reserved'
          AND (generation_id=? OR generation_id GLOB ?)
          AND user_id=(SELECT user_id FROM story_jobs WHERE id=? AND lease_id=?)`)
          .bind(status === "ready" ? "committed" : "released", now(), `story:${id}`, `story:${id}:[0-9]*`, id, lease),
        transition,
      ]);
      return applied(write);
    }
    const saved = applied(await transition.run());
    if (saved && delay <= 43_200) await nudgeStory(env, id, delay);
    return saved;
  }
  async function done() {
    if (await save(last ? "ready" : "pending", 0, true, null, 0)) logMilestone(last ? "story_ready" : "story_stage_completed", { ...context, tasks: group.join(",") });
  }
  async function end(status: "failed" | "unknown", reason: string, attempts = job!.attempts) {
    if (await save(status, 0, false, null, attempts)) logFailure(`story_${status}`, { ...context, task, reason, attempts });
  }
  const key = (name: string) => storyKey(id, name);
  // While a fal POST is in flight, provider_id names its task; without that task's receipt the request may have been paid for.
  if (job.status === "submitting") {
    task = job.provider_id ?? group[0];
    if (!await env.STORIES.head(key(`${task}-request`))) return end("unknown", "submission_receipt_missing");
    logFailure("story_submission_recovered", { ...context, task });
    return void await save("processing", 0, false, null, 0);
  }
  let submissionStarted = false;
  try {
    const missing: string[] = [];
    for (const name of group) if (!await env.STORIES.head(key(name))) missing.push(name);
    if (!missing.length) return done();
    const inputObject = await env.STORIES.get(key("input"));
    if (!inputObject) return await end("failed", "input_missing");
    if (job.status === "uploading") return void await save("pending");
    const input = JSON.parse(await inputObject.text()) as StoryInput;
    const planFile = group.includes("plan") ? null : await env.STORIES.get(key("plan"));
    const plan = planFile ? parsePlan(await planFile.text(), job.format) : undefined;

    if (group[0] === "export" || group[0] === "split") {
      const stage = group[0];
      const data = new FormData();
      data.set("format", job.format);
      if (job.format === "motionStory") data.set("shots", String(plan?.scenes.length ?? 4));
      const names = stage === "split" ? ["storyboard"] : job.format === "comicBook" ? ["plan", "cover", "page-1", "page-2"]
        : job.format === "childrensBook" ? ["plan", "cover", "split"] : ["split", "music"];
      let bytes = 0;
      for (const name of names) {
        const file = await env.STORIES.get(key(name));
        if (!file) throw new StoryError("Missing artifact");
        bytes += file.size;
        if (bytes > 30 * 1024 * 1024) throw new StoryError("Render inputs exceeded size limit");
        data.set(name, new Blob([await file.arrayBuffer()]), name);
      }
      const url = new URL(stage === "split" ? "/split" : "/render", env.STORY_RENDERER_URL);
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new StoryError("Renderer requires TLS");
      const result = await bounded(await fetch(url, { method: "POST", body: data, redirect: "error",
        headers: { Authorization: `Bearer ${env.STORY_RENDERER_TOKEN}` }, signal: AbortSignal.timeout(120_000) }), "Renderer");
      await env.STORIES.put(key(stage), await result.arrayBuffer(), { onlyIf: { etagDoesNotMatch: "*" } });
      return done();
    }

    let reference: string | undefined;
    if (usesReference(job.format) && !group.includes("plan") && !group.includes("reference")) {
      const asset = await env.STORIES.get(key("reference"));
      if (!asset || asset.size > limitBytes) throw new StoryError("Missing reference");
      reference = `data:image/png;base64,${new Uint8Array(await asset.arrayBuffer()).toBase64()}`;
    }
    const headers = { Authorization: `Key ${env.FAL_KEY || env.FAL_API_KEY}`, "Content-Type": "application/json" };
    async function fal(url: string, post?: object) {
      return fetch(url, { headers, ...(post ? { method: "POST", body: JSON.stringify(post) } : {}),
        redirect: "error", signal: AbortSignal.timeout(30_000) });
    }

    let waiting = false;
    for (const name of missing) {
      task = name;
      const { endpoint, payload } = submission(job.format, name, input, plan, reference);
      if (name === "plan") {
        // The rejection markers are the durable regeneration count: the first plan without one is current.
        let next: string | undefined;
        for (const attempt of planAttempts) if (!await env.STORIES.head(key(`${attempt}-rejected`))) { next = attempt; break; }
        if (!next) return await end("failed", "plan_regenerations_exhausted");
        task = next;
      }
      const receipt = await env.STORIES.get(key(`${task}-request`));
      if (!receipt) {
        const limit = limits(env);
        const reservation = await limit.reserve(started);
        if (reservation === "disabled") return await end("failed", "paid_generation_disabled");
        if (reservation === "exhausted") {
          if (waiting) break; // repeats on every poll, so only the deferral below is logged
          const utcDaySeconds = 86_400;
          const delay = utcDaySeconds - Math.floor(started / 1000) % utcDaySeconds;
          if (await save("pending", delay)) logFailure("story_daily_limit_deferred", { ...context, task, limit: limit.daily, delaySeconds: delay });
          return;
        }
        const marked = await env.DB.prepare("UPDATE story_jobs SET status='submitting',provider_id=? WHERE id=? AND lease_id=? AND due_at>?")
          .bind(task, id, lease, now()).run();
        if (!marked.meta.changes) return logFailure("story_lease_lost", { ...context, task, status: "submitting" });
        submissionStarted = true;
        let acceptedId: string;
        try {
          const response = await fal(`${host}/${endpoint}`, payload);
          if (!response.ok) {
            logFailure("story_submission_rejected", { ...context, task, endpoint, httpStatus: response.status }); // body may echo private prompts
            return await end(response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown", "submission_rejected");
          }
          const accepted = JSON.parse(await (await bounded(response, "Fal submission", 131_072)).text());
          if (typeof accepted.request_id !== "string" || !accepted.request_id) throw new StoryError("Missing request id");
          acceptedId = accepted.request_id;
        } catch (error) {
          logFailure("story_submission_failed", { ...context, task, endpoint, ...errorFields(error) });
          return await end("unknown", "submission_outcome_unknown");
        }
        logMilestone("story_submission_accepted", { ...context, task, endpoint, requestId: acceptedId });
        // The receipt lets a later run poll this request instead of paying for another POST.
        await env.STORIES.put(key(`${task}-request`), acceptedId, { onlyIf: { etagDoesNotMatch: "*" } });
        await env.DB.prepare("UPDATE story_jobs SET status='processing',provider_id=NULL WHERE id=? AND lease_id=?").bind(id, lease).run();
        submissionStarted = false;
        waiting = true;
        continue;
      }

      const resultUrl = `${host}/${endpoint.split("/").slice(0, 2).join("/")}/requests/${encodeURIComponent(await receipt.text())}`;
      const status = JSON.parse(await (await bounded(await fal(`${resultUrl}/status`), "Fal status", 262_144)).text());
      if (["IN_QUEUE", "IN_PROGRESS"].includes(status.status)) {
        if (started - receipt.uploaded.getTime() > 7_200_000) return await end("failed", "processing_timeout");
        waiting = true;
        continue;
      }
      if (status.status !== "COMPLETED") return await end("failed", "fal_status_not_completed");
      // A completed request can still have failed; fal's error_type is a machine code, its error text is not logged.
      if (status.error_type || status.error) logFailure("story_fal_request_error", { ...context, task,
        falErrorType: typeof status.error_type === "string" && /^[a-z_]{1,64}$/.test(status.error_type) ? status.error_type : "unknown" });
      const result = JSON.parse(await (await bounded(await fal(resultUrl), "Fal result", 524_288)).text());
      if (name === "plan") {
        let accepted: string;
        try { accepted = JSON.stringify(parsePlan(planOutput(result), job.format, job.format === "motionStory" ? pictureCount(job.format, input.registry) : undefined)); }
        catch (error) {
          const generation = planAttempts.indexOf(task) + 1;
          const regenerate = generation < planAttempts.length;
          const { errorCode } = errorFields(error);
          // Written before any new submission: from here on this result is never read again.
          await env.STORIES.put(key(`${task}-rejected`), errorCode, { onlyIf: { etagDoesNotMatch: "*" } });
          logFailure("story_plan_rejected", { ...context, task, generation, reason: errorCode, regenerate, ...planOutcome(result) });
          if (!regenerate) return await end("failed", "plan_regenerations_exhausted");
          return void await save("pending", 0, false, null, 0);
        }
        await env.STORIES.put(key("plan"), accepted, { onlyIf: { etagDoesNotMatch: "*" } });
      } else {
        const url = new URL(name === "music" ? result.audio?.url : result.images?.[0]?.url);
        const falMedia = url.hostname === "fal.media" || url.hostname.endsWith(".fal.media");
        const falExampleStorage = url.hostname === "storage.googleapis.com" && url.pathname.startsWith("/falserverless/");
        if (url.protocol !== "https:" || !(falMedia || falExampleStorage)) throw new StoryError("Invalid media URL");
        const artifact = await bounded(await fetch(url, { redirect: "error", signal: AbortSignal.timeout(35_000) }), "Media");
        await env.STORIES.put(key(name), await artifact.arrayBuffer(), { onlyIf: { etagDoesNotMatch: "*" } });
      }
    }
    if (waiting) return void await save("processing", 10, false, null, 0);
    return done();
  } catch (error) {
    if (submissionStarted) {
      logFailure("story_submission_checkpoint_failed", { ...context, task, ...errorFields(error) });
      throw error;
    }
    const attempts = job.attempts + 1;
    const final = attempts >= 5;
    logFailure("story_attempt_failed", { ...context, task, attempt: attempts, final, ...errorFields(error) });
    if (final) return await end("failed", "attempts_exhausted", attempts);
    await save("pending", Math.min(120, 10 * attempts), false, null, attempts);
  }
}
