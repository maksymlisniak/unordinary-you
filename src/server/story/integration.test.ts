import { credits } from "../credits";
import { describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { testImagesBinding } from "../../../test/images";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import { getDb } from "../db/db";
import worker, { app } from "../index";
import type { AppEnv } from "../middlewares/auth";
import { storyFormats, storyLength, type StoryFormat } from "../../shared/story";
import { maintainStories, processStory, storyKey, type StoryBindings } from "./jobs";
import { parsePlan, stages, submission } from "./pipeline";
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

describe("story registry and plans", () => {
  it("counts Unicode input, expands templates and rejects missing registry fields", () => {
    expect(storyLength("  🌙ю  ")).toBe(2);
    const { format, mood } = fixture("comicBook");
    const prompts = snapshotPrompts(parsePromptRegistry(registry), format, mood);
    expect(() => snapshotPrompts({ ...parsePromptRegistry(registry), pipeline: {} }, format, mood)).toThrow();
    expect(submission(format, "plan", { registry: prompts, story: "Луна & море" }).payload.prompt)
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
    const page = submission(format, "page-1", { registry: prompts, story: "" }, parsed, "https://ref").payload.prompt;
    const reference = submission(format, "reference", { registry: prompts, story: "" }, parsed).payload.prompt;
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
      const cost = winner.format === "motionStory" ? 6 : 5;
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
      const db = new Proxy(env.DB, {
        get(target, prop) {
          if (prop !== "prepare") return Reflect.get(target, prop, target);
          return (sql: string) => {
            const statement = target.prepare(sql);
            if (inserted || !sql.startsWith("SELECT id,status,format,mood")) return statement;
            return {
              bind(...values: unknown[]) {
                const bound = statement.bind(...values);
                return { async first() {
                  const before = await bound.first();
                  inserted = true;
                  expect((await createStory(env, "owner", input)).status).toBe(202);
                  return before;
                } };
              },
            };
          };
        },
      });
      expect(await createStory({ ...env, DB: db }, "owner", input)).toEqual({ status: 202, body: { id: input.id } });
      expect(await status(input.id)).toMatchObject({ status: "pending" });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 5, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("leaves no story or partial reservation when its cost exceeds the balance", async () => {
    const { mf, env, post, list } = await setup();
    try {
      env.MONTHLY_CREDITS = "5";
      expect((await post(fixture("motionStory"))).status).toBe(402);
      expect(await (await list()).json()).toMatchObject({ jobs: [] });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ available: 5, reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("settles legacy credit rows only when the terminal state write succeeds", async () => {
    const { mf, env, post, status, expedite } = await setup();
    try {
      const input = fixture("comicBook");
      const { id } = input;
      expect((await post(input)).status).toBe(202);
      await env.DB.prepare("DELETE FROM credit_reservations WHERE generation_id=?").bind(`story:${id}`).run();
      await credits(env.DB).reserve("owner", `story:${id}:1`);
      await credits(env.DB).reserve("owner", `story:${id}:2`);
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

  for (const format of formats) it(`resumes and exports ${format} using saved artifacts`, async () => {
    const test = await setup();
    const { env } = test;
    const input = fixture(format);
    const { id } = input;
    const requests: string[] = [];
    let failRender = true;
    const original = globalThis.fetch;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
      const url = new URL(arg instanceof Request ? arg.url : String(arg));
      if (url.hostname === "queue.fal.run") {
        if (init?.method === "POST") {
          requests.push(url.pathname);
          if (url.pathname.endsWith("/edit")) {
            expect(JSON.parse(String(init.body)).image_urls[0]).toStartWith("data:image/png;base64,");
          }
          return Response.json({ request_id: String(requests.length) });
        }
        if (url.pathname.endsWith("/status")) return Response.json({ status: "COMPLETED" });
        if (url.pathname.startsWith("/openrouter/")) return Response.json({ output: JSON.stringify(direction(format)) });
        return Response.json({ images: [{ url: "https://v3.fal.media/image" }],
          audio: { url: "https://storage.googleapis.com/falserverless/audio.wav" } });
      }
      if (url.hostname === "renderer.invalid") {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer fixture" });
        expect(init?.redirect).toBe("error");
        const form = init?.body as FormData;
        expect(form.get("format")).toBe(format);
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
      const cost = { comicBook: 5, childrensBook: 4, motionStory: 6 }[format];
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: cost, spent: 0 });
      Object.assign(env, { COMIC_BOOK_CREDITS: "1", CHILDRENS_BOOK_CREDITS: "1", MOTION_STORY_CREDITS: "1" });
      for (let attempt = 0; attempt < 30 && (await test.status(id))?.status !== "ready"; attempt++) {
        await test.expedite(id);
        await Promise.all([processStory(env, id), processStory(env, id)]);
      }
      expect(await test.status(id)).toMatchObject({ status: "ready", stage: stages[format].length });
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 0, spent: cost });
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
    } finally { fetchMock.mockRestore(); await test.mf.dispose(); }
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
      expect(storyPlan.payload.prompt).toContain(theme);
      expect(JSON.stringify(storyPlan)).not.toContain(saved.photo);
      const sheet = "data:image/png;base64,c2hlZXQ=";
      for (const format of formats) {
        const reference = submission(format, "reference", saved, direction(format));
        expect(reference.endpoint).toEndWith("/edit");
        expect(reference.payload).toHaveProperty("image_urls", [saved.photo]);
        for (const stage of stages[format].flat().filter(stage => stage === "cover" || stage === "storyboard" || stage.startsWith("page-"))) {
          const image = submission(format, stage, saved, direction(format), sheet);
          expect(image.endpoint).toEndWith("/edit");
          expect(image.payload).toHaveProperty("image_urls", [sheet]);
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

describe("story list summary", () => {
  it("keeps a trimmed preview of at most 300 characters", async () => {
    const { storyPreview } = await import("./service");
    expect(storyPreview("  short story  ")).toBe("short story");
    expect([...storyPreview("ю".repeat(400))]).toHaveLength(301);
    expect(storyPreview("ю".repeat(400)).endsWith("…")).toBe(true);
  });
});
