import { credits } from "../credits";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { inflateSync } from "node:zlib";
import { Hono } from "hono";
import { testImagesBinding } from "../../../test/images";
import { interceptD1 } from "../../../test/intercept-d1";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { eq } from "drizzle-orm";
import { getDb } from "../db/db";
import { falDailyUsage } from "../db/schema";
import worker, { app } from "../index";
import type { AppEnv } from "../middlewares/auth";
import { storyFormats, storyLength, type StoryFormat } from "../../shared/story";
import { maintainStories, processStory, storyKey, type StoryBindings } from "./jobs";
import { parsePlan, planSchema, stages, submission } from "./pipeline";
import { snapshotPrompts } from "./registry";
import { parsePromptRegistry, registryKey } from "../prompts/registry";
import { storyRoutes } from "./routes";

const templates = {
  "story.director": "{{theme}} {{story}} {{style}} {{rules}} {{schema}}",
  "story.reference": "{{identity}} {{style}} {{cast}}",
  "story.image": "{{identity}} {{task}} {{reference}} {{content}} {{textRules}} {{cast}} {{speakers}}",
  "story.music": "{{direction}}",
};
const registry = JSON.stringify({
  ...templates,
  styles: Object.fromEntries(Object.values(storyFormats).flatMap(({ moods }) =>
    Object.keys(moods).map(mood => [mood, `fixture style ${mood}`]))),
  pipeline: Object.fromEntries([...Object.keys(storyFormats), "cover", "comicPage", "board", "referenceImage", "noText"]
    .map(key => [key, `fixture instruction ${key}`])),
});
const formats = Object.keys(storyFormats) as StoryFormat[];
const fixture = (format: StoryFormat) => ({
  id: crypto.randomUUID(), format, mood: Object.keys(storyFormats[format].moods)[0],
  story: "Поезд привёз путешественницу на вокзал, где все часы шли в обратную сторону.",
});
const direction = (format: StoryFormat) => ({
  title: "Вокзал", language: "ru", cover: "A train station", music: "Gentle piano", visualIdentity: "Painted",
  scenes: Array.from({ length: format === "comicBook" ? 2 : 4 }, (_, index) =>
    ({ visual: `Scene ${index}`, text: "Она вернулась.", lettering: [{ panel: 1, side: "left", text: `Реплика ${index}` }] })),
});

const png = (tag: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, tag]);
/** Minimal stored zip, like the renderer's frames.zip (CRC is not checked by the reader). */
function zip(entries: [string, Uint8Array][]) {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const title = new TextEncoder().encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, title.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true);
    entry.setUint16(28, title.length, true); entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), title, data); central.push(new Uint8Array(entry.buffer), title);
    offset += 30 + title.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]));
}

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: `export default { fetch() {return new Response('ok');}, async queue(batch, env) {
      for (const message of batch.messages) await env.STORIES.put('delivery/' + message.body.id, message.body.kind);
    } }`, compatibilityDate: "2026-12-05", d1Databases: ["DB"], r2Buckets: ["STORIES"],
    queueProducers: { GENERATION_QUEUE: "jobs" }, queueConsumers: { jobs: { maxBatchSize: 1, maxBatchTimeout: 0 } },
  }));
  const env = {
    IMAGES: testImagesBinding(),
    DB: await mf.getD1Database("DB"), STORIES: await mf.getR2Bucket("STORIES"),
    GENERATION_QUEUE: await mf.getQueueProducer("GENERATION_QUEUE"), FAL_KEY: "fixture",
    FAL_DAILY_LIMIT: "100", STORY_RENDERER_URL: "https://renderer.invalid", STORY_RENDERER_TOKEN: "fixture",
  } as unknown as StoryBindings;
  await migrate(getDb(env.DB), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
  await env.STORIES.put(registryKey, registry);
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
  routes.route("/api/stories", storyRoutes);
  const list = (user = "owner") => routes.request("/api/stories", { headers: { "X-Test-User": user } }, env);
  const post = (body: object) => routes.request("/api/stories", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, env);
  const expedite = (id: string) => env.DB.prepare("UPDATE story_jobs SET due_at=0 WHERE id=?").bind(id).run();
  const status = (id: string) => env.DB.prepare("SELECT stage,status,provider_id,due_at FROM story_jobs WHERE id=?")
    .bind(id).first<{ stage: number; status: string; provider_id: string; due_at: number }>();
  return { mf, env, routes, post, list, status, expedite };
}

const sixShots = (() => {
  const values = parsePromptRegistry(registry) as Record<string, unknown> & { pipeline: object };
  return JSON.stringify({ ...values, pipeline: { ...values.pipeline, motionShots: "6", motionBoard: "SIX CELLS" } });
})();

describe("story registry and plans", () => {
  it("counts Unicode input, expands templates and rejects missing registry fields", () => {
    expect(storyLength("  🌙ю  ")).toBe(2);
    const { format, mood } = fixture("comicBook");
    const prompts = snapshotPrompts(parsePromptRegistry(registry), format, mood);
    expect(() => snapshotPrompts({ ...parsePromptRegistry(registry), pipeline: {} }, format, mood)).toThrow();
    expect(submission(format, "plan", { registry: prompts, story: "Луна & море" }).input.prompt)
      .toContain("Луна & море");
    const plan = direction(format);
    plan.scenes[0].lettering.push(plan.scenes[0].lettering[0]);
    expect(() => parsePlan(JSON.stringify(plan), format)).toThrow("Duplicate balloon");
    const long = direction(format);
    long.scenes[0].lettering[0].text = "слово 🌙 ".repeat(40);
    const clipped = parsePlan(JSON.stringify(long), format).scenes[0].lettering![0].text;
    expect(clipped.length).toBeLessThanOrEqual(110);
    expect(clipped.endsWith("…")).toBe(true);
    expect(() => parsePlan(JSON.stringify(direction("comicBook")), "motionStory")).toThrow("Invalid story plan");
    const cast = [{ name: "Бурёнка", look: "cow, black and white spots", role: "cashier" }, { name: "Я", look: "man, curly hair" }];
    const staged = { ...direction(format), cast };
    staged.scenes[0].lettering[0] = { ...staged.scenes[0].lettering[0], speaker: " бурёнка " } as never;
    expect(() => parsePlan(JSON.stringify(staged), format)).toThrow("Unknown speaker");
    staged.scenes[1].lettering[0] = { ...staged.scenes[1].lettering[0], speaker: "Я" } as never;
    const parsed = parsePlan(JSON.stringify(staged), format);
    expect(parsed.scenes[0].lettering![0].speaker).toBe("Бурёнка");
    staged.scenes[1].lettering[0] = { ...staged.scenes[1].lettering[0], speaker: "Собака" } as never;
    expect(() => parsePlan(JSON.stringify(staged), format)).toThrow("Unknown speaker");
    expect(() => parsePlan(JSON.stringify({ ...direction(format), cast: [cast[0], cast[0]] }), format)).toThrow("Invalid cast");
    expect(() => parsePlan(JSON.stringify({ ...direction(format), cast: [{ name: "Бурёнка" }] }), format)).toThrow("Invalid cast");
    const withRole = (role: unknown) => JSON.stringify({ ...direction(format), scenes: direction(format).scenes.map(scene => ({ ...scene, lettering: [] })), cast: [{ name: "Я", look: "man", role }] });
    for (const role of ["", "  "]) expect(parsePlan(withRole(role), format).cast).toEqual([{ name: "Я", look: "man" }]);
    expect(parsePlan(withRole("a".repeat(201)), format).cast![0].role!.length).toBeLessThanOrEqual(200);
    for (const role of [5, null]) expect(() => parsePlan(withRole(role), format)).toThrow("Invalid cast");
    const page = submission(format, "page-1", { registry: prompts, story: "" }, parsed, "https://ref").input.prompt;
    const reference = submission(format, "reference", { registry: prompts, story: "" }, parsed).input.prompt;
    expect(reference).toContain("Бурёнка: cow, black and white spots (cashier)");
    expect(page).toContain("Strip 1: Бурёнка speaks and stands on the left side");
    const book = direction("childrensBook");
    book.scenes[0].text = "a".repeat(401);
    expect(() => parsePlan(JSON.stringify(book), "childrensBook")).toThrow("Invalid page prose");
  });
});

