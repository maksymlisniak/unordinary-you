import type { D1Database, R2Bucket, Queue, ImagesBinding } from "@cloudflare/workers-types";
import { falDailyLimit, reserveFalSubmission } from "../generation/quota";
import { storyCreditCost, type StoryFormat } from "../../shared/story";
import { credits } from "../credits";
import { parsePlan, stages, submission, usesReference, type StoryInput } from "./pipeline";

export type StoryMessage = { id: string; kind: "story" };
export type StoryBindings = {
  DB: D1Database; STORIES: R2Bucket; GENERATION_QUEUE: Queue<{ id: string; kind?: "story" }>;
  IMAGES?: ImagesBinding;
  FAL_KEY?: string; FAL_API_KEY?: string; FAL_DAILY_LIMIT?: string; MONTHLY_CREDITS?: string;
  STORY_RENDERER_URL?: string; STORY_RENDERER_TOKEN?: string;
};
type Job = { id: string; format: StoryFormat; stage: number; status: string; provider_id: string | null; attempts: number };

const now = () => Date.now();
const host = "https://queue.fal.run";
const limitBytes = 16 * 1024 * 1024;
const prefix = (id: string) => `stories/${id}/`;
export const storyKey = (id: string, stage: string) => prefix(id) + stage;
const terminal = ["ready", "unknown", "failed"];

/** A story holds one reservation per credit; only a ready story spends them, every other end returns them. */
export const storyCreditIds = (id: string) => Array.from({ length: storyCreditCost }, (_, index) => `story:${id}:${index + 1}`);
export async function settleStoryCredits(database: D1Database, id: string, action: "commit" | "release") {
  const ledger = credits(database);
  for (const creditId of storyCreditIds(id)) await ledger[action](creditId);
}

async function bounded(response: Response, max = limitBytes) {
  if (!response.ok || !response.body) throw new Error("Remote response unavailable");
  const blobs: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > max) throw new Error("Remote response exceeded size limit");
      blobs.push(new Uint8Array(item.value));
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return new Blob(blobs);
}