describe("story pipeline", () => {
  it("requires authentication and enforces the format limits on the server", async () => {
    for (const path of ["/api/stories", "/api/stories/test/file", "/api/stories/test/pages", "/api/stories/test/pages/0"]) {
      expect((await app.request(path)).status).toBe(401);
    }
    const test = await setup();
    try {
      for (const format of formats) {
        const { min, max } = storyFormats[format];
        expect((await test.post({ ...fixture(format), story: "ю".repeat(min - 1) })).status).toBe(400);
        expect((await test.post({ ...fixture(format), story: "ю".repeat(max + 1) })).status).toBe(400);
        expect((await test.post({ ...fixture(format), mood: "invalid" })).status).toBe(400);
      }
      expect((await test.post({ ...fixture("comicBook"), story: "ю".repeat(17_000) })).status).toBe(413);
      await test.env.STORIES.delete(registryKey);
      expect((await test.post(fixture("comicBook"))).status).toBe(503);
    } finally { await test.mf.dispose(); }
  });

  it("reserves a story's full cost once across concurrent requests", async () => {
    const { mf, env, post, list } = await setup();
    try {
      const first = fixture("motionStory");
      const second = fixture("motionStory");
      const duplicateWithOtherFormat = { ...fixture("comicBook"), id: first.id };
      const requests = [first, second, duplicateWithOtherFormat];
      const responses = await Promise.all(requests.map(post));
      expect(responses.map(response => response.status).sort()).toEqual([202, 409, 409]);
      const winner = requests[responses.findIndex(response => response.status === 202)]!;
      const cost = winner.format === "motionStory" ? 4 : 5;
      expect((await post(winner)).status).toBe(202);
      expect(await (await list()).json()).toMatchObject({ jobs: [{ id: winner.id }] });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 10 - cost, reserved: cost, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("accepts a duplicate when the first request lands between the lookup and conflict check", async () => {
    const { mf, env, status } = await setup();
    const input = fixture("comicBook");
    const { createStory } = await import("./service");
    try {
      let inserted = false;
      const isLookup = (sql: string, values: unknown[]) => /^select [^()]*\bmood\b[^()]* from story_jobs\b/.test(sql) && values.includes(input.id);
      const db = interceptD1(env.DB, (sql, values) => !inserted && isLookup(sql, values), async run => {
        const before = await run();
        inserted = true;
        expect((await createStory(env, "owner", input)).status).toBe(202);
        return before;
      });
      expect(await createStory({ ...env, DB: db }, "owner", input)).toEqual({ status: 202, body: { id: input.id } });
      expect(inserted).toBe(true);
      expect(await status(input.id)).toMatchObject({ status: "pending" });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 5, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("refuses a request ID that belongs to another user's story", async () => {
    const { mf, env, post } = await setup();
    const { createStory } = await import("./service");
    try {
      const input = fixture("comicBook");
      expect((await post(input)).status).toBe(202);
      expect((await createStory(env, "stranger", input)).status).toBe(409);
      expect(await credits(env.DB).balance("stranger")).toMatchObject({ reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("refuses the request ID of a deleted story that was paid for", async () => {
    const { mf, env, routes, post } = await setup();
    try {
      const input = fixture("comicBook");
      expect((await post(input)).status).toBe(202);
      // As when the story finishes.
      await env.DB.prepare("UPDATE story_jobs SET status='ready'").run();
      await env.DB.prepare("UPDATE credit_reservations SET status='committed'").run();
      expect((await routes.request(`/api/stories/${input.id}`, { method: "DELETE" }, env)).status).toBe(204);
      expect((await post(input)).status).toBe(409);
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 5, reserved: 0, spent: 5 });
    } finally { await mf.dispose(); }
  });

  it("refuses a second story while the first is being made, whatever step it is at", async () => {
    const { mf, env, post } = await setup();
    try {
      expect((await post(fixture("comicBook"))).status).toBe(202);
      for (const status of ["uploading", "pending", "submitting", "processing"]) {
        await env.DB.prepare("UPDATE story_jobs SET status=?").bind(status).run();
        expect([status, (await post(fixture("comicBook"))).status]).toEqual([status, 409]);
      }
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 5, reserved: 5, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("leaves no story or partial reservation when its cost exceeds the balance", async () => {
    const { mf, env, post, list } = await setup();
    try {
      env.MONTHLY_CREDITS = "3";
      expect((await post(fixture("motionStory"))).status).toBe(402);
      expect(await (await list()).json()).toMatchObject({ jobs: [] });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 3, reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("refuses a story when the monthly credits are spent", async () => {
    const { mf, env, post } = await setup();
    try {
      env.MONTHLY_CREDITS = "5";
      expect((await post(fixture("comicBook"))).status).toBe(202);
      // As when the first story finishes.
      await env.DB.prepare("UPDATE story_jobs SET status='ready'").run();
      await env.DB.prepare("UPDATE credit_reservations SET status='committed'").run();
      expect((await post(fixture("comicBook"))).status).toBe(402);
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 0, reserved: 0, spent: 5 });
    } finally { await mf.dispose(); }
  });

  it("settles legacy credit rows only when the terminal state write succeeds", async () => {
    const { mf, env, post, status, expedite } = await setup();
    try {
      const input = fixture("comicBook");
      const { id } = input;
      expect((await post(input)).status).toBe(202);
      await env.DB.prepare("DELETE FROM credit_reservations WHERE generation_id=?").bind(`story:${id}`).run();
      for (const unit of [1, 2]) await credits(env.DB).reserve({ userId: "owner", reservationId: `story:${id}:${unit}`, amount: 1, timestamp: Date.now() });
      env.COMIC_BOOK_CREDITS = "7";
      await env.STORIES.put(storyKey(id, "export"), "finished");
      await env.DB.prepare("UPDATE story_jobs SET stage=?,attempts=4,due_at=0 WHERE id=?").bind(stages.comicBook.length - 1, id).run();
      await env.DB.prepare(`CREATE TRIGGER test_fail_ready BEFORE UPDATE OF status ON story_jobs
        WHEN NEW.status='ready' BEGIN SELECT RAISE(ABORT, 'test write failure'); END`).run();
      await expect(processStory(env, id)).rejects.toThrow("test write failure");
      expect(await status(id)).toMatchObject({ status: "pending" });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 2, spent: 0 });
      await env.DB.prepare("DROP TRIGGER test_fail_ready").run();
      await expedite(id);
      await processStory(env, id);
      expect(await status(id)).toMatchObject({ status: "ready" });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 8, reserved: 0, spent: 2 });
    } finally { await mf.dispose(); }
  });

  // A job follows its own prompt snapshot: films whose registry doesn't ask for six shots stay at four and sixteen seconds.
  for (const [format, shots] of [["comicBook"], ["childrensBook"], ["motionStory", 4], ["motionStory", 6]] as [StoryFormat, number?][]) it(`resumes and exports ${format}${shots ? ` with ${shots} shots` : ""} using saved artifacts`, async () => {
    const test = await setup();
    const { env } = test;
    if (shots === 6) await env.STORIES.put(registryKey, sixShots);
    const planned = { ...direction(format), ...(shots === 6 ? { scenes: [...direction(format).scenes, ...direction(format).scenes].slice(0, 6) } : {}) };
    const input = fixture(format);
    const { id } = input;
    const requests: string[] = [];
    let failRender = true;
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    const original = globalThis.fetch;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
      const url = new URL(arg instanceof Request ? arg.url : String(arg));
      if (url.hostname === "queue.fal.run") {
        if (init?.method === "POST") {
          requests.push(url.pathname);
          if (url.pathname.includes("ace-step")) expect(JSON.parse(String(init.body)).duration).toBe(shots === 6 ? 12 : 16);
          if (shots && url.pathname.endsWith("/edit")) expect(JSON.parse(String(init.body)).image_size).toEqual(shots === 6 ? { width: 2048, height: 1728 } : { width: 2560, height: 1440 });
          if (url.pathname.endsWith("/edit")) {
            expect(JSON.parse(String(init.body)).image_urls[0]).toStartWith("data:image/png;base64,");
          }
          return Response.json({ request_id: String(requests.length) });
        }
        if (url.pathname.endsWith("/status")) return Response.json({ status: "COMPLETED" });
        if (url.pathname.startsWith("/openrouter/")) return Response.json({ choices: [{ message: { content: JSON.stringify(planned) } }] });
        return Response.json({ images: [{ url: "https://v3.fal.media/image" }],
          audio: { url: "https://storage.googleapis.com/falserverless/audio.wav" } });
      }
      if (url.hostname === "renderer.invalid") {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer fixture" });
        expect(init?.redirect).toBe("error");
        const form = init?.body as FormData;
        expect(form.get("format")).toBe(format);
        expect(form.get("shots")).toBe(shots ? String(shots) : null);
        if (url.pathname === "/split") expect(form.get("storyboard")).toBeInstanceOf(Blob);
        if (url.pathname === "/render") {
          expect(form.get(format === "comicBook" ? "page-2" : "split")).toBeInstanceOf(Blob);
          if (failRender) { failRender = false; return new Response(null, { status: 503 }); }
        }
        return new Response(url.pathname === "/render" ? "final export" : "split frames");
      }
      if (url.hostname.endsWith(".fal.media") || url.hostname === "storage.googleapis.com") return new Response("mock media");
      return original(arg, init);
    });
    try {
      expect((await test.post(input)).status).toBe(202);
      await env.STORIES.delete(registryKey);
      expect((await test.post(input)).status).toBe(202);
      expect((await test.post(fixture(format))).status).toBe(409);
      const cost = { comicBook: 5, childrensBook: 4, motionStory: 4 }[format];
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: cost, spent: 0 });
      Object.assign(env, { COMIC_BOOK_CREDITS: "1", CHILDRENS_BOOK_CREDITS: "1", MOTION_STORY_CREDITS: "1" });
      for (let attempt = 0; attempt < 30 && (await test.status(id))?.status !== "ready"; attempt++) {
        await test.expedite(id);
        await Promise.all([processStory(env, id), processStory(env, id)]);
      }
      expect(await test.status(id)).toMatchObject({ status: "ready", stage: stages[format].length });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 0, spent: cost });
      expect(errors.mock.calls).toEqual([[expect.objectContaining({ event: "story_attempt_failed", jobId: id, task: "export", errorCode: "renderer_response_unavailable", httpStatus: 503 })]]);
      expect(requests.length).toBe({ comicBook: 5, childrensBook: 4, motionStory: 4 }[format]);
      expect(requests.filter(path => path.endsWith("/edit"))).toHaveLength({ comicBook: 3, childrensBook: 2, motionStory: 1 }[format]);
      if (format === "motionStory") expect(requests.filter(path => path.includes("ace-step"))).toHaveLength(1);
      for (const stage of ["input", ...stages[format].flat()]) expect(await env.STORIES.head(storyKey(id, stage))).not.toBeNull();
      expect(await (await test.list("stranger")).json()).toEqual({ jobs: [], nextCursor: null });
      const path = `/api/stories/${id}/file`;
      expect((await test.routes.request(path, { headers: { "X-Test-User": "stranger" } }, env)).status).toBe(404);
      const file = await test.routes.request(path, {}, env);
      expect(file.headers.get("content-type")).toBe(format === "motionStory" ? "video/mp4" : "application/pdf");
      expect(file.headers.get("cache-control")).toContain("no-store");
      expect(await file.text()).toBe("final export");
      expect(await (await test.list()).json()).toMatchObject({ jobs: [{ id, status: "ready", createdAt: expect.any(Number) }] });
      const pages = await test.routes.request(`/api/stories/${id}/pages`, {}, env);
      if (format === "motionStory") expect(pages.status).toBe(404);
      else {
        expect(pages.headers.get("cache-control")).toBe("private, no-store");
        expect(pages.headers.get("x-content-type-options")).toBe("nosniff");
        const manifest = await pages.json() as Record<string, unknown>;
        expect(manifest).toEqual({ format, title: "Вокзал", language: "ru", pages: [{ kind: "cover" }, ...direction(format).scenes.map(scene => format === "comicBook"
          ? { kind: "comic", balloons: scene.lettering } : { kind: "book", text: scene.text })] });
        for (const secret of ["A train station", "Painted", "Gentle piano", "Scene 0", "visual"]) expect(JSON.stringify(manifest)).not.toContain(secret);
        expect((await test.routes.request(`/api/stories/${id}/pages`, { headers: { "X-Test-User": "stranger" } }, env)).status).toBe(404);
        expect((await test.routes.request(`/api/stories/${id}/pages/0`, {}, env)).status).toBe(404); // mock media is not an image
        await env.STORIES.put(storyKey(id, "cover"), png(0));
        await env.STORIES.put(storyKey(id, format === "comicBook" ? "page-2" : "split"),
          format === "comicBook" ? png(2) : zip([0, 1, 2, 3].map(index => [`frame-${index}.png`, png(10 + index)])));
        const image = await test.routes.request(`/api/stories/${id}/pages/0`, {}, env);
        expect(image.headers.get("content-type")).toBe("image/png");
        expect(image.headers.get("cache-control")).toBe("private, no-store");
        expect(new Uint8Array(await image.arrayBuffer())).toEqual(png(0));
        const last = format === "comicBook" ? 2 : 4;
        expect(new Uint8Array(await (await test.routes.request(`/api/stories/${id}/pages/${last}`, {}, env)).arrayBuffer()))
          .toEqual(png(format === "comicBook" ? 2 : 13));
        for (const path of [`pages/${last + 1}`, "pages/-1", "pages/x"]) expect((await test.routes.request(`/api/stories/${id}/${path}`, {}, env)).status).toBe(404);
        expect((await test.routes.request(`/api/stories/${id}/pages/0`, { headers: { "X-Test-User": "stranger" } }, env)).status).toBe(404);
        await env.DB.prepare("UPDATE story_jobs SET status='processing' WHERE id=?").bind(id).run();
        for (const path of ["pages", "pages/0"]) expect((await test.routes.request(`/api/stories/${id}/${path}`, {}, env)).status).toBe(404);
      }
    } finally { errors.mockRestore(); fetchMock.mockRestore(); await test.mf.dispose(); }
  }, 20_000);

  it("validates an uploaded photo, checkpoints it with the theme and uses it only for artwork", async () => {
    const test = await setup();
    const { env } = test;
    const input = fixture("motionStory");
    const theme = "A memory of winter";
    const submit = (type: string) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ ...input, theme })) form.set(key, value);
      form.set("photo", new File(["photo"], `photo.${type.split("/")[1]}`, { type }));
      return test.routes.request("/api/stories", { method: "POST", body: form }, env);
    };
    try {
      expect((await submit("text/plain")).status).toBe(400);
      expect(await test.status(input.id)).toBeNull();
      const accepted = await submit("image/jpeg");
      expect(await accepted.json()).toMatchObject({ id: input.id });
      expect(accepted.status).toBe(202);
      expect((await submit("image/webp")).status).toBe(202);
      const object = await env.STORIES.get(storyKey(input.id, "input"));
      const saved = JSON.parse(await object!.text());
      expect(saved).toMatchObject({ theme, photo: "data:image/jpeg;base64,cGhvdG8=" });
      const listed = await (await test.list()).text();
      expect(JSON.parse(listed)).toMatchObject({ jobs: [{ id: input.id, mood: input.mood, theme, storyPreview: input.story, hasPhoto: true, createdAt: expect.any(Number) }] });
      for (const secret of ["registry", "data:image", "cGhvdG8=", "{{"]) expect(listed).not.toContain(secret);
      const storyPlan = submission(input.format, "plan", saved);
      expect(storyPlan.input.prompt).toContain(theme);
      expect(JSON.stringify(storyPlan)).not.toContain(saved.photo);
      const sheet = "data:image/png;base64,c2hlZXQ=";
      for (const format of formats) {
        const reference = submission(format, "reference", saved, direction(format));
        expect(reference).toMatchObject({ type: "image", input: { references: [saved.photo] } });
        for (const stage of stages[format].flat().filter(stage => stage === "cover" || stage === "storyboard" || stage.startsWith("page-"))) {
          const image = submission(format, stage, saved, direction(format), sheet);
          expect(image).toMatchObject({ type: "image", input: { references: [sheet] } });
          expect(JSON.stringify(image)).not.toContain(saved.photo);
        }
      }
      expect(JSON.stringify(submission(input.format, "music", saved, direction(input.format)))).not.toContain(saved.photo);
    } finally { await test.mf.dispose(); }
  }, 20_000);

  it("does not enqueue a partial upload and recovers when the same request is retried", async () => {
    const test = await setup();
    const { env } = test;
    const input = fixture("comicBook");
    const { createStory } = await import("./service");
    const photo = new File(["photo"], "reference.jpg", { type: "image/jpeg" });
    const broken = new Proxy(env.STORIES, {
      get(bucket, key) {
        if (key === "put") return async () => { throw new Error("R2 unavailable"); };
        const value = Reflect.get(bucket, key);
        return typeof value === "function" ? value.bind(bucket) : value;
      },
    });
    try {
      await expect(createStory({ ...env, STORIES: broken }, "owner", { ...input, photo })).rejects.toThrow("R2 unavailable");
      expect(await test.status(input.id)).toMatchObject({ status: "uploading" });
      expect(await env.STORIES.head(storyKey(input.id, "input"))).toBeNull();
      expect(await env.STORIES.head(`delivery/${input.id}`)).toBeNull();
      const responses = await Promise.all([
        createStory(env, "owner", { ...input, photo }),
        createStory(env, "owner", { ...input, photo }),
      ]);
      expect(responses.map(response => response.status)).toEqual([202, 202]);
      expect(await test.status(input.id)).toMatchObject({ status: "pending" });
      expect(await env.STORIES.head(storyKey(input.id, "input"))).not.toBeNull();
    } finally { await test.mf.dispose(); }
  }, 20_000);

  it("queues a stored story snapshot after a D1 failure even if the registry is unavailable", async () => {
    const { mf, env, post, status } = await setup();
    const input = fixture("comicBook");
    const { createStory } = await import("./service");
    try {
      await env.DB.prepare(`CREATE TRIGGER test_fail_enqueue BEFORE UPDATE OF status ON story_jobs
        WHEN OLD.status='uploading' AND NEW.status='pending' BEGIN SELECT RAISE(ABORT, 'test D1 failure'); END`).run();
      await expect(createStory(env, "owner", input)).rejects.toThrow("test D1 failure");
      expect(await status(input.id)).toMatchObject({ status: "uploading" });
      expect(await env.STORIES.head(storyKey(input.id, "input"))).not.toBeNull();
      await env.STORIES.delete(registryKey);
      await env.DB.prepare("DROP TRIGGER test_fail_enqueue").run();
      expect((await post(input)).status).toBe(202);
      expect(await status(input.id)).toMatchObject({ status: "pending" });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 5, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("reuses completed stages and leaves a job resumable after exhausting the daily quota", async () => {
    const test = await setup();
    const input = fixture("comicBook");
    const { env } = test;
    const mocks = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch");
    try {
      expect((await test.post(input)).status).toBe(202);
      await env.STORIES.put(storyKey(input.id, "plan"), JSON.stringify(direction(input.format)));
      await processStory(env, input.id);
      expect(await test.status(input.id)).toMatchObject({ stage: 1, status: "pending" });
      env.FAL_DAILY_LIMIT = "1";
      const today = new Date().toISOString().slice(0, 10);
      await env.DB.prepare("INSERT INTO fal_daily_usage (day, submissions) VALUES (?,1)").bind(today).run();
      await test.expedite(input.id);
      await processStory(env, input.id);
      expect(await test.status(input.id)).toMatchObject({ stage: 1, status: "pending" });
      expect((await test.status(input.id))!.due_at).toBeGreaterThan(Date.now());
      expect(mocks.mock.calls.some(([url]) => String(url).startsWith("https://queue.fal.run"))).toBe(false);
      expect(await env.STORIES.head(storyKey(input.id, "plan"))).not.toBeNull();
    } finally { mocks.mockRestore(); await test.mf.dispose(); }
  }, 20_000);

  it("recovers from a lost queue send and uses the receipt after an interrupted submission", async () => {
    const test = await setup();
    const input = fixture("motionStory");
    const { env } = test;
    try {
      const brokenQueue = { ...env, GENERATION_QUEUE: { send() { throw new Error("offline"); } } } as unknown as StoryBindings;
      const { createStory } = await import("./service");
      expect((await createStory(brokenQueue, "owner", input)).status).toBe(202);
      expect(await env.STORIES.head(`delivery/${input.id}`)).toBeNull();
      await maintainStories(env);
      for (let attempt = 0; attempt < 20 && !await env.STORIES.head(`delivery/${input.id}`); attempt++) await Bun.sleep(50);
      expect(await env.STORIES.head(`delivery/${input.id}`)).not.toBeNull();

      await env.DB.prepare("UPDATE story_jobs SET status='submitting',provider_id='plan',due_at=0 WHERE id=?").bind(input.id).run();
      await env.STORIES.put(storyKey(input.id, "plan-request"), "accepted");
      await processStory(env, input.id);
      expect(await test.status(input.id)).toMatchObject({ status: "processing", provider_id: null });

      const uncertain = fixture("comicBook");
      await createStory(env, "other", uncertain);
      await env.DB.prepare("UPDATE story_jobs SET status='submitting',due_at=0 WHERE id=?").bind(uncertain.id).run();
      const ack = spyOn({ ack() {} }, "ack");
      const batch = { messages: [{ body: { id: uncertain.id, kind: "story" }, ack }] };
      await worker.queue(batch as never, env as never);
      expect(ack).toHaveBeenCalledTimes(1);
      expect(await test.status(uncertain.id)).toMatchObject({ status: "unknown", provider_id: null });
    } finally { await test.mf.dispose(); }
  }, 20_000);
});

describe("planned pictures", () => {
  type Line = { speaker: string; text: string; heardFrom: string };
  const figure = (name: string, wearing = "plain clothes") => ({ name, wearing, doing: "waiting" });
  const strip = (figures: object[], dialogue: Line[] = []) => ({ moment: "a moment", setting: "a yard", figures, dialogue });
  const line = (speaker: string, text: string, heardFrom = "") => ({ speaker, text, heardFrom });
  const quiet = strip([figure("Ann")]);
  const comic = (first: object[], language = "en") => JSON.stringify({ title: "T", language, visualIdentity: "ink", outline: "steps",
    cast: ["Ann", "Bob", "Cat"].map(name => ({ name, look: `${name} look`, role: "" })), cover: quiet, strips: [...first, ...Array(6 - first.length).fill(quiet)] });
  const prompts = snapshotPrompts({ ...parsePromptRegistry(registry), pipeline: { ...parsePromptRegistry(registry).pipeline as object, comicLayout: "LAYOUT" } }, "comicBook", fixture("comicBook").mood);

  it("puts the first speaker on the leading side and draws the characters to match", () => {
    const first = strip([figure("Ann"), figure("Bob")], [line("bob", "Hello,"), line("Ann", "Hi!")]);
    const { scenes: [page] } = parsePlan(comic([first]), "comicBook");
    expect(page.lettering).toEqual([{ panel: 1, side: "left", speaker: "Bob", text: "Hello.", at: 0.25 }, { panel: 1, side: "right", speaker: "Ann", text: "Hi!", at: 0.75 }]);
    expect(page.visual.indexOf("- Bob, wearing")).toBeLessThan(page.visual.indexOf("- Ann, wearing"));
    expect(page.heads).toEqual([[0.25, 0.75], [0.5], [0.5]]);
    expect(parsePlan(comic([first], "ar"), "comicBook").scenes[0].lettering!.map(({ side }) => side)).toEqual(["right", "left"]);
  });

  it("says which usual items a character is not wearing, and accepts plans without that field", () => {
    const { scenes: [page] } = parsePlan(comic([strip([{ ...figure("Ann"), missing: "the usual hat, nothing on the head" }]), strip([{ ...figure("Ann"), missing: "" }])]), "comicBook");
    expect(page.visual).toContain("- Ann, wearing plain clothes; NOT wearing the usual hat, nothing on the head: waiting");
    expect(page.visual.match(/NOT wearing/g)).toHaveLength(1);
  });

  it("keeps an unseen speaker out of the image prompt and marks where the voice comes from", () => {
    const plan = parsePlan(comic([strip([figure("Ann")], [line("Bob", "Help!", "a closed door")]), strip([figure("Ann")], [line("Bob", "Over here!")])]), "comicBook");
    expect(plan.scenes[0].lettering).toMatchObject([{ side: "right", at: 0.9, voice: "hidden" }, { side: "right", voice: "outside" }]);
    expect(plan.scenes[0].lettering![1]).not.toHaveProperty("at");
    expect(plan.scenes[0].visual).toContain("On the right side: a closed door.");
    const { input } = submission("comicBook", "page-1", { registry: prompts, story: "" }, plan, "data:sheet");
    expect(input.prompt).not.toContain("Bob");
    expect(input.prompt).toContain("Ann look");
  });

  it("aims every balloon at its speaker's planned head, or at whoever holds the thing a voice comes from", () => {
    const { scenes: [page] } = parsePlan(comic([
      strip([figure("Ann"), figure("Bob"), figure("Cat")], [line("Bob", "Me!")]),
      strip([figure("Ann")], [line("Bob", "Hello?", "the radio in Ann's hand"), line("Ann", "Yes?")]),
      strip([figure("Ann")], [line("Ann", "Alone.")])]), "comicBook");
    expect(page.lettering!.map(({ at }) => at)).toEqual([page.heads![0][0], page.heads![1][0], page.heads![1][0], page.heads![2][0]].map(at => Math.round(at * 100) / 100));
  });

  it("treats a speaker who is in the picture as visible, wherever the plan says the voice comes from", () => {
    const { scenes: [page] } = parsePlan(comic([strip([figure("Ann"), figure("Bob")], [line("ann", "Over here!", "outside the window"), line("Cat", "Coming!")])]), "comicBook");
    expect(page.lettering![0]).toEqual({ panel: 1, side: "left", speaker: "Ann", text: "Over here!", at: 0.25 });
    expect(page.lettering![1]).toEqual({ panel: 1, side: "right", speaker: "Cat", text: "Coming!", voice: "outside" });
  });

  it("tells the viewer where a balloon points and how the voice is heard, but not who speaks", async () => {
    const { getStoryPages } = await import("./pages");
    const plan = parsePlan(comic([strip([figure("Ann")], [line("Bob", "Help!", "a closed door")]), strip([figure("Ann")], [line("Bob", "Hey!")]), strip([figure("Ann")], [line("Ann", "Hm.")])]), "comicBook");
    const { mf, env } = await setup();
    try {
      await env.DB.prepare(`INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at)
        VALUES ('viewer-story','owner','comicBook','newsprint-pop','ready',4,0,0,0)`).run();
      await env.STORIES.put(storyKey("viewer-story", "plan"), JSON.stringify(plan));
      expect((await getStoryPages(env, "owner", "viewer-story"))!.pages[1]).toEqual({ kind: "comic", balloons: [
        { panel: 1, side: "right", text: "Help!", at: 0.9, hidden: true }, { panel: 2, side: "right", text: "Hey!", outside: true }, { panel: 3, side: "left", text: "Hm.", at: 0.33 }] });
    } finally { await mf.dispose(); }
  });

  it("draws a repeated character once, with the clothes of that picture", () => {
    const { scenes: [page] } = parsePlan(comic([strip([figure("Ann", "a coat"), figure("ann", "a hat")])]), "comicBook");
    expect(page.visual).toContain("Exactly 1 character, from left to right, each drawn once:\n- Ann, wearing a coat: waiting");
    expect(page.visual).not.toContain("a hat");
    expect(() => parsePlan(comic([strip([figure("Zed")])]), "comicBook")).toThrow("Unknown figure");
    expect(() => parsePlan(comic([strip([], ["Ann", "Bob", "Cat"].map(name => line(name, "Hey")))]), "comicBook")).toThrow("Invalid dialogue");
  });

  it("stores a plan that parses again unchanged", () => {
    const stored = JSON.stringify(parsePlan(comic([strip([figure("Ann")], [line("Ann", "Hi!")])]), "comicBook"));
    expect(JSON.stringify(parsePlan(stored, "comicBook"))).toBe(stored);
  });

  it("sends the layout guide with comic pages only when the prompt snapshot explains it", async () => {
    const plan = parsePlan(comic([]), "comicBook");
    const urls = (stage: string, snapshot = prompts, of = plan) => (submission("comicBook", stage, { registry: snapshot, story: "" }, of, "data:sheet").input as { references: string[] }).references;
    expect(urls("cover")).toEqual(["data:sheet"]);
    expect(urls("page-1", { ...prompts, directives: { ...prompts.directives, comicLayout: "" } })).toEqual(["data:sheet"]);
    expect(urls("page-1", prompts, parsePlan(JSON.stringify(direction("comicBook")), "comicBook"))).toEqual(["data:sheet"]);
    const [, guide] = urls("page-1");
    const png = Buffer.from(guide.split(",")[1], "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 768]);
    const idat = png.indexOf("IDAT");
    const pixels = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    const pixel = (x: number, y: number) => pixels[y * 129 + 1 + (x >> 2)] >> (6 - 2 * (x & 3)) & 3;
    expect([pixel(256, 2), pixel(20, 20), pixel(256, 148), pixel(256, 256), pixel(256, 660)]).toEqual([1, 0, 2, 1, 2]);
  });

  it("keeps speaker line breaks in a children's page", () => {
    const page = { ...quiet, text: "One. \n\n “Two.”" };
    const plan = parsePlan(JSON.stringify({ title: "T", language: "en", visualIdentity: "ink", cast: [{ name: "Ann", look: "girl", role: "" }], cover: quiet, pages: Array(4).fill(page) }), "childrensBook");
    expect(plan.scenes[0]).toMatchObject({ text: "One.\n“Two.”", figures: ["Ann"] });
  });
});

describe("strict plan schema", () => {
  type Schema = { type: string; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean; items?: Schema; enum?: unknown[]; minItems?: number; maxItems?: number };
  /** The smallest value the schema allows. */
  const sample = (schema: Schema): unknown => schema.enum ? schema.enum[0]
    : schema.type === "object" ? Object.fromEntries(Object.entries(schema.properties!).map(([key, value]) => [key, sample(value)]))
    : schema.type === "array" ? Array.from({ length: schema.minItems! }, () => sample(schema.items!)) : "x";
  const strict = (schema: Schema) => {
    const allowed = ["type", "description", "enum", "properties", "required", "additionalProperties", "items", "minItems", "maxItems"];
    expect(Object.keys(schema).filter(key => !allowed.includes(key))).toEqual([]);
    if (schema.type === "object") {
      expect(schema.additionalProperties).toBe(false);
      expect(schema.required).toEqual(Object.keys(schema.properties!));
      Object.values(schema.properties!).forEach(strict);
    }
    if (schema.items) strict(schema.items);
  };
  for (const [format, shots] of [["comicBook"], ["childrensBook"], ["motionStory", 4], ["motionStory", 6]] as [StoryFormat, number?][]) it(`sends a strict ${format} schema${shots ? ` for ${shots} shots` : ""} that parsePlan accepts`, () => {
    const { mood } = fixture(format);
    const prompts = snapshotPrompts(parsePromptRegistry(shots === 6 ? sixShots : registry), format, mood);
    const [field, count] = { comicBook: ["strips", 6], childrensBook: ["pages", 4], motionStory: ["shots", shots] }[format] as [string, number];
    expect(submission(format, "plan", { registry: prompts, story: "story" })).toEqual({ type: "text", model: "claude-sonnet-5.6",
      input: { prompt: expect.any(String), schema: { name: "story_plan", schema: planSchema(format, count) }, maxOutputTokens: 20_000, reasoning: "medium" } });
    const schema = planSchema(format, count) as Schema;
    strict(schema);
    expect(schema.properties![field]).toMatchObject({ minItems: count, maxItems: count });
    const plan = sample(schema) as Record<string, unknown[]>;
    expect(parsePlan(JSON.stringify(plan), format, shots).scenes).toHaveLength(format === "comicBook" ? 2 : count);
    // Not every provider enforces the array length.
    for (const wrong of [plan[field].slice(1), [...plan[field], plan[field][0]]]) {
      expect(() => parsePlan(JSON.stringify({ ...plan, [field]: wrong }), format, shots)).toThrow("Invalid picture count");
    }
    if (!shots) return;
    // A new plan must match its snapshot, while a stored one is read as it is.
    const stored = JSON.stringify(parsePlan(JSON.stringify(plan), format, shots));
    expect(parsePlan(stored, format).scenes).toHaveLength(shots);
    expect(() => parsePlan(JSON.stringify(plan), format, 10 - shots)).toThrow("Invalid picture count");
    expect(() => parsePlan(stored, format, 10 - shots)).toThrow("Invalid story plan");
    const { prompt } = submission(format, "storyboard", { registry: prompts, story: "" }, parsePlan(stored, format)).input;
    expect(prompt.includes("SIX CELLS")).toBe(shots === 6);
    expect(prompt.includes("Middle right: ")).toBe(shots === 6);
  });

});

describe("plan regeneration", () => {
  const secret = "СЕКРЕТ";
  const chat = (content: unknown, finish_reason = "stop", refusal: string | null = null) => ({ choices: [{ finish_reason, message: { content, refusal } }] });
  const good = () => chat(JSON.stringify(direction("comicBook")));
  // The production incident: a balloon text without its closing quote.
  const malformed = chat(JSON.stringify(direction("comicBook")).replace('Реплика 0"', secret));
  const unknownSpeaker = () => {
    const plan = { ...direction("comicBook"), cast: [{ name: secret, look: "cat" }] };
    return chat(JSON.stringify(plan));
  };
  let test: Awaited<ReturnType<typeof setup>>;
  let id: string;
  let posts: { url: string; body: string }[];
  let gets: string[];
  let results: unknown[];
  /** Overrides the reply to a status or result request. */
  let intercept: ((path: string) => Response | Promise<Response> | undefined) | undefined;
  let logs: Record<string, unknown>[];
  let spies: { mockRestore(): void }[];

  beforeEach(async () => {
    test = await setup();
    [posts, gets, results, logs, intercept] = [[], [], [], [], undefined];
    const original = globalThis.fetch;
    const record = (entry: unknown) => { logs.push(entry as Record<string, unknown>); };
    spies = [
      spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
        const url = new URL(arg instanceof Request ? arg.url : String(arg));
        if (url.hostname !== "queue.fal.run") return original(arg, init);
        if (init?.method === "POST") {
          posts.push({ url: url.pathname, body: String(init.body) });
          return Response.json({ request_id: `req-${posts.length}` });
        }
        gets.push(url.pathname);
        const reply = await intercept?.(url.pathname);
        if (reply) return reply;
        if (url.pathname.endsWith("/status")) return Response.json({ status: "COMPLETED" });
        return Response.json(results[Number(url.pathname.split("-").at(-1)) - 1]);
      }),
      spyOn(console, "error").mockImplementation(record), spyOn(console, "info").mockImplementation(record),
    ];
    const input = fixture("comicBook");
    id = input.id;
    expect((await test.post({ ...input, theme: secret, story: `${secret} ${input.story}` })).status).toBe(202);
  });
  afterEach(async () => { spies.forEach(spy => spy.mockRestore()); await test.mf.dispose(); });

  const run = async () => { await test.expedite(id); await processStory(test.env, id); };
  const runs = async (count: number) => { for (let i = 0; i < count; i++) await run(); };
  const status = () => test.status(id);
  const balance = () => credits(test.env.DB).balance("owner");
  const resultReads = (request: number) => gets.filter(path => path === `/openrouter/router/requests/req-${request}`).length;
  const events = (event: string) => logs.filter(entry => entry.event === event);
  const failOn = (when: string) => test.env.DB.prepare(`CREATE TRIGGER test_crash BEFORE UPDATE ON story_jobs WHEN ${when} BEGIN SELECT RAISE(ABORT, 'test crash'); END`).run();
  const heal = () => test.env.DB.prepare("DROP TRIGGER test_crash").run();
  const brokenPut = (suffix: string) => ({ ...test.env, STORIES: new Proxy(test.env.STORIES, {
    get(bucket, prop) {
      if (prop === "put") return async (...args: Parameters<typeof bucket.put>) => {
        if (args[0].endsWith(suffix)) throw new Error(`R2 unavailable ${secret}`);
        return bucket.put(...args);
      };
      const value = Reflect.get(bucket, prop);
      return typeof value === "function" ? value.bind(bucket) : value;
    },
  }) });

  it("asks for a fresh plan after a malformed one and never reads the rejected result again", async () => {
    results = [malformed, good()];
    await runs(4);
    expect(posts.map(post => post.url)).toEqual(Array(2).fill("/openrouter/router/openai/v1/chat/completions"));
    expect([resultReads(1), resultReads(2)]).toEqual([1, 1]);
    expect(await status()).toMatchObject({ stage: 1, status: "pending" });
    expect(await balance()).toMatchObject({ available: 5, reserved: 5, spent: 0 });
    expect(events("story_plan_rejected")).toEqual([{ event: "story_plan_rejected", jobId: id, format: "comicBook", stage: 0, task: "plan", generation: 1, reason: "invalid_plan_json", regenerate: true, finishReason: "stop", refused: false }]);
    expect(events("story_submission_accepted").map(entry => entry.requestId)).toEqual(["req-1", "req-2"]);
    expect(events("story_stage_completed")).toHaveLength(1);
  }, 20_000);

  it("fails after three rejected plans, releases the credits and keeps private text out of the logs", async () => {
    results = [malformed, unknownSpeaker(), {}];
    await runs(8);
    expect(posts).toHaveLength(3);
    expect([1, 2, 3].map(resultReads)).toEqual([1, 1, 1]);
    expect(await status()).toMatchObject({ stage: 0, status: "failed" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    expect(events("story_plan_rejected").map(({ reason, regenerate }) => [reason, regenerate]))
      .toEqual([["invalid_plan_json", true], ["unknown_speaker", true], ["missing_plan_output", false]]);
    expect(events("story_failed")).toEqual([expect.objectContaining({ jobId: id, task: "plan-3", reason: "plan_regenerations_exhausted" })]);
    const text = JSON.stringify(logs);
    for (const hidden of [secret, "Вокзал", "Реплика", "Painted", "fixture", "owner", "https://"]) expect(text).not.toContain(hidden);
  }, 20_000);

  it("retries transient failures against the same receipt, including one from the previous endpoint", async () => {
    results = [{ output: JSON.stringify(direction("comicBook")) }];
    await run();
    const failures = [
      (path: string) => path.endsWith("/status") ? new Response(null, { status: 503 }) : undefined,
      (path: string) => path.endsWith("/status") ? undefined : new Response(secret, { status: 500 }),
      () => { throw new TypeError(`network ${secret}`); },
    ];
    for (const failure of failures) { intercept = failure; await run(); expect((await status())?.status).toBe("pending"); }
    intercept = path => path.endsWith("/status") ? Response.json({ status: "IN_PROGRESS" }) : undefined;
    const quiet = logs.length;
    await run();
    expect(logs).toHaveLength(quiet);
    intercept = undefined;
    await run();
    expect(posts).toHaveLength(1);
    expect(await status()).toMatchObject({ stage: 1, status: "pending" });
    expect(await test.env.STORIES.head(storyKey(id, "plan-rejected"))).toBeNull();
    expect(events("story_attempt_failed").map(({ attempt, final, errorType, errorCode, httpStatus }) => [attempt, final, errorType, errorCode, httpStatus])).toEqual([
      [1, false, "ProviderError", "provider_status_failed", 503],
      [2, false, "ProviderError", "provider_result_failed", 500],
      [3, false, "ProviderError", "provider_status_network_error", undefined],
    ]);
    expect(JSON.stringify(logs)).not.toContain(secret);
  }, 20_000);

  it("reads a plan that was submitted with an earlier model instead of paying for a new one", async () => {
    results = [good()];
    await test.env.STORIES.put(storyKey(id, "plan-request"), "req-1");
    await runs(2);
    expect(posts.filter(post => post.url.startsWith("/openrouter/"))).toHaveLength(0);
    expect(resultReads(1)).toBe(1);
    expect((await status())?.stage).toBe(1);
    expect(await test.env.STORIES.head(storyKey(id, "plan"))).not.toBeNull();
  }, 20_000);

  it("submits once when the job write fails after the rejection and deliveries are duplicated", async () => {
    results = [malformed, good()];
    await run();
    await failOn("NEW.status='pending'");
    await test.expedite(id);
    await expect(processStory(test.env, id)).rejects.toThrow("test crash");
    await heal();
    await test.expedite(id);
    await Promise.all([1, 2, 3].map(() => processStory(test.env, id)));
    expect(posts).toHaveLength(2);
    expect(resultReads(1)).toBe(1);
    await run();
    expect(await status()).toMatchObject({ stage: 1 });
  }, 20_000);

  it("keeps the receipt when the rejection marker cannot be written", async () => {
    results = [malformed, good()];
    await run();
    await test.expedite(id);
    await processStory(brokenPut("plan-rejected"), id);
    expect(await status()).toMatchObject({ status: "pending", stage: 0 });
    expect(posts).toHaveLength(1);
    await runs(3);
    expect(posts).toHaveLength(2);
    expect(await status()).toMatchObject({ stage: 1 });
    expect(JSON.stringify(logs)).not.toContain(secret);
  }, 20_000);

  it("stops as unknown when a regenerated submission has no receipt", async () => {
    results = [malformed, good()];
    await runs(2);
    await test.expedite(id);
    await expect(processStory(brokenPut("plan-2-request"), id)).rejects.toThrow("R2 unavailable");
    expect(await status()).toMatchObject({ status: "submitting", provider_id: "plan-2" });
    expect(events("story_submission_checkpoint_failed")).toHaveLength(1);
    await runs(3);
    expect(posts).toHaveLength(2);
    expect(await status()).toMatchObject({ status: "unknown" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0 });
  }, 20_000);

  it("resumes from the regenerated receipt when the job write after it is lost", async () => {
    results = [malformed, good()];
    await runs(2);
    await failOn("OLD.status='submitting' AND NEW.status='processing'");
    await test.expedite(id);
    await expect(processStory(test.env, id)).rejects.toThrow("test crash");
    await heal();
    await runs(2);
    expect(posts).toHaveLength(2);
    expect(await status()).toMatchObject({ stage: 1 });
    expect(events("story_submission_recovered")).toHaveLength(1);
  }, 20_000);

  it("ends the job when it stopped after the last rejection was recorded", async () => {
    results = [malformed, malformed, malformed];
    await runs(5);
    await failOn("NEW.status IN ('failed','pending')");
    await test.expedite(id);
    await expect(processStory(test.env, id)).rejects.toThrow("test crash");
    await heal();
    await run();
    expect(posts).toHaveLength(3);
    expect(resultReads(3)).toBe(1);
    expect(await status()).toMatchObject({ status: "failed" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0 });
  }, 20_000);

  it("ignores a late rejection from a worker whose lease expired", async () => {
    results = [malformed, good()];
    await run();
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let first = true;
    intercept = async path => {
      if (first && !path.endsWith("/status")) { first = false; paused.resolve(); await resume.promise; }
      return undefined as unknown as Response;
    };
    await test.expedite(id);
    const stale = processStory(test.env, id);
    await paused.promise;
    await runs(2); // a new lease rejects the plan and submits the second one
    expect(posts).toHaveLength(2);
    resume.resolve();
    await stale;
    expect(events("story_lease_lost")).toHaveLength(1);
    expect(await status()).toMatchObject({ status: "processing" });
    await run();
    expect(posts).toHaveLength(2);
    expect(await status()).toMatchObject({ stage: 1 });
  }, 20_000);

  for (const takenOver of [true, false]) it(`does not submit after losing the lease between the receipt check and the POST (${takenOver ? "another worker submitted" : "no other worker yet"})`, async () => {
    results = [good()];
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let intercepted = false;
    // The write that marks the task before its POST, whether its status is inline or bound.
    const marksSubmitting = (sql: string, values: unknown[]) => /^update story_jobs set (?:(?! where ).)*\bstatus\b/.test(sql)
      && (sql.split(" where ")[0].includes("submitting") || values.includes("submitting"));
    const db = interceptD1(test.env.DB, marksSubmitting, async run => {
      intercepted = true;
      paused.resolve();
      await resume.promise;
      return run();
    });
    await test.expedite(id);
    const stale = processStory({ ...test.env, DB: db }, id);
    await Promise.race([paused.promise, stale]);
    expect(intercepted).toBe(true);
    expect(posts).toHaveLength(0);
    await test.expedite(id); // the lease expires
    if (takenOver) await processStory(test.env, id);
    resume.resolve();
    await stale;
    expect(posts).toHaveLength(takenOver ? 1 : 0);
    expect(events("story_lease_lost")).toEqual([expect.objectContaining({ jobId: id, task: "plan", status: "submitting" })]);
    await runs(takenOver ? 1 : 2); // the current owner finishes the plan
    expect(await status()).toMatchObject({ stage: 1 });
    expect(posts).toHaveLength(1);
    expect(events("story_unknown")).toEqual([]);
  }, 20_000);

  it("reserves the daily limit before it marks a story as submitting", async () => {
    const whenReserving: unknown[] = [];
    const db = interceptD1(test.env.DB, sql => sql.includes("fal_daily_usage"), async run => {
      whenReserving.push((await status())?.status);
      return run();
    });
    await test.expedite(id);
    await processStory({ ...test.env, DB: db }, id);
    expect(whenReserving).toEqual(["pending"]);
    expect(posts).toHaveLength(1);
  }, 20_000);

  it("logs refused and truncated plans without their text", async () => {
    results = [chat(null, "stop", `${secret} refusal`), chat(`{"title":"${secret}`, "length"), chat("{}", secret)];
    await runs(6);
    expect(posts).toHaveLength(3);
    expect(events("story_plan_rejected").map(({ reason, finishReason, refused }) => [reason, finishReason, refused])).toEqual([
      ["missing_plan_output", "stop", true], ["invalid_plan_json", "length", false], ["invalid_story_plan", "unknown", false],
    ]);
    expect(await status()).toMatchObject({ status: "failed" });
    expect(JSON.stringify(logs)).not.toContain(secret);
  }, 20_000);

  it("fails a request still queued after two hours and releases the credits", async () => {
    await run();
    intercept = () => Response.json({ status: "IN_QUEUE" });
    const real = Date.now;
    const clock = spyOn(Date, "now");
    try {
      clock.mockImplementation(() => real() + 7_100_000);
      await run();
      expect(await status()).toMatchObject({ status: "processing" });
      clock.mockImplementation(() => real() + 7_300_000);
      await run();
    } finally { clock.mockRestore(); }
    expect(posts).toHaveLength(1);
    expect(await status()).toMatchObject({ status: "failed" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0 });
    expect(events("story_failed")).toEqual([expect.objectContaining({ jobId: id, task: "plan", reason: "processing_timeout" })]);
  }, 20_000);

  it("logs a failed provider request by its safe error type only", async () => {
    await run();
    for (const [error_type, expected] of [["runner_error", "runner_error"], [`Bad ${secret}`, "unknown"], [undefined, "unknown"]]) {
      intercept = path => path.endsWith("/status") ? Response.json({ status: "COMPLETED", error: secret, error_type }) : new Response(secret, { status: 422 });
      await run();
      expect(events("story_provider_request_error").at(-1)).toEqual({ event: "story_provider_request_error", jobId: id, format: "comicBook", stage: 0, task: "plan", providerErrorType: expected });
      expect(events("story_attempt_failed").at(-1)).toMatchObject({ errorCode: "provider_result_failed", httpStatus: 422 });
    }
    expect(events("story_provider_request_error")).toHaveLength(3);
    expect(posts).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(secret);
  }, 20_000);

  it("logs the error type of a completed request whose result can still be read, and uses the result", async () => {
    results = [good()];
    await run();
    intercept = path => path.endsWith("/status") ? Response.json({ status: "COMPLETED", error: secret, error_type: "runner_error" }) : undefined;
    await run();
    expect(events("story_provider_request_error")).toEqual([{ event: "story_provider_request_error", jobId: id, format: "comicBook", stage: 0, task: "plan", providerErrorType: "runner_error" }]);
    expect(events("story_attempt_failed")).toEqual([]);
    expect(await status()).toMatchObject({ stage: 1, status: "pending" });
    expect(JSON.stringify(logs)).not.toContain(secret);
  }, 20_000);

  it("fails a story whose request did not complete, with a reason that names no provider", async () => {
    await run();
    intercept = () => Response.json({ status: "CANCELLED" });
    await run();
    expect(events("story_failed")).toEqual([{ event: "story_failed", jobId: id, format: "comicBook", stage: 0, task: "plan", reason: "provider_request_failed", attempts: 0 }]);
  }, 20_000);

  it("saves the bare request ID as the receipt and logs it with the model", async () => {
    await run();
    expect(await (await test.env.STORIES.get(storyKey(id, "plan-request")))!.text()).toBe("req-1");
    expect(events("story_submission_accepted")).toEqual([{ event: "story_submission_accepted", jobId: id, format: "comicBook", stage: 0, task: "plan", model: "claude-sonnet-5.6", requestId: "req-1" }]);
  }, 20_000);

  it("reads a receipt that holds a full reference at the address it names", async () => {
    await test.env.STORIES.put(storyKey(id, "plan-request"), JSON.stringify({ v: 1, provider: "fal", namespace: "other/model", id: "req-1" }));
    intercept = () => Response.json({ status: "IN_PROGRESS" });
    await run();
    expect(gets).toEqual(["/other/model/requests/req-1/status"]);
    expect(posts).toEqual([]);
  }, 20_000);

  it("fails a story without a request or a use of the daily limit when no key is set, and releases the credits", async () => {
    test.env.FAL_KEY = undefined;
    await run();
    expect(posts).toEqual([]);
    expect(await status()).toMatchObject({ stage: 0, status: "failed" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    expect(await test.env.DB.prepare("SELECT * FROM fal_daily_usage").first()).toBeNull();
    const task = { jobId: id, format: "comicBook", stage: 0, task: "plan" };
    expect(events("story_submission_rejected")).toEqual([{ event: "story_submission_rejected", ...task, model: "claude-sonnet-5.6", errorCode: "provider_not_configured" }]);
    expect(events("story_failed")).toEqual([{ event: "story_failed", ...task, reason: "submission_rejected", attempts: 0 }]);
  }, 20_000);

  it("keeps retrying a submitted request while no key is set, and reads it once the key is back", async () => {
    results = [good()];
    await run();
    test.env.FAL_KEY = undefined;
    await runs(4);
    expect(await status()).toMatchObject({ stage: 0, status: "pending" });
    expect(await balance()).toMatchObject({ reserved: 5 });
    expect(events("story_attempt_failed").map(({ attempt, final, errorType, errorCode }) => [attempt, final, errorType, errorCode]))
      .toEqual([1, 2, 3, 4].map(attempt => [attempt, false, "ProviderError", "provider_not_configured"]));
    test.env.FAL_KEY = "fixture";
    await run();
    expect(posts).toHaveLength(1);
    expect(await status()).toMatchObject({ stage: 1, status: "pending" });
  }, 20_000);

  it("logs create, read and delete failures without changing their responses", async () => {
    const { env, routes } = test;
    const request = (path: string, init?: RequestInit, bindings: object = env) => routes.request(`/api/stories${path}`, init, bindings);
    const create = (body: object, bindings: object = env) => request("", { method: "POST", headers: { "Content-Type": "application/json", "X-Test-User": "other" }, body: JSON.stringify(body) }, bindings);
    const broken = (method: string) => ({ ...env, STORIES: new Proxy(env.STORIES, { get(bucket, prop) {
      if (prop === method) return async () => { throw new Error(`R2 unavailable ${secret}`); };
      const value = Reflect.get(bucket, prop); return typeof value === "function" ? value.bind(bucket) : value;
    } }) });
    const input = fixture("comicBook");
    const failure = { errorType: "Error", errorCode: "unexpected_error" };
    expect((await request("", { method: "POST", headers: { "Content-Type": "application/json" }, body: `{${secret}` })).status).toBe(400);
    expect(logs).toEqual([]);

    expect((await create({ ...input, id: secret }, { ...env, FAL_KEY: undefined })).status).toBe(503);
    expect(logs.pop()).toEqual({ event: "story_create_unavailable", jobId: null, errorCode: "not_configured" });
    expect((await create(input, broken("get"))).status).toBe(503);
    expect(logs.pop()).toEqual({ event: "story_create_unavailable", jobId: input.id, ...failure });
    const form = new FormData();
    for (const [key, value] of Object.entries(input)) form.set(key, value);
    form.set("photo", new File([secret], `${secret}.jpg`, { type: "image/jpeg" }));
    const images = { input() { throw new Error(secret); } };
    expect((await request("", { method: "POST", headers: { "X-Test-User": "other" }, body: form }, { ...env, IMAGES: images })).status).toBe(422);
    expect(logs.pop()).toEqual({ event: "story_photo_failed", jobId: input.id, ...failure });
    expect((await create(input, broken("put"))).status).toBe(503);
    expect(logs.pop()).toEqual({ event: "story_create_failed", jobId: input.id, ...failure });

    await env.DB.prepare("UPDATE story_jobs SET status='ready' WHERE id=?").bind(id).run();
    for (const [path, artifact] of [["file", "export"], ["pages", "plan"], ["pages/1", "page-1"], ["thumbnail", "cover"]]) {
      expect((await request(`/${id}/${path}`)).status).toBe(404);
      expect(logs.pop()).toEqual({ event: "story_artifact_missing", jobId: id, artifact });
    }
    await env.STORIES.put(storyKey(id, "plan"), `{"title":"${secret}`);
    expect((await request(`/${id}/pages`)).status).toBe(404);
    expect(logs.pop()).toEqual({ event: "story_read_failed", jobId: id, view: "pages", errorType: "SyntaxError", errorCode: "unexpected_error" });
    for (const [path, view] of [["pages/0", "page"], ["thumbnail", "thumbnail"]]) {
      expect((await request(`/${id}/${path}`, {}, broken("get"))).status).toBe(404);
      expect(logs.pop()).toEqual({ event: "story_read_failed", jobId: id, view, ...failure });
    }
    await env.STORIES.put(storyKey(id, "cover"), secret);
    for (const path of ["pages/0", "thumbnail"]) {
      expect((await request(`/${id}/${path}`)).status).toBe(404);
      expect(logs.pop()).toEqual({ event: "story_artifact_invalid", jobId: id, artifact: "cover" });
    }
    await env.STORIES.put(storyKey(id, "cover"), png(0));
    expect((await request(`/${id}/thumbnail`, {}, { ...env, IMAGES: images })).status).toBe(200);
    expect(logs.pop()).toEqual({ event: "story_thumbnail_fallback", jobId: id, ...failure });

    expect((await request(`/${id}`, { method: "DELETE" }, broken("list"))).status).toBe(503);
    expect(logs.pop()).toEqual({ event: "story_delete_failed", jobId: id, ...failure });
    expect((await request(`/${secret}`)).status).toBe(404);
    expect(logs).toEqual([]);
  }, 20_000);

  it("lists nothing and opens nothing when no database is bound, and logs only the list", async () => {
    const request = (path: string) => test.routes.request(`/api/stories${path}`, {}, { ...test.env, DB: undefined });
    const list = await request("");
    expect([list.status, await list.json()]).toEqual([200, { jobs: [], nextCursor: null }]);
    expect(logs.splice(0)).toEqual([{ event: "story_list_unavailable", errorCode: "not_configured" }]);
    for (const view of ["file", "pages", "pages/0", "thumbnail"]) expect([view, (await request(`/${id}/${view}`)).status]).toEqual([view, 404]);
    expect(logs).toEqual([]);
  }, 20_000);

  it("does not open an unfinished story because its owner has a finished one", async () => {
    await test.env.DB.prepare(`INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at)
      VALUES ('finished','owner','comicBook','newsprint-pop','ready',4,0,0,0)`).run();
    for (const story of ["finished", id]) {
      await test.env.STORIES.put(storyKey(story, "plan"), JSON.stringify(direction("comicBook")));
      for (const artifact of ["cover", "export"]) await test.env.STORIES.put(storyKey(story, artifact), png(1));
    }
    for (const view of ["file", "pages", "pages/0", "thumbnail"]) {
      const open = async (story: string) => (await test.routes.request(`/api/stories/${story}/${view}`, {}, test.env)).status;
      expect([view, await open("finished"), await open(id)]).toEqual([view, 200, 404]);
    }
  }, 20_000);

  it("keeps the user ID out of the log when the database fails while reading stories", async () => {
    await test.env.DB.prepare("ALTER TABLE story_jobs RENAME TO unavailable").run();
    const user = "user_private";
    for (const path of ["", `/${id}/file`, `/${id}/pages`, `/${id}/thumbnail`]) {
      const { status } = await test.routes.request(`/api/stories${path}`, { headers: { "X-Test-User": user } }, test.env);
      expect([path, status]).toEqual([path, ["", `/${id}/file`].includes(path) ? 500 : 404]);
      expect(logs).toHaveLength(1);
      expect(Bun.inspect(logs.pop())).not.toContain(user);
    }
  }, 20_000);

  it("defers a regeneration that reaches the daily limit and resumes it later", async () => {
    results = [malformed, good()];
    test.env.FAL_DAILY_LIMIT = "1";
    await runs(3);
    expect(posts).toHaveLength(1);
    expect(await status()).toMatchObject({ stage: 0, status: "pending" });
    expect((await status())!.due_at).toBeGreaterThan(Date.now());
    expect(events("story_daily_limit_deferred")).toEqual([expect.objectContaining({ task: "plan-2", limit: 1 })]);
    expect(await balance()).toMatchObject({ reserved: 5 });
    test.env.FAL_DAILY_LIMIT = "5";
    await runs(2);
    expect(posts).toHaveLength(2);
    expect(resultReads(1)).toBe(1);
    expect(await status()).toMatchObject({ stage: 1 });
  }, 20_000);

  it("removes every plan attempt when the story is deleted", async () => {
    results = [malformed, malformed, malformed];
    await runs(6);
    const keys = async () => (await test.env.STORIES.list({ prefix: storyKey(id, "") })).objects.map(object => object.key.split("/").at(-1));
    expect(await keys()).toEqual(expect.arrayContaining(["plan-request", "plan-rejected", "plan-3-request", "plan-3-rejected"]));
    expect((await test.routes.request(`/api/stories/${id}`, { method: "DELETE" }, test.env)).status).toBe(204);
    expect(await keys()).toEqual([]);
  }, 20_000);
});

describe("provider answers and worker leases", () => {
  type Call = { method: string; url: string; redirect?: string; signal?: unknown };
  let test: Awaited<ReturnType<typeof setup>>;
  let id: string;
  let input: ReturnType<typeof fixture>;
  let calls: Call[];
  /** Overrides the provider's reply to one request; without it, requests are accepted and stay in progress. */
  let answer: ((call: Call) => Response | Promise<Response> | undefined) | undefined;
  let errors: ReturnType<typeof spyOn<Console, "error">>;
  let spies: { mockRestore(): void }[];

  beforeEach(async () => {
    test = await setup();
    [calls, answer] = [[], undefined];
    const original = globalThis.fetch;
    errors = spyOn(console, "error").mockImplementation(() => undefined);
    spies = [
      errors, spyOn(console, "info").mockImplementation(() => undefined),
      spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
        const url = arg instanceof Request ? arg.url : String(arg);
        if (["localhost", "127.0.0.1"].includes(new URL(url).hostname)) return original(arg, init);
        const { redirect, signal, method = "GET" } = arg instanceof Request ? arg : init ?? {};
        const call: Call = { method, url, redirect, signal };
        calls.push(call);
        return await answer?.(call) ?? Response.json(method === "POST" ? { request_id: `request-${posts()}` } : { status: "IN_PROGRESS" });
      }),
    ];
    input = fixture("comicBook");
    id = input.id;
    expect((await test.post(input)).status).toBe(202);
  });
  afterEach(async () => { spies.forEach(spy => spy.mockRestore()); await test.mf.dispose(); });

  const posts = () => calls.filter(call => call.method === "POST").length;
  /** One delivery, once the job is due or its lease has run out. */
  const run = async () => { await test.expedite(id); await processStory(test.env, id); };
  const outcome = async () => {
    const { reserved, spent } = await credits(test.env.DB).balance("owner");
    return { status: (await test.status(id))?.status, posts: posts(), reserved, spent };
  };
  /** Starts a delivery and stops it at the provider's answer to the next matching request. */
  async function stopAt(method: string, late: () => Response) {
    const reached = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    answer = async call => {
      if (call.method !== method) return undefined as unknown as Response;
      answer = undefined;
      reached.resolve();
      await resume.promise;
      return late();
    };
    await test.expedite(id);
    const worker = processStory(test.env, id);
    await Promise.race([reached.promise, worker]);
    expect(answer).toBeUndefined(); // the request was made
    return { finish: () => { resume.resolve(); return worker; } };
  }

  const refusals: [string, () => Response, "unknown" | "failed"][] = [
    ["a network error", () => { throw new TypeError("connection lost"); }, "unknown"],
    ["status 500", () => new Response(null, { status: 500 }), "unknown"],
    ["status 408", () => new Response(null, { status: 408 }), "unknown"],
    ["no request ID", () => Response.json({}), "unknown"],
    ["an unreadable body", () => new Response("<html>"), "unknown"],
    ["a request ID with other characters", () => Response.json({ request_id: "a/b" }), "unknown"],
    ["status 422", () => new Response(null, { status: 422 }), "failed"],
    ["status 429", () => new Response(null, { status: 429 }), "failed"],
  ];
  const submissionLogs: [string, () => Response, object, object][] = [
    ["a network error", () => { throw new TypeError("connection lost"); }, { event: "story_submission_failed", errorType: "ProviderError", errorCode: "provider_submit_network_error" }, { event: "story_unknown", reason: "submission_outcome_unknown" }],
    ["status 503", () => new Response(null, { status: 503 }), { event: "story_submission_failed", errorType: "ProviderError", errorCode: "provider_submit_failed", httpStatus: 503 }, { event: "story_unknown", reason: "submission_outcome_unknown" }],
    ["no request ID", () => Response.json({}), { event: "story_submission_failed", errorType: "ProviderError", errorCode: "provider_invalid_response" }, { event: "story_unknown", reason: "submission_outcome_unknown" }],
    ["status 422", () => new Response(null, { status: 422 }), { event: "story_submission_rejected", httpStatus: 422 }, { event: "story_failed", reason: "submission_rejected" }],
  ];
  for (const [name, reply, cause, end] of submissionLogs) it(`logs why a submission answered with ${name} ended the story`, async () => {
    answer = call => call.method === "POST" ? reply() : undefined;
    await run();
    const task = { jobId: id, format: "comicBook", stage: 0, task: "plan" };
    expect(errors.mock.calls.map(([entry]) => entry)).toEqual([{ ...task, model: "claude-sonnet-5.6", ...cause }, { ...task, attempts: 0, ...end }]);
  }, 20_000);
  for (const [name, reply, status] of refusals) it(`ends as ${status} after a submission is answered with ${name}, and never sends it again`, async () => {
    answer = call => call.method === "POST" ? reply() : undefined;
    for (let deliveries = 0; deliveries < 3; deliveries++) await run();
    expect(await outcome()).toEqual({ status, posts: 1, reserved: 0, spent: 0 });
  }, 20_000);

  /** Makes D1 itself refuse one kind of write to the story until `restore`. */
  async function refuseWrite(when: string) {
    await test.env.DB.prepare(`CREATE TRIGGER test_refuse BEFORE UPDATE ON story_jobs WHEN ${when} BEGIN SELECT RAISE(ABORT, 'test refusal'); END`).run();
    return { restore: () => test.env.DB.prepare("DROP TRIGGER test_refuse").run() };
  }

  it("returns the message to the queue when the database fails before the story is claimed", async () => {
    const deliver = async () => {
      const ack = mock(), retry = mock();
      await worker.queue({ messages: [{ body: { id, kind: "story" }, ack, retry }] } as never, test.env as never);
      return { acked: ack.mock.calls.length, retried: retry.mock.calls.length };
    };
    await test.expedite(id);
    const before = await test.status(id);
    const refusal = await refuseWrite("NEW.lease_id IS NOT NULL");
    expect(await deliver()).toEqual({ acked: 0, retried: 1 });
    expect(errors.mock.calls.map(([entry]) => entry)).toEqual([{ event: "story_queue_retry", jobId: id, errorType: "Error", errorCode: "unexpected_error" }]);
    expect(await test.status(id)).toEqual(before);
    expect(posts()).toBe(0);
    await refusal.restore();
    expect(await deliver()).toEqual({ acked: 1, retried: 0 });
    expect(posts()).toBe(1);
  }, 20_000);

  it("counts a failed attempt and sends nothing when the database fails to mark the submission", async () => {
    const saved = () => test.env.DB.prepare("SELECT status, attempts, lease_id FROM story_jobs WHERE id=?").bind(id).first();
    const refusal = await refuseWrite("NEW.status = 'submitting'");
    await run();
    expect(errors.mock.calls.map(([entry]) => entry)).toEqual([{
      event: "story_attempt_failed", jobId: id, format: "comicBook", stage: 0, task: "plan", attempt: 1, final: false, errorType: "Error", errorCode: "unexpected_error",
    }]);
    expect(await saved()).toEqual({ status: "pending", attempts: 1, lease_id: null });
    expect(posts()).toBe(0);
    await refusal.restore();
    await run();
    expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
  }, 20_000);

  it("does not restart a story that was submitted while a repeated request was being handled", async () => {
    // The first request stopped after saving its input.
    await test.env.DB.prepare("UPDATE story_jobs SET status='uploading' WHERE id=?").bind(id).run();
    const send = (env: StoryBindings) => test.routes.request("/api/stories", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }, env);
    let submission: Awaited<ReturnType<typeof stopAt>> | undefined;
    const slow = new Proxy(test.env.STORIES, { get(bucket, name) {
      const value = Reflect.get(bucket, name);
      if (typeof value !== "function") return value;
      if (name !== "head") return value.bind(bucket);
      // Between this request's reads and its write, another one queues the story and a worker submits it.
      return async (key: string) => {
        const saved = await bucket.head(key);
        expect((await send(test.env)).status).toBe(202);
        submission = await stopAt("POST", () => Response.json({ request_id: "first" }));
        return saved;
      };
    } });
    expect((await send({ ...test.env, STORIES: slow })).status).toBe(202);
    expect(submission).toBeDefined();
    expect((await test.status(id))?.status).toBe("submitting");
    await processStory(test.env, id); // the repeated request's own queue message
    await submission!.finish();
    expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
  }, 20_000);

  it("refuses a repeated request whose story ended while it was being handled", async () => {
    await test.env.DB.prepare("UPDATE story_jobs SET status='uploading' WHERE id=?").bind(id).run();
    const slow = new Proxy(test.env.STORIES, { get(bucket, name) {
      const value = Reflect.get(bucket, name);
      if (typeof value !== "function") return value;
      if (name !== "head") return value.bind(bucket);
      return async (key: string) => { await test.env.DB.prepare("UPDATE story_jobs SET status='failed' WHERE id=?").bind(id).run(); return bucket.head(key); };
    } });
    const response = await test.routes.request("/api/stories", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }, { ...test.env, STORIES: slow });
    expect(response.status).toBe(409);
    expect((await test.status(id))?.status).toBe("failed");
  }, 20_000);

  it("keeps the credits of a running story when a worker that lost its lease sees a failure", async () => {
    await run();
    const stale = await stopAt("GET", () => Response.json({ status: "CANCELLED" }));
    await run(); // the current worker sees the request in progress
    await stale.finish();
    expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
  }, 20_000);

  it("does not revive a story that ended as uncertain when its submission is accepted late", async () => {
    const stale = await stopAt("POST", () => Response.json({ request_id: "late" }));
    await run(); // the lease ran out and there is no receipt
    expect(await outcome()).toEqual({ status: "unknown", posts: 1, reserved: 0, spent: 0 });
    await stale.finish();
    await run();
    expect(await outcome()).toEqual({ status: "unknown", posts: 1, reserved: 0, spent: 0 });
  }, 20_000);

  it("does not submit when its lease runs out before the POST, even if no other worker took over", async () => {
    const real = Date.now;
    let elapsed = 0, reads = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => real() + elapsed);
    const slow = new Proxy(test.env.STORIES, { get(bucket, name) {
      const value = Reflect.get(bucket, name);
      if (typeof value !== "function") return value;
      if (name !== "get") return value.bind(bucket);
      return async (key: string) => { reads++; elapsed = 200_000; return bucket.get(key); }; // longer than the three-minute lease
    } });
    try { await processStory({ ...test.env, STORIES: slow }, id); } finally { clock.mockRestore(); }
    expect(reads).toBeGreaterThan(0);
    expect(posts()).toBe(0);
    await run();
    expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
  }, 20_000);

  for (const [name, stage, artifact, end] of [["a stage", 0, "plan", "pending"], ["the last stage", stages.comicBook.length - 1, "export", "ready"]] as const) {
    it(`counts up from the stage in the database when ${name} is finished, not from one read earlier`, async () => {
      await test.env.STORIES.put(storyKey(id, artifact), "finished");
      await test.env.DB.prepare("UPDATE story_jobs SET stage=? WHERE id=?").bind(stage, id).run();
      let writes = 0;
      const moveStage = async () => { writes++; await test.env.DB.prepare("UPDATE story_jobs SET stage=40 WHERE id=?").bind(id).run(); };
      // A finished story is written in a batch, every other step on its own.
      const db = end === "ready" ? new Proxy(test.env.DB, { get(database, method) {
        const value = Reflect.get(database, method);
        if (method === "batch") return async (statements: Parameters<typeof database.batch>[0]) => { await moveStage(); return database.batch(statements); };
        return typeof value === "function" ? value.bind(database) : value;
      } }) : interceptD1(test.env.DB, sql => /^update story_jobs set (?:(?! where ).)*\bstage\b/.test(sql), async run => { await moveStage(); return run(); });
      await test.expedite(id);
      await processStory({ ...test.env, DB: db }, id);
      expect(writes).toBe(1);
      expect(await test.status(id)).toMatchObject({ status: end, stage: 41 });
    }, 20_000);
  }

  it("charges the owner of the finished story, not of another one that has the same lease", async () => {
    await test.env.STORIES.put(storyKey(id, "export"), "finished");
    await test.env.DB.prepare("UPDATE story_jobs SET stage=? WHERE id=?").bind(stages.comicBook.length - 1, id).run();
    // The other row comes first, so a lookup by lease alone finds it.
    await test.env.DB.prepare(`INSERT INTO story_jobs (rowid,id,user_id,format,mood,status,stage,attempts,lease_id,due_at,created_at)
      VALUES (0,'other','stranger','comicBook','newsprint-pop','processing',0,0,'same-lease',9e15,0)`).run();
    const lease = spyOn(crypto, "randomUUID").mockReturnValue("same-lease" as ReturnType<typeof crypto.randomUUID>);
    try { await run(); } finally { lease.mockRestore(); }
    expect(await outcome()).toEqual({ status: "ready", posts: 0, reserved: 0, spent: 5 });
    expect((await test.status("other"))?.status).toBe("processing");
  }, 20_000);

  it("does not report a lost lease when a story without credits to settle is finished", async () => {
    await test.env.STORIES.put(storyKey(id, "export"), "finished");
    await test.env.DB.prepare("UPDATE story_jobs SET stage=? WHERE id=?").bind(stages.comicBook.length - 1, id).run();
    await test.env.DB.prepare("DELETE FROM credit_reservations").run();
    await run();
    expect(await outcome()).toEqual({ status: "ready", posts: 0, reserved: 0, spent: 0 });
    expect(errors).not.toHaveBeenCalled();
  }, 20_000);

  it("keeps the first receipt when another submission of the same task is accepted", async () => {
    const stale = await stopAt("POST", () => Response.json({ request_id: "second" }));
    await test.env.STORIES.put(storyKey(id, "plan-request"), "first");
    await stale.finish();
    await run();
    expect(calls.filter(call => call.method === "GET").map(call => call.url)).toEqual(["https://queue.fal.run/openrouter/router/requests/first/status"]);
  }, 20_000);

  it("keeps the first saved plan when a worker that lost its lease reads another one", async () => {
    const finished = (title: string) => (call: Call) => call.method === "POST" ? undefined : call.url.endsWith("/status") ? Response.json({ status: "COMPLETED" })
      : Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ...direction("comicBook"), title }) } }] });
    await run();
    const stale = await stopAt("GET", () => { answer = finished("Late plan"); return Response.json({ status: "COMPLETED" }); });
    answer = finished("First plan");
    await run();
    const title = async () => JSON.parse(await (await test.env.STORIES.get(storyKey(id, "plan")))!.text()).title;
    expect(await title()).toBe("First plan");
    await stale.finish();
    expect(calls.filter(call => call.url.endsWith("/requests/request-1"))).toHaveLength(2); // both read a plan
    expect(await title()).toBe("First plan");
    expect(await test.status(id)).toMatchObject({ stage: 1, status: "pending" });
  }, 20_000);

  it("fails a story without a request when paid generation is switched off", async () => {
    test.env.FAL_DAILY_LIMIT = "0";
    await run();
    expect(await outcome()).toEqual({ status: "failed", posts: 0, reserved: 0, spent: 0 });
  }, 20_000);

  it("fails a story as soon as its request ends with any other status than completed", async () => {
    await run();
    answer = () => Response.json({ status: "CANCELLED" });
    await run();
    expect(await outcome()).toEqual({ status: "failed", posts: 1, reserved: 0, spent: 0 });
  }, 20_000);

  it("gives up after five failed attempts to read the same request", async () => {
    await run();
    answer = () => new Response(null, { status: 503 });
    for (let attempt = 1; attempt <= 4; attempt++) await run();
    expect(await outcome()).toEqual({ status: "pending", posts: 1, reserved: 5, spent: 0 });
    await run();
    expect(await outcome()).toEqual({ status: "failed", posts: 1, reserved: 0, spent: 0 });
  }, 20_000);

  /** Moves the story to its reference sheet, whose finished request offers the image at `url`. */
  async function offerImage(url: string) {
    await test.env.STORIES.put(storyKey(id, "plan"), JSON.stringify(direction("comicBook")));
    await test.env.DB.prepare("UPDATE story_jobs SET stage=1,attempts=0 WHERE id=?").bind(id).run();
    answer = call => call.method === "POST" ? undefined
      : call.url.endsWith("/status") ? Response.json({ status: "COMPLETED" })
      : call.url.startsWith("https://queue.fal.run/") ? Response.json({ images: [{ url }] })
      : new Response("image");
  }
  const reference = async () => (await test.env.STORIES.get(storyKey(id, "reference")))?.text();

  it("keeps the first saved image when a worker that lost its lease downloads another one", async () => {
    const offer = async (image: string) => {
      await offerImage("https://v3.fal.media/files/image.png");
      const offered = answer!;
      answer = call => call.url.startsWith("https://v3.fal.media/") ? new Response(image) : offered(call);
    };
    await offer("first image");
    await run();
    const late = answer;
    const stale = await stopAt("GET", () => { answer = call => call.url.startsWith("https://v3.fal.media/") ? new Response("late image") : late!(call); return Response.json({ status: "COMPLETED" }); });
    answer = late;
    await run();
    expect(await reference()).toBe("first image");
    await stale.finish();
    expect(calls.filter(call => call.url.startsWith("https://v3.fal.media/"))).toHaveLength(2); // both downloaded an image
    expect(await reference()).toBe("first image");
    expect(await test.status(id)).toMatchObject({ stage: 2, status: "pending" });
  }, 20_000);

  it("downloads media only from the provider's own storage, over HTTPS", async () => {
    const trusted = "https://storage.googleapis.com/falserverless/a.png";
    await offerImage(trusted);
    await run();
    for (const url of ["https://images.example/a.png", "https://fal.media.example/a.png", "https://notfal.media/a.png", "http://v3.fal.media/a.png", "https://storage.googleapis.com/another-bucket/a.png", trusted]) {
      await offerImage(url);
      calls = [];
      await run();
      const queue = "https://queue.fal.run/openai/gpt-image-2.5/requests/request-1";
      expect(calls.map(call => call.url)).toEqual([`${queue}/status`, queue, ...(url === trusted ? [url] : [])]);
      expect(await reference()).toBe(url === trusted ? "image" : undefined);
    }
  }, 20_000);

  it("refuses redirects and sets a time limit on every request to the provider", async () => {
    await offerImage("https://v3.fal.media/a.png");
    await run(); await run();
    expect(await reference()).toBe("image");
    expect(calls.map(call => [call.method, new URL(call.url).hostname])).toEqual([["POST", "queue.fal.run"], ["GET", "queue.fal.run"], ["GET", "queue.fal.run"], ["GET", "v3.fal.media"]]);
    for (const call of calls) expect(call).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
  }, 20_000);

  describe("schedule and recovery", () => {
    let time: number;
    let clock: { mockRestore(): void };
    let sent: { body: unknown; delaySeconds?: number }[];

    beforeEach(() => {
      time = Date.now();
      clock = spyOn(Date, "now").mockImplementation(() => time);
      sent = [];
      test.env.GENERATION_QUEUE = { async send(body: unknown, options?: { delaySeconds?: number }) {
        sent.push({ body, delaySeconds: options?.delaySeconds });
      } } as unknown as StoryBindings["GENERATION_QUEUE"];
    });
    afterEach(() => clock.mockRestore());

    const unavailable = () => new Response(null, { status: 503 });
    const followUp = (delaySeconds: number) => ({ body: { id, kind: "story" }, delaySeconds });
    /** One delivery, and what it plans next. */
    const plannedBy = async () => {
      sent = [];
      await run();
      const job = (await test.status(id))!;
      return { status: job.status, dueIn: job.due_at - time, sent };
    };
    /** Saves the results of every earlier stage and moves the story to this one. */
    async function skipTo(stage: number) {
      for (const task of stages.comicBook.slice(0, stage).flat()) {
        await test.env.STORIES.put(storyKey(id, task), task === "plan" ? JSON.stringify(direction("comicBook")) : "artifact");
      }
      await test.env.DB.prepare("UPDATE story_jobs SET stage=? WHERE id=?").bind(stage, id).run();
    }
    const addStory = (name: string, status: string, dueAt: number) => test.env.DB.prepare(`INSERT INTO story_jobs
      (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,?,'comicBook','newsprint-pop',?,0,0,?,0)`).bind(name, name, status, dueAt).run();
    const recovered = async () => {
      sent = [];
      await maintainStories(test.env);
      return sent.map(({ body }) => body as { id: string; kind: string }).toSorted((a, b) => a.id.localeCompare(b.id));
    };

    it("queues a new story once, without a delay", async () => {
      const { createStory } = await import("./service");
      const next = fixture("comicBook");
      expect((await createStory(test.env, "another", next)).status).toBe(202);
      expect(sent).toEqual([{ body: { id: next.id, kind: "story" }, delaySeconds: 0 }]);
    });

    it("checks a request ten seconds after submitting it and after every check", async () => {
      const inTenSeconds = { status: "processing", dueIn: 10_000, sent: [followUp(10)] };
      expect(await plannedBy()).toEqual(inTenSeconds);
      expect(await plannedBy()).toEqual(inTenSeconds);
      expect(posts()).toBe(1);
    });

    it("counts the wait and dates the credits from the end of a slow run, not from its start", async () => {
      answer = () => { time += 60_000; return undefined; };
      expect(await plannedBy()).toEqual({ status: "processing", dueIn: 10_000, sent: [followUp(10)] });
      answer = () => { time += 60_000; return Response.json({ status: "CANCELLED" }); };
      expect(await plannedBy()).toEqual({ status: "failed", dueIn: 0, sent: [] });
      expect(await test.env.DB.prepare("SELECT status, updated_at FROM credit_reservations").first()).toEqual({ status: "released", updated_at: time });
    });

    it("plans nothing more after it lost its lease", async () => {
      await run();
      const stale = await stopAt("GET", () => Response.json({ status: "IN_PROGRESS" }));
      await run(); // the current worker
      sent = [];
      await stale.finish();
      expect(sent).toEqual([]);
    });

    it("waits ten seconds longer after each failed attempt", async () => {
      await run();
      answer = unavailable;
      expect(await plannedBy()).toEqual({ status: "pending", dueIn: 10_000, sent: [followUp(10)] });
      expect(await plannedBy()).toEqual({ status: "pending", dueIn: 20_000, sent: [followUp(20)] });
    });

    it("leaves a story to its worker for longer than the two minutes one call may take", async () => {
      const slow = await stopAt("POST", () => Response.json({ request_id: "slow" }));
      time += 120_000;
      await processStory(test.env, id); // a second delivery
      expect((await test.status(id))?.status).toBe("submitting");
      await slow.finish();
      expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
    });

    // A queue message can wait twelve hours at most; the scheduled run picks up a longer deferral.
    for (const [hour, dueIn, messages] of [[3, 21 * 3_600_000, 0], [21, 3 * 3_600_000, 1]]) it(`defers a story that meets the daily limit at ${hour}:00 until the next UTC midnight`, async () => {
      time = Date.UTC(2027, 0, 15, hour);
      test.env.FAL_DAILY_LIMIT = "1";
      await test.env.DB.prepare("INSERT INTO fal_daily_usage (day, submissions) VALUES ('2027-01-15', 1)").run();
      expect(await plannedBy()).toEqual({ status: "pending", dueIn, sent: Array(messages).fill(followUp(dueIn / 1000)) });
      expect(posts()).toBe(0);
      time = Date.UTC(2027, 0, 16);
      await processStory(test.env, id); // due without any help
      expect(posts()).toBe(1);
    });

    it("counts a submission towards the day its run began, also when the run passes UTC midnight", async () => {
      time = Date.UTC(2027, 0, 15, 23, 59, 59);
      const slow = new Proxy(test.env.STORIES, { get(bucket, name) {
        const value = Reflect.get(bucket, name);
        if (typeof value !== "function") return value;
        if (name !== "get") return value.bind(bucket);
        return async (key: string) => { time = Date.UTC(2027, 0, 16, 0, 0, 1); return bucket.get(key); };
      } });
      await test.expedite(id);
      await processStory({ ...test.env, STORIES: slow }, id);
      expect(new Date(time).toISOString()).toStartWith("2027-01-16");
      expect(posts()).toBe(1);
      expect((await test.env.DB.prepare("SELECT day, submissions FROM fal_daily_usage").all()).results).toEqual([{ day: "2027-01-15", submissions: 1 }]);
    });

    it("keeps checking a running request when the daily limit stops the other tasks of its stage", async () => {
      await skipTo(2);
      test.env.FAL_DAILY_LIMIT = "1";
      expect(await plannedBy()).toEqual({ status: "processing", dueIn: 10_000, sent: [followUp(10)] });
      expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
    });

    it("counts an uncertain submission towards the daily limit", async () => {
      const { createStory } = await import("./service");
      test.env.FAL_DAILY_LIMIT = "1";
      answer = call => { if (call.method === "POST") throw new TypeError("connection lost"); return undefined; };
      await run();
      expect(await outcome()).toEqual({ status: "unknown", posts: 1, reserved: 0, spent: 0 });
      answer = undefined;
      const next = fixture("comicBook");
      expect((await createStory(test.env, "another", next)).status).toBe(202);
      await processStory(test.env, next.id);
      expect(posts()).toBe(1);
      expect((await test.status(next.id))?.status).toBe("pending");
    });

    it("forgets failed attempts after a successful check", async () => {
      await run();
      for (let round = 0; round < 2; round++) {
        answer = unavailable;
        for (let attempt = 1; attempt <= 4; attempt++) await run();
        expect((await test.status(id))?.status).toBe("pending");
        answer = undefined;
        await run();
        expect(await outcome()).toEqual({ status: "processing", posts: 1, reserved: 5, spent: 0 });
      }
    });

    it("forgets failed attempts when a stage is finished", async () => {
      const last = stages.comicBook.length - 1;
      await skipTo(last);
      // The stage before the last one has its results after four failed attempts.
      await test.env.DB.prepare("UPDATE story_jobs SET stage=?,attempts=4 WHERE id=?").bind(last - 1, id).run();
      await run();
      expect(await test.status(id)).toMatchObject({ stage: last, status: "pending" });
      answer = unavailable; // the renderer
      for (let attempt = 1; attempt <= 4; attempt++) await run();
      expect((await test.status(id))?.status).toBe("pending");
      await run();
      expect((await test.status(id))?.status).toBe("failed");
    });

    it("takes a file of 16 MiB from the renderer, and no larger one", async () => {
      const limit = 16 * 1024 * 1024;
      let size = limit + 1;
      answer = call => new URL(call.url).hostname === "renderer.invalid" ? new Response(new Uint8Array(size)) : undefined;
      await skipTo(stages.comicBook.length - 1);
      await run();
      expect(errors.mock.calls.at(-1)).toEqual([expect.objectContaining({ event: "story_attempt_failed", errorType: "StoryError", errorCode: "renderer_response_exceeded_size_limit" })]);
      expect([(await test.status(id))?.status, await test.env.STORIES.head(storyKey(id, "export"))]).toEqual(["pending", null]);
      size = limit;
      await run();
      expect((await test.status(id))?.status).toBe("ready");
      expect((await test.env.STORIES.head(storyKey(id, "export")))?.size).toBe(limit);
    });

    it("queues a due story again, also one that stopped while submitting, but none that is not due or has ended", async () => {
      await test.env.DB.prepare("UPDATE story_jobs SET status='submitting',due_at=? WHERE id=?").bind(time, id).run();
      await addStory("not-due", "pending", time + 1);
      for (const status of ["ready", "failed", "unknown"]) await addStory(status, status, 0);
      expect(await recovered()).toEqual([{ id, kind: "story" }]);
    });

    it("queues the thirty stories that have waited longest", async () => {
      const name = (index: number) => `waiting-${String(index).padStart(2, "0")}`;
      // The longest wait is stored last and has the last name.
      for (let index = 0; index < 32; index++) await addStory(name(index), "processing", 1000 - index);
      expect((await recovered()).map(story => story.id)).toEqual(Array.from({ length: 30 }, (_, index) => name(index + 2)));
    });
  });
});