export async function nudgeStory(env: StoryBindings, id: string, delaySeconds = 0) {
  try { await env.GENERATION_QUEUE.send({ id, kind: "story" }, { delaySeconds }); }
  catch { /* D1 due job is recovered by the scheduled handler. */ }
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
  async function save(status: string, delay = 0, advance = false, submittingTask: string | null = null, attempts = job!.attempts) {
    const write = await env.DB.prepare(`UPDATE story_jobs SET status=?,stage=stage+?,due_at=?,provider_id=?,attempts=?,lease_id=NULL
      WHERE id=? AND lease_id=?`).bind(status, Number(advance), now() + delay * 1000, submittingTask, attempts, id, lease).run();
    if (write.meta.changes && status === "ready") await settleStoryCredits(env.DB, id, "commit");
    if (write.meta.changes && (status === "failed" || status === "unknown")) await settleStoryCredits(env.DB, id, "release");
    if (write.meta.changes && delay <= 43_200 && !terminal.includes(status)) await nudgeStory(env, id, delay);
  }
  const done = () => save(last ? "ready" : "pending", 0, true, null, 0);
  const key = (name: string) => storyKey(id, name);
  // While a fal POST is in flight, provider_id names its task; without that task's receipt the request may have been paid for.
  if (job.status === "submitting") {
    const task = job.provider_id ?? group[0];
    return await env.STORIES.head(key(`${task}-request`)) ? save("processing", 0, false, null, 0) : save("unknown");
  }
  let submissionStarted = false;
  try {
    const missing: string[] = [];
    for (const task of group) if (!await env.STORIES.head(key(task))) missing.push(task);
    if (!missing.length) return void await done();
    const inputObject = await env.STORIES.get(key("input"));
    if (!inputObject) return void await save("failed");
    if (job.status === "uploading") return void await save("pending");
    const input = JSON.parse(await inputObject.text()) as StoryInput;
    const planFile = group.includes("plan") ? null : await env.STORIES.get(key("plan"));
    const plan = planFile ? parsePlan(await planFile.text(), job.format) : undefined;

    if (group[0] === "export" || group[0] === "split") {
      const stage = group[0];
      const data = new FormData();
      data.set("format", job.format);
      const names = stage === "split" ? ["storyboard"] : job.format === "comicBook" ? ["plan", "cover", "page-1", "page-2"]
        : job.format === "childrensBook" ? ["plan", "cover", "split"] : ["split", "music"];
      let bytes = 0;
      for (const name of names) {
        const file = await env.STORIES.get(key(name));
        if (!file) throw new Error("Missing artifact");
        bytes += file.size;
        if (bytes > 30 * 1024 * 1024) throw new Error("Render inputs exceeded size limit");
        data.set(name, new Blob([await file.arrayBuffer()]), name);
      }
      const url = new URL(stage === "split" ? "/split" : "/render", env.STORY_RENDERER_URL);
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Renderer requires TLS");
      const result = await bounded(await fetch(url, { method: "POST", body: data, redirect: "error",
        headers: { Authorization: `Bearer ${env.STORY_RENDERER_TOKEN}` }, signal: AbortSignal.timeout(120_000) }));
      await env.STORIES.put(key(stage), await result.arrayBuffer(), { onlyIf: { etagDoesNotMatch: "*" } });
      return void await done();
    }

    let reference: string | undefined;
    if (usesReference(job.format) && !group.includes("plan") && !group.includes("reference")) {
      const asset = await env.STORIES.get(key("reference"));
      if (!asset || asset.size > limitBytes) throw new Error("Missing reference");
      reference = `data:image/png;base64,${new Uint8Array(await asset.arrayBuffer()).toBase64()}`;
    }
    const headers = { Authorization: `Key ${env.FAL_KEY || env.FAL_API_KEY}`, "Content-Type": "application/json" };
    async function fal(url: string, post?: object) {
      return fetch(url, { headers, ...(post ? { method: "POST", body: JSON.stringify(post) } : {}),
        redirect: "error", signal: AbortSignal.timeout(30_000) });
    }

    let waiting = false;
    for (const task of missing) {
      const { endpoint, payload } = submission(job.format, task, input, plan, reference);
      const receipt = await env.STORIES.get(key(`${task}-request`));
      if (!receipt) {
        const limit = falDailyLimit(env.FAL_DAILY_LIMIT);
        if (limit === 0) return void await save("failed");
        if (!(await reserveFalSubmission(env.DB, limit, started))) {
          if (waiting) break;
          const utcDaySeconds = 86_400;
          return void await save("pending", utcDaySeconds - Math.floor(started / 1000) % utcDaySeconds);
        }
        const marked = await env.DB.prepare("UPDATE story_jobs SET status='submitting',provider_id=? WHERE id=? AND lease_id=? AND due_at>?")
          .bind(task, id, lease, now()).run();
        if (!marked.meta.changes) return;
        submissionStarted = true;
        let acceptedId: string;
        try {
          const response = await fal(`${host}/${endpoint}`, payload);
          if (!response.ok) {
            console.error("fal submission rejected", endpoint, response.status); // body may echo private prompts
            return void await save(response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown");
          }
          const accepted = JSON.parse(await (await bounded(response, 131_072)).text());
          if (typeof accepted.request_id !== "string" || !accepted.request_id) return void await save("unknown");
          acceptedId = accepted.request_id;
        } catch (error) { console.error("fal submission failed", endpoint, error); return void await save("unknown"); }
        // The receipt lets a later run poll this request instead of paying for another POST.
        await env.STORIES.put(key(`${task}-request`), acceptedId, { onlyIf: { etagDoesNotMatch: "*" } });
        await env.DB.prepare("UPDATE story_jobs SET status='processing',provider_id=NULL WHERE id=? AND lease_id=?").bind(id, lease).run();
        submissionStarted = false;
        waiting = true;
        continue;
      }

      const resultUrl = `${host}/${endpoint.split("/").slice(0, 2).join("/")}/requests/${encodeURIComponent(await receipt.text())}`;
      const status = JSON.parse(await (await bounded(await fal(`${resultUrl}/status`), 262_144)).text());
      if (["IN_QUEUE", "IN_PROGRESS"].includes(status.status)) {
        if (started - receipt.uploaded.getTime() > 7_200_000) return void await save("failed");
        waiting = true;
        continue;
      }
      if (status.status !== "COMPLETED") return void await save("failed");
      const result = JSON.parse(await (await bounded(await fal(resultUrl), 524_288)).text());
      if (task === "plan") {
        await env.STORIES.put(key("plan"), JSON.stringify(parsePlan(result.output, job.format)), { onlyIf: { etagDoesNotMatch: "*" } });
      } else {
        const url = new URL(task === "music" ? result.audio?.url : result.images?.[0]?.url);
        const falMedia = url.hostname === "fal.media" || url.hostname.endsWith(".fal.media");
        const falExampleStorage = url.hostname === "storage.googleapis.com" && url.pathname.startsWith("/falserverless/");
        if (url.protocol !== "https:" || !(falMedia || falExampleStorage)) throw new Error("Invalid media URL");
        const artifact = await bounded(await fetch(url, { redirect: "error", signal: AbortSignal.timeout(35_000) }));
        await env.STORIES.put(key(task), await artifact.arrayBuffer(), { onlyIf: { etagDoesNotMatch: "*" } });
      }
    }
    if (waiting) return void await save("processing", 10, false, null, 0);
    await done();
  } catch (error) {
    if (submissionStarted) throw error;
    const attempts = job.attempts + 1;
    await save(attempts >= 5 ? "failed" : "pending", Math.min(120, 10 * attempts), false, null, attempts);
  }
}