describe("reserving credits for a story", () => {
  const time = Date.UTC(2026, 11, 20, 12), month = "2026-12";
  let test: Awaited<ReturnType<typeof setup>>;
  let logs: unknown[][];
  let spies: { mockRestore(): void }[];
  beforeEach(async () => {
    test = await setup();
    logs = [];
    const capture = (...args: unknown[]) => { logs.push(args); };
    spies = [spyOn(console, "error").mockImplementation(capture), spyOn(console, "info").mockImplementation(capture), spyOn(Date, "now").mockImplementation(() => time)];
  });
  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    await test.mf.dispose();
  });
  const run = (sql: string, ...values: unknown[]) => test.env.DB.prepare(sql).bind(...values).run();
  const rows = async (table: string) => (await test.env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results;
  const addJob = (id: string, user: string, status: string) =>
    run("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,?,'motionStory','other',?,0,0,0,0)", id, user, status);
  const addReservation = (id: string, user: string, status: string) =>
    run("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at,amount) VALUES (?,?,?,?,1,1,5)", id, user, month, status);
  const send = (body: object, env: Partial<StoryBindings> = {}) => test.routes.request("/api/stories", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Test-User": "user_private" }, body: JSON.stringify(body),
  }, { ...test.env, ...env });
  const charged = async (user = "user_private") => { const { reserved, spent } = await credits(test.env.DB).balance(user); return [reserved, spent]; };
  /** Runs `change` after the request has found no conflict, right before it reserves. */
  const beforeReserving = (change: () => Promise<unknown>) => interceptD1(test.env.DB, sql => /^insert (or ignore )?into credit_periods\b/.test(sql), async execute => { await change(); return execute(); });
  /** The database with its next batch replaced. Statements are D1's own. */
  const withBatch = (batch: (statements: D1PreparedStatement[]) => Promise<unknown>) => {
    let used = false;
    const DB = new Proxy(test.env.DB, { get(db, name) {
      const value = Reflect.get(db, name);
      if (typeof value !== "function") return value;
      return name === "batch" ? (statements: D1PreparedStatement[]) => { if (used) return db.batch(statements); used = true; return batch(statements); } : value.bind(db);
    } });
    return { DB, get used() { return used; } };
  };
  /** Storage that refuses the upload, so the new row stays as it was inserted. */
  const refusing = () => new Proxy(test.env.STORIES, { get(bucket, name) {
    if (name === "put") return async () => { throw new Error("R2 unavailable"); };
    const value = Reflect.get(bucket, name);
    return typeof value === "function" ? value.bind(bucket) : value;
  } });

  it("saves every value of a new story in its own column", async () => {
    const { createStory } = await import("./service");
    const { id, format, mood } = fixture("childrensBook");
    const story = "PRIVATE story text ".repeat(6).trim();
    const photo = new File(["photo"], "photo.jpg", { type: "image/jpeg" });
    await expect(createStory({ ...test.env, STORIES: refusing() }, "user_private", { id, format, mood, story, theme: "PRIVATE theme", photo })).rejects.toThrow("R2 unavailable");
    expect(await rows("story_jobs")).toEqual([{
      id, user_id: "user_private", format, mood, status: "uploading", stage: 0, attempts: 0, provider_id: null, lease_id: null,
      due_at: time + 180_000, created_at: time, theme: "PRIVATE theme", story_preview: story, has_photo: 1,
    }]);
    expect(await rows("credit_reservations")).toEqual([{ generation_id: `story:${id}`, user_id: "user_private", month, status: "reserved", created_at: time, updated_at: time, amount: 4 }]);
  });

  it("saves a story without a theme and a photo as such", async () => {
    const input = fixture("comicBook");
    expect((await send(input, { STORIES: refusing() })).status).toBe(503);
    expect(await rows("story_jobs")).toMatchObject([{ id: input.id, theme: null, story_preview: input.story, has_photo: 0 }]);
  });

  it("creates one of ten different stories sent at once, and one of ten equal ones", async () => {
    test.env.MONTHLY_CREDITS = "1000";
    const responses = await Promise.all(Array.from({ length: 10 }, () => send(fixture("comicBook"))));
    expect(responses.map(({ status }) => status).sort()).toEqual([202, ...Array(9).fill(409)]);
    expect(await rows("story_jobs")).toHaveLength(1);
    expect(await charged()).toEqual([5, 0]);
    await run("UPDATE story_jobs SET status='ready'");
    const again = fixture("motionStory");
    expect((await Promise.all(Array.from({ length: 10 }, () => send(again)))).map(({ status }) => status)).toEqual(Array(10).fill(202));
    expect(await rows("story_jobs")).toHaveLength(2);
    expect(await charged()).toEqual([9, 0]);
  }, 20_000);

  for (const status of ["uploading", "pending", "submitting", "processing"]) it(`charges nothing when another story of the user is ${status} by the time it reserves`, async () => {
    const other = crypto.randomUUID();
    const response = await send(fixture("comicBook"), { DB: beforeReserving(() => addJob(other, "user_private", status)) });
    expect(response.status).toBe(409);
    expect((await rows("story_jobs")).map(({ id }) => id)).toEqual([other]);
    expect(await charged()).toEqual([0, 0]);
  });

  it("refuses before it reserves when the user has an active story, or the ID has a story or a reservation of anyone", async () => {
    const input = fixture("comicBook");
    let reserving = 0;
    const DB = beforeReserving(async () => { reserving++; });
    const active = ["uploading", "pending", "submitting", "processing"].map(status => [`active: ${status}`, () => addJob(crypto.randomUUID(), "user_private", status)] as const);
    const taken = ["ready", "failed", "unknown"].map(status => [`ID taken: ${status}`, () => addJob(input.id, "other", status)] as const);
    const reserved = ["reserved", "committed", "released"].flatMap(status => ["user_private", "other"].map(user =>
      [`reservation: ${status}, ${user}`, () => addReservation(`story:${input.id}`, user, status)] as const));
    for (const [name, prepare] of [...active, ...taken, ...reserved]) {
      await prepare();
      const before = [await rows("story_jobs"), await rows("credit_reservations")];
      const response = await send(input, { DB });
      expect([name, response.status, await response.json(), reserving]).toEqual([name, 409, { error: "An active story or duplicate request already exists." }, 0]);
      expect([await rows("story_jobs"), await rows("credit_reservations")]).toEqual(before);
      for (const table of ["story_jobs", "credit_reservations"]) await run(`DELETE FROM ${table}`);
    }
    // None of these are in the way.
    for (const status of ["ready", "failed", "unknown"]) await addJob(crypto.randomUUID(), "user_private", status);
    await addJob(crypto.randomUUID(), "other", "processing");
    for (const id of [input.id, `story:${input.id}:1`, `story:${crypto.randomUUID()}`]) await run("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at) VALUES (?,'user_private',?,'reserved',1,1)", id, month);
    expect([(await send(input, { DB })).status, reserving]).toEqual([202, 1]);
  });

  it("charges each format its configured price", async () => {
    const env = { MONTHLY_CREDITS: "100", COMIC_BOOK_CREDITS: "7", CHILDRENS_BOOK_CREDITS: "11", MOTION_STORY_CREDITS: "13" };
    for (const [format, price] of [["comicBook", 7], ["childrensBook", 11], ["motionStory", 13]] as const) {
      const input = fixture(format);
      expect((await send(input, env)).status).toBe(202);
      expect([format, await rows("credit_reservations")]).toMatchObject([format, [{ generation_id: `story:${input.id}`, amount: price }]]);
      for (const table of ["story_jobs", "credit_reservations"]) await run(`DELETE FROM ${table}`);
    }
  });

  for (const [name, other] of [
    ["format", fixture("motionStory")], ["mood", { ...fixture("comicBook"), mood: "ligne-claire" }],
  ] as const) it(`refuses a request ID again with a different ${name}, also when the first request lands right before it reserves`, async () => {
    const first = fixture("comicBook"), second = { ...other, id: first.id };
    expect((await send(first)).status).toBe(202);
    const before = [await rows("story_jobs"), await rows("credit_reservations")];
    for (const status of ["pending", "ready"]) {
      await run("UPDATE story_jobs SET status=?", status);
      const response = await send(second);
      expect([response.status, await response.json()]).toEqual([409, { error: "Story request already exists." }]);
    }
    await run("UPDATE story_jobs SET status='pending'");
    expect([await rows("story_jobs"), await rows("credit_reservations")]).toEqual(before);

    for (const table of ["story_jobs", "credit_reservations"]) await run(`DELETE FROM ${table}`);
    const response = await send(second, { DB: beforeReserving(async () => { expect((await send(first)).status).toBe(202); }) });
    expect([response.status, await response.json()]).toEqual([409, { error: "An active story or duplicate request already exists." }]);
    expect([await rows("story_jobs"), await rows("credit_reservations")]).toEqual(before);
  });

  it("is not held up by the user's finished stories or another user's running one", async () => {
    const DB = beforeReserving(async () => {
      for (const status of ["ready", "failed", "unknown"]) await addJob(crypto.randomUUID(), "user_private", status);
      for (const status of ["uploading", "pending", "submitting", "processing"]) await addJob(crypto.randomUUID(), "other", status);
    });
    expect((await send(fixture("comicBook"), { DB })).status).toBe(202);
    expect(await charged()).toEqual([5, 0]);
  });

  it("charges nothing when another user takes the request ID first, even if that story has ended", async () => {
    const input = fixture("comicBook");
    expect((await send(input, { DB: beforeReserving(() => addJob(input.id, "other", "ready")) })).status).toBe(409);
    expect(await rows("story_jobs")).toMatchObject([{ id: input.id, user_id: "other", status: "ready" }]);
    expect(await charged()).toEqual([0, 0]);
  });

  it("answers a repeated request from the story alone, without looking for conflicts", async () => {
    const input = fixture("comicBook");
    expect((await send(input)).status).toBe(202);
    const reads: string[] = [];
    const DB = interceptD1(test.env.DB, sql => { reads.push(sql); return false; }, execute => execute());
    const response = await send(input, { DB });
    expect([response.status, await response.json()]).toEqual([202, { id: input.id }]);
    expect(reads).toEqual([expect.stringMatching(/^select .* from story_jobs where/)]);
    expect(await charged()).toEqual([5, 0]);
  });

  for (const status of ["reserved", "committed", "released"]) it(`creates no story on a ${status} reservation that was already there`, async () => {
    const input = fixture("comicBook");
    let before: unknown;
    const DB = beforeReserving(async () => { await addReservation(`story:${input.id}`, "user_private", status); before = await rows("credit_reservations"); });
    expect((await send(input, { DB })).status).toBe(409);
    expect(await rows("story_jobs")).toEqual([]);
    expect(await rows("credit_reservations")).toEqual(before as never);
  });

  it("creates no story unless its own reservation was made right before it", async () => {
    const input = fixture("comicBook");
    // Each of these changes one row, like the reservation would.
    for (const [id, user, status] of [["unrelated", "user_private", "reserved"], [`story:${input.id}`, "other", "reserved"], [`story:${input.id}`, "user_private", "released"], [`story:${input.id}`, "user_private", "committed"]]) {
      await run("DELETE FROM credit_reservations");
      const batched = withBatch(([, job]) => test.env.DB.batch([
        test.env.DB.prepare("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at,amount) VALUES (?,?,?,?,1,1,5)").bind(id, user, month, status), job,
      ]));
      await send(input, { DB: batched.DB });
      expect(batched.used).toBe(true);
      expect([id, user, status, await rows("story_jobs")]).toEqual([id, user, status, []]);
    }
    // The reservation is there, but the statement right before the story changed nothing.
    await run("DELETE FROM credit_reservations");
    const late = withBatch(([reservation, job]) => test.env.DB.batch([reservation, test.env.DB.prepare("UPDATE credit_reservations SET amount=1 WHERE 0"), job])
      .then(([first, , last]) => [first, last]));
    await send(input, { DB: late.DB });
    expect(late.used).toBe(true);
    expect(await rows("credit_reservations")).toHaveLength(1);
    expect(await rows("story_jobs")).toEqual([]);
    // Nor is the request treated as created: its text is not stored.
    expect(await test.env.STORIES.head(storyKey(input.id, "input"))).toBeNull();
  });

  it("creates no story when the credits do not suffice, also when they are used up right before it reserves", async () => {
    test.env.MONTHLY_CREDITS = "9";
    const DB = beforeReserving(() => addReservation("portrait", "user_private", "committed"));
    expect((await send(fixture("comicBook"), { DB })).status).toBe(402);
    expect(await rows("story_jobs")).toEqual([]);
    expect(await charged()).toEqual([0, 5]);
    expect((await send(fixture("motionStory"))).status).toBe(202);
    expect(await charged()).toEqual([4, 5]);
  });

  describe("when the database fails", () => {
    const input = { ...fixture("comicBook"), story: "PRIVATE story text ".repeat(6), theme: "PRIVATE theme" };
    const refused = async (response: Response) => {
      expect(response.status).toBe(503);
      const text = await response.text() + Bun.inspect(logs);
      expect(logs).toEqual([[expect.objectContaining({ event: "story_create_failed", jobId: input.id })]]);
      for (const value of ["user_private", "PRIVATE"]) expect(text).not.toContain(value);
      logs.length = 0;
    };
    const retry = async () => {
      expect((await Promise.all([send(input), send(input)])).map(({ status }) => status)).toEqual([202, 202]);
      expect(await rows("story_jobs")).toMatchObject([{ id: input.id, status: "pending" }]);
      expect(await charged()).toEqual([5, 0]);
    };

    for (const table of ["credit_reservations", "story_jobs"]) it(`keeps neither the reservation nor the story when the write to ${table} fails, and a retry charges once`, async () => {
      await run(`CREATE TRIGGER test_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'planted'); END`);
      await refused(await send(input));
      expect([await rows("credit_reservations"), await rows("story_jobs")]).toEqual([[], []]);
      await run("DROP TRIGGER test_fail");
      await retry();
    });

    it("keeps neither when the batch is not sent, and a retry charges once", async () => {
      await refused(await send(input, { DB: withBatch(async () => { throw new Error("D1_ERROR: planted"); }).DB }));
      expect([await rows("credit_reservations"), await rows("story_jobs")]).toEqual([[], []]);
      await retry();
    });

    it("keeps both when only the answer is lost, and a retry goes on without a second charge", async () => {
      await refused(await send(input, { DB: withBatch(async statements => { await test.env.DB.batch(statements); throw new Error("D1_ERROR: planted"); }).DB }));
      expect(await rows("story_jobs")).toMatchObject([{ id: input.id, status: "uploading" }]);
      expect(await charged()).toEqual([5, 0]);
      await retry();
    });

    it("reserves nothing when the month cannot be recorded", async () => {
      await refused(await send(input, { DB: beforeReserving(async () => { throw new Error("D1_ERROR: planted"); }) }));
      expect([await rows("credit_reservations"), await rows("story_jobs")]).toEqual([[], []]);
      await retry();
    });
  });
});

describe("interceptD1", () => {
  it("wraps a raw query and the same Drizzle query in every way of running them, and leaves the rest real", async () => {
    const { mf, env } = await setup();
    try {
      await env.DB.prepare("INSERT INTO fal_daily_usage (day, submissions) VALUES ('2026-01-01', 7), ('2026-01-02', 8)").run();
      const seen: [string, unknown[]][] = [];
      const calls: string[] = [];
      const db = interceptD1(env.DB, (sql, values) => { seen.push([sql, values]); return values.includes("2026-01-01"); }, async run => {
        calls.push("before");
        const result = await run();
        calls.push("after");
        return result;
      });
      /** Each query is wrapped exactly once. */
      const intercepted = async <T>(query: PromiseLike<T>) => { const result = await query; expect(calls.splice(0)).toEqual(["before", "after"]); return result; };
      const raw = (day: string) => db.prepare(`SELECT "submissions"
        FROM \`fal_daily_usage\`   WHERE day = ? AND 'x' = 'x'`).bind(day);
      expect(await intercepted(raw("2026-01-01").first<unknown>())).toEqual({ submissions: 7 });
      expect((await intercepted(raw("2026-01-01").all())).results).toEqual([{ submissions: 7 }]);
      expect(await intercepted(raw("2026-01-01").raw())).toEqual([[7]]);
      expect((await intercepted(raw("2026-01-01").run())).success).toBe(true);
      expect(seen[0]).toEqual(["select submissions from fal_daily_usage where day = ? and x = x", ["2026-01-01"]]);

      const built = (day: string) => getDb(db).select({ submissions: falDailyUsage.submissions }).from(falDailyUsage).where(eq(falDailyUsage.day, day));
      seen.length = 0;
      expect(await intercepted(built("2026-01-01").get())).toEqual({ submissions: 7 });
      expect(seen[0]).toEqual(["select submissions from fal_daily_usage where fal_daily_usage.day = ?", ["2026-01-01"]]);
      expect(await intercepted(built("2026-01-01").all())).toEqual([{ submissions: 7 }]);
      expect(await intercepted(getDb(db).update(falDailyUsage).set({ submissions: 9 }).where(eq(falDailyUsage.day, "2026-01-01")).run())).toMatchObject({ success: true });

      expect(await raw("2026-01-02").first<unknown>()).toEqual({ submissions: 8 });
      expect(await built("2026-01-02").get()).toEqual({ submissions: 8 });
      const batch = await db.batch([raw("2026-01-02"), raw("2026-01-02")]);
      expect(batch.map(({ results }) => results)).toEqual([[{ submissions: 8 }], [{ submissions: 8 }]]);
      expect(await getDb(db).batch([built("2026-01-02"), built("2026-01-02")])).toEqual([[{ submissions: 8 }], [{ submissions: 8 }]]);
      // A test that means to hold a batched statement must not pass without holding it.
      await expect(db.batch([raw("2026-01-02"), raw("2026-01-01")])).rejects.toThrow("inside a batch");
      await expect((async () => getDb(db).batch([built("2026-01-02"), built("2026-01-01")]))()).rejects.toThrow("inside a batch");
      expect(calls).toEqual([]);
    } finally { await mf.dispose(); }
  });
});

describe("story list summary", () => {
  it("keeps a trimmed preview of at most 300 characters", async () => {
    const { storyPreview } = await import("./service");
    expect(storyPreview("  short story  ")).toBe("short story");
    expect([...storyPreview("ю".repeat(400))]).toHaveLength(301);
    expect(storyPreview("ю".repeat(400)).endsWith("…")).toBe(true);
  });
});

describe("one story by id", () => {
  it("finds a story older than the first page for its owner only", async () => {
    const { mf, env, routes, list } = await setup();
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const ids = Array.from({ length: 21 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
      for (const [index, id] of ids.entries()) await env.DB.prepare("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at,theme,story_preview,has_photo) VALUES (?,?,'comicBook','ligne-claire','ready',2,0,0,?,'A boat','It floated.',1)").bind(id, "owner", index + 1).run();
      const get = (id: string, user = "owner") => routes.request(`/api/stories/${id}`, { headers: { "X-Test-User": user } }, env);
      const page = await (await list()).json() as { jobs: { id: string }[] };
      expect(page.jobs.some(job => job.id === ids[0])).toBe(false);
      const response = await get(ids[0]);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ job: { id: ids[0], format: "comicBook", mood: "ligne-claire", status: "ready", stage: 2, total: stages.comicBook.length, createdAt: 1, theme: "A boat", storyPreview: "It floated.", hasPhoto: true } });
      expect((await (await list()).json() as { jobs: object[] }).jobs[0]).toEqual((await (await get(ids[20])).json() as { job: object }).job);
      for (const missing of [await get(ids[0], "stranger"), await get("00000000-0000-4000-8000-999999999999"), await get("nonsense")]) {
        expect(missing.status).toBe(404);
        expect(await missing.json()).toEqual({ error: "not_found" });
      }
      expect(errors).not.toHaveBeenCalled();
      await env.DB.prepare("ALTER TABLE story_jobs RENAME TO unavailable").run();
      expect((await get(ids[0])).status).toBe(503);
      expect(errors.mock.calls.some(([entry]) => (entry as { event?: string }).event === "story_read_failed")).toBe(true);
    } finally { errors.mockRestore(); await mf.dispose(); }
  });
});
