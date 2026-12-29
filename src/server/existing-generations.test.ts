import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import type { ImagesBinding } from "@cloudflare/workers-types";
import { migrate } from "drizzle-orm/d1/migrator";
import { Hono } from "hono";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import type { StoryFormat } from "../shared/story";
import { getDb } from "./db/db";
import { createGenerationRoutes } from "./generation/routes";
import type { GenerationEnv } from "./generation/service";
import worker from "./index";
import type { AppEnv } from "./middlewares/auth";
import type { StoryBindings } from "./story/jobs";
import { storyRoutes } from "./story/routes";

/**
 * Generations saved by older versions must keep working: finished ones open, running ones continue without a second paid request.
 * Every row, object and message below is written by hand in the shape an older version saved, never through the app's own code.
 * A refactoring must pass this file with no change to its data or assertions.
 */
setDefaultTimeout(20_000);

type Env = StoryBindings & GenerationEnv;
type Post = { path: string; id: string; body: { prompt?: string; image_urls?: string[]; duration?: number } };
type Files = Record<string, string | Uint8Array>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const png = (tag: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, tag]);
const media = png(200);
const mediaUrl = "https://v3.fal.media/files/result";

/** A stored zip with frame-0.png, frame-1.png… as the renderer writes it (the reader does not check the CRC). */
function frames(count: number, tag: number) {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (let index = 0; index < count; index++) {
    const name = new TextEncoder().encode(`frame-${index}.png`), data = png(tag + index);
    const local = new DataView(new ArrayBuffer(30)), entry = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
    entry.setUint32(0, 0x02014b50, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true); entry.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, data); central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]));
}

// Plans as they are stored, by the version that stored them. The first two versions asked for a cover and music in every format.
const withoutCast = {
  comicBook: { language: "en", title: "First comic", cover: "A clock tower", music: "Soft piano", visualIdentity: "Bold ink", scenes: [
    { visual: "Strip 1: a station", lettering: [{ panel: 1, side: "left", text: "Where am I?" }, { panel: 1, side: "right", text: "At the station." }] },
    { visual: "Strip 1: a train", lettering: [] }] },
  childrensBook: { language: "en", title: "First book", cover: "A garden", music: "Soft piano", visualIdentity: "Watercolour",
    scenes: ["One.", "Two.", "Three.", "Four."].map(text => ({ visual: `Picture for ${text}`, text })) },
  motionStory: { language: "en", title: "First film", cover: "A lake", music: "Soft piano", visualIdentity: "Clay",
    scenes: [1, 2, 3, 4].map(shot => ({ visual: `Shot ${shot}` })) },
};
const cast = [{ name: "Ann", look: "girl, red hair", role: "finder" }, { name: "Bob", look: "old man" }];
const withSpeakers = {
  comicBook: { ...withoutCast.comicBook, title: "Cast comic", cast, scenes: [
    { visual: "Strip 1: a station", lettering: [{ panel: 1, side: "left", speaker: "Ann", text: "Where am I?" }, { panel: 3, side: "right", speaker: "Bob", text: "Here." }] },
    { visual: "Strip 1: a train", lettering: [{ panel: 2, side: "left", speaker: "Bob", text: "All aboard!" }] }] },
  childrensBook: { ...withoutCast.childrensBook, title: "Cast book", cast },
  motionStory: { ...withoutCast.motionStory, title: "Cast film", cast },
};
const withFigures = {
  comicBook: { title: "Staged comic", language: "en", visualIdentity: "Bold ink", cast, cover: "A clock tower", coverFigures: ["Ann"], scenes: [
    { visual: "Strip 1: a station", figures: ["Ann"], heads: [[0.33], [0.33], [0.25, 0.75]], lettering: [
      { panel: 1, side: "left", speaker: "Ann", text: "Hello?", at: 0.33 }, { panel: 2, side: "right", speaker: "Bob", text: "In here!", at: 0.9, voice: "hidden" },
      { panel: 3, side: "right", speaker: "Bob", text: "Wait!", voice: "outside" }] },
    { visual: "Strip 1: a train", figures: ["Ann", "Bob"], heads: [[0.5], [0.5], [0.5]], lettering: [] }] },
  childrensBook: { title: "Staged book", language: "en", visualIdentity: "Watercolour", cast, cover: "A garden", coverFigures: ["Ann", "Bob"],
    scenes: ["One.", "Two.\n“Really?”", "Three.", "Four."].map(text => ({ visual: `Picture for ${text}`, figures: ["Ann"], text })) },
  motionStory: { title: "Staged film", language: "en", visualIdentity: "Clay", cast, music: "Soft piano",
    scenes: [1, 2, 3, 4].map(shot => ({ visual: `Shot ${shot}`, figures: ["Ann"] })) },
  sixShots: { title: "Longer film", language: "en", visualIdentity: "Clay", cast, music: "Soft piano",
    scenes: [1, 2, 3, 4, 5, 6].map(shot => ({ visual: `Shot ${shot}`, figures: ["Ann"] })) },
};

/** A prompt snapshot from before the layout guide and six-shot films; `extra` adds the newer directives. */
const snapshot = (format: StoryFormat, extra: Record<string, string> = {}) => ({
  templates: {
    "story.director": "DIRECTOR {{format}} {{count}} {{rules}} {{style}} {{theme}} {{story}} {{schema}}",
    "story.reference": "REFERENCE {{identity}} {{style}} {{photo}} {{cast}}",
    "story.image": "IMAGE {{identity}} {{style}} {{task}} {{reference}} {{content}} {{textRules}} {{cast}} {{speakers}}",
    "story.music": "MUSIC {{direction}}",
  },
  style: "old style",
  directives: { [format]: "old rules", cover: "COVER", comicPage: "PAGE", board: "BOARD", referenceImage: "SHEET", noText: "NO TEXT", ...extra },
});
const plainInput = (format: StoryFormat) => JSON.stringify({ story: "An old story.", registry: snapshot(format) });
const fullInput = (format: StoryFormat, extra: Record<string, string> = {}) => JSON.stringify({
  story: "An old story.", registry: snapshot(format, { photo: "PHOTO", ...extra }), theme: "An old theme", photo: "data:image/jpeg;base64,/9j/AQ==",
});

let mf: Miniflare;
let env: Env;
let routes: Hono<AppEnv>;
let posts: Post[];
let gets: string[];
let renders: { path: string; shots: unknown; files: string[] }[];
let sent: { body: unknown; delaySeconds?: number }[];
/** Provider results of the saved requests, by request ID. New submissions and everything else get an image or a sound. */
let results: Record<string, unknown>;
let spies: { mockRestore(): void }[];

beforeEach(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05",
    d1Databases: ["DB"], r2Buckets: ["STORIES", "PORTRAITS"],
  }));
  [posts, gets, renders, sent, results] = [[], [], [], [], {}];
  // Images pass through unchanged, except that a drawn watermark leaves a mark.
  const images = {
    info: async () => ({ format: "image/webp", fileSize: 5, width: 960, height: 1280 }),
    text: () => ({}),
    input(stream: ReadableStream<Uint8Array>) {
      let marked = false;
      const handle = {
        transform: () => handle,
        draw() { marked = true; return handle; },
        async output() {
          const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
          return { response: () => new Response(marked ? new Uint8Array([...bytes, 77]) : bytes) };
        },
      };
      return handle;
    },
  } as unknown as ImagesBinding;
  env = {
    DB: await mf.getD1Database("DB"), STORIES: await mf.getR2Bucket("STORIES"), PORTRAITS: await mf.getR2Bucket("PORTRAITS"), IMAGES: images,
    GENERATION_QUEUE: { async send(body: unknown, options?: { delaySeconds?: number }) { sent.push({ body, delaySeconds: options?.delaySeconds }); } },
    FAL_KEY: "fixture", FAL_DAILY_LIMIT: "100", STORY_RENDERER_URL: "https://renderer.invalid", STORY_RENDERER_TOKEN: "fixture",
  } as unknown as Env;
  await migrate(getDb(env.DB), { migrationsFolder: `${import.meta.dir}/db/migrations` });
  await sql("INSERT INTO portrait_styles (id, slug, name, description, prompt, sort_order, is_active) VALUES (1, 'old-style', 'Old Style', 'Retired', 'Prompt kept in D1', 1, 0)");
  routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
  routes.route("/api/generations", createGenerationRoutes());
  routes.route("/api/stories", storyRoutes);
  const original = globalThis.fetch;
  spies = [
    spyOn(console, "error").mockImplementation(() => undefined), spyOn(console, "info").mockImplementation(() => undefined),
    spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
      const url = new URL(arg instanceof Request ? arg.url : String(arg));
      if (url.hostname === "queue.fal.run" && init?.method === "POST") {
        const id = `new-${posts.length + 1}`;
        posts.push({ path: url.pathname, id, body: JSON.parse(String(init.body)) });
        return Response.json({ request_id: id });
      }
      if (url.hostname === "queue.fal.run") {
        gets.push(url.href);
        if (url.pathname.endsWith("/status")) return Response.json({ status: "COMPLETED" });
        const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
        return Response.json(results[id] ?? (url.pathname.startsWith("/fal-ai/ace-step/")
          ? { audio: { url: "https://storage.googleapis.com/falserverless/music.wav" } } : { images: [{ url: mediaUrl }] }));
      }
      if (url.href === mediaUrl || url.href === "https://storage.googleapis.com/falserverless/music.wav") return new Response(media, { headers: { "Content-Type": "image/webp" } });
      if (url.hostname === "renderer.invalid") {
        const form = init?.body as FormData;
        renders.push({ path: url.pathname, shots: form.get("shots"), files: [...form.keys()].filter(key => form.get(key) instanceof Blob) });
        return new Response(url.pathname === "/split" ? frames(Number(form.get("shots") ?? 4), 50) : "exported file");
      }
      if (["localhost", "127.0.0.1"].includes(url.hostname)) return original(arg, init);
      throw new Error(`unexpected request to ${url.hostname}`);
    }),
  ];
});
afterEach(async () => { spies.forEach(spy => spy.mockRestore()); await mf.dispose(); });

const sql = (text: string) => env.DB.prepare(text).run();
const rows = async (text: string) => (await env.DB.prepare(text).all()).results;
const creditRows = () => rows("SELECT generation_id, user_id, month, status, amount, updated_at FROM credit_reservations ORDER BY generation_id");
const allCredits = async () => [await creditRows(), await rows("SELECT * FROM credit_periods")];
const settled = async () => Object.fromEntries((await creditRows()).map(row => [row.generation_id, row.status]));
const save = async (id: string, files: Files) => { for (const [name, value] of Object.entries(files)) await env.STORIES.put(`stories/${id}/${name}`, value); };
const read = async (id: string, name: string) => (await env.STORIES.get(`stories/${id}/${name}`))?.text();
const keys = async (bucket: Env["STORIES"]) => (await bucket.list()).objects.map(object => object.key).sort();

const get = (path: string, user = "owner", method = "GET") => routes.request(`/api/${path}`, { method, headers: { "X-Test-User": user } }, env);
const status = async (path: string, user?: string) => (await get(path, user)).status;
const bytes = async (path: string) => {
  const response = await get(path);
  return [response.status, response.headers.get("content-type"), new Uint8Array(await response.arrayBuffer())];
};

/** Delivers one queue message to the Worker and says whether it was acknowledged. */
async function deliver(body: unknown) {
  let outcome = "";
  await worker.queue({ messages: [{ body, ack() { outcome = "ack"; }, retry() { outcome = "retry"; } }] } as never, env as never);
  return outcome;
}
const storyRow = (id: string) => env.DB.prepare("SELECT status, stage FROM story_jobs WHERE id=?").bind(id).first<{ status: string; stage: number }>();
/** Redelivers the story's message, making it due each time, until the story ends. */
async function finishStory(id: string) {
  for (let runs = 0; runs < 25; runs++) {
    const row = await storyRow(id);
    if (row && ["ready", "failed", "unknown"].includes(row.status)) return row;
    await sql(`UPDATE story_jobs SET due_at=0 WHERE id='${id}'`);
    expect(await deliver({ id, kind: "story" })).toBe("ack");
  }
  return storyRow(id);
}

const artifacts: Record<StoryFormat, (shots?: number) => Files> = {
  comicBook: () => ({ reference: png(1), cover: png(2), "page-1": png(3), "page-2": png(4), export: "%PDF comic" }),
  childrensBook: () => ({ reference: png(1), cover: png(2), storyboard: png(3), split: frames(4, 20), export: "%PDF book" }),
  motionStory: (shots = 4) => ({ reference: png(1), storyboard: png(3), music: "music", split: frames(shots, 20), export: "mp4 film" }),
};
const receipts = (...tasks: string[]): Files => Object.fromEntries(tasks.map(task => [`${task}-request`, `saved-${task}`]));

describe("finished stories", () => {
  const book = (title: string, pages: object[]) => ({ format: "childrensBook", title, language: "en", pages: [{ kind: "cover" }, ...pages] });
  const comic = (title: string, ...balloons: object[][]) => ({ format: "comicBook", title, language: "en", pages: [{ kind: "cover" }, ...balloons.map(balloons => ({ kind: "comic", balloons }))] });
  const oldRow = { theme: null, storyPreview: null, hasPhoto: null };
  const prose = ["One.", "Two.", "Three.", "Four."].map(text => ({ kind: "book", text }));
  const finished: { name: string; format: StoryFormat; mood: string; plan: object; shots?: number; row?: typeof oldRow | { theme: string | null; storyPreview: string; hasPhoto: boolean }; manifest?: object }[] = [
    { name: "a comic without a cast, in a row without a summary", format: "comicBook", mood: "newsprint-pop", plan: withoutCast.comicBook, row: oldRow,
      manifest: comic("First comic", [{ panel: 1, side: "left", text: "Where am I?" }, { panel: 1, side: "right", text: "At the station." }], []) },
    { name: "a comic with speakers but no figures", format: "comicBook", mood: "ligne-claire", plan: withSpeakers.comicBook,
      manifest: comic("Cast comic", [{ panel: 1, side: "left", text: "Where am I?" }, { panel: 3, side: "right", text: "Here." }], [{ panel: 2, side: "left", text: "All aboard!" }]) },
    { name: "a comic with figures and heads", format: "comicBook", mood: "ligne-claire", plan: withFigures.comicBook,
      manifest: comic("Staged comic", [{ panel: 1, side: "left", text: "Hello?", at: 0.33 }, { panel: 2, side: "right", text: "In here!", at: 0.9, hidden: true }, { panel: 3, side: "right", text: "Wait!", outside: true }], []) },
    { name: "a book without a cast, in a row without a summary", format: "childrensBook", mood: "garden-watercolor", plan: withoutCast.childrensBook, row: oldRow, manifest: book("First book", prose) },
    { name: "a book with a cast but no figures", format: "childrensBook", mood: "felt-theatre", plan: withSpeakers.childrensBook, manifest: book("Cast book", prose) },
    { name: "a book with figures", format: "childrensBook", mood: "felt-theatre", plan: withFigures.childrensBook,
      manifest: book("Staged book", [prose[0], { kind: "book", text: "Two.\n“Really?”" }, prose[2], prose[3]]) },
    { name: "a four-shot film without a cast, in a row without a summary", format: "motionStory", mood: "fluid-vector", plan: withoutCast.motionStory, row: oldRow },
    { name: "a four-shot film with a cast but no figures", format: "motionStory", mood: "clay-miniatures", plan: withSpeakers.motionStory },
    { name: "a four-shot film with figures", format: "motionStory", mood: "clay-miniatures", plan: withFigures.motionStory },
    { name: "a six-shot film", format: "motionStory", mood: "clay-miniatures", plan: withFigures.sixShots, shots: 6 },
  ];

  for (const { name, format, mood, plan, shots, manifest, row = { theme: "An old theme", storyPreview: "An old story.", hasPhoto: true } } of finished) it(`opens ${name}, only for its owner and without a new request or credit change`, async () => {
    const id = uuid(1), total = format === "comicBook" ? 4 : 5;
    await sql(row === oldRow
      ? `INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, provider_id, lease_id, due_at, created_at)
         VALUES ('${id}', 'owner', '${format}', '${mood}', 'ready', ${total}, 0, NULL, NULL, 1765540800000, 1765540000000)`
      : `INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, provider_id, lease_id, due_at, created_at, theme, story_preview, has_photo)
         VALUES ('${id}', 'owner', '${format}', '${mood}', 'ready', ${total}, 0, NULL, NULL, 1765540800000, 1765540000000, 'An old theme', 'An old story.', 1)`);
    await sql("INSERT INTO credit_periods (user_id, month, allowance, created_at) VALUES ('owner', '2026-12', 10, 1765540000000)");
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES ('story:${id}', 'owner', '2026-12', 'committed', 1765540000000, 1765540900000, 5)`);
    const files = artifacts[format](shots);
    await save(id, { input: plainInput(format), plan: JSON.stringify(plan), ...receipts("plan", "reference"), ...files });
    const before = [await allCredits(), await rows("SELECT * FROM story_jobs"), await keys(env.STORIES)];

    // Late work for a finished story: a duplicate delivery and the scheduled recovery.
    expect(await deliver({ id, kind: "story" })).toBe("ack");
    await worker.scheduled(undefined, env as never);

    expect(await (await get("stories")).json()).toEqual({ nextCursor: null, jobs: [{ id, format, mood, status: "ready", stage: total, total, createdAt: 1765540000000, ...row }] });
    const pages = await get(`stories/${id}/pages`);
    expect(pages.status).toBe(manifest ? 200 : 404);
    if (manifest) expect<unknown>(await pages.json()).toEqual(manifest);
    const pictures = { comicBook: [png(2), png(3), png(4)], childrensBook: [png(2), png(20), png(21), png(22), png(23)], motionStory: [] }[format];
    for (const [index, picture] of pictures.entries()) expect(await bytes(`stories/${id}/pages/${index}`)).toEqual([200, "image/png", picture]);
    expect(await status(`stories/${id}/pages/${pictures.length}`)).toBe(404);
    expect(await bytes(`stories/${id}/thumbnail`)).toEqual([200, "image/webp", format === "motionStory" ? png(20) : png(2)]);
    expect(await bytes(`stories/${id}/file`)).toEqual([200, format === "motionStory" ? "video/mp4" : "application/pdf", new TextEncoder().encode(files.export as string)]);

    expect(await (await get("stories", "stranger")).json()).toEqual({ jobs: [], nextCursor: null });
    for (const view of ["pages", "pages/0", "thumbnail", "file"]) expect(await status(`stories/${id}/${view}`, "stranger")).toBe(404);
    expect((await get(`stories/${id}`, "stranger", "DELETE")).status).toBe(404);

    expect([await allCredits(), await rows("SELECT * FROM story_jobs"), await keys(env.STORIES)]).toEqual(before);
    expect({ posts, gets, renders, sent }).toEqual({ posts: [], gets: [], renders: [], sent: [] });
  });
});

describe("finished portraits", () => {
  it("opens completed portraits past their old expiry date and lists an expired one, only for their owner", async () => {
    const [completed, expired, unmarked] = [uuid(1), uuid(2), uuid(3)];
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, output_key, watermarked_key, provider_request_id, lease_until, lease_token, created_at, updated_at, expires_at, error_code) VALUES
      ('${completed}', 'owner', 'owner:a', 1, 'gpt-image-2.5-flare-low', 'completed', 'input/${completed}', 'image/jpeg', 'output/${completed}/token/original', 'output/${completed}/token/watermarked', 'saved-portrait', NULL, NULL, 1765130000300, 1765130100000, 1765216500000, NULL),
      ('${expired}', 'owner', 'owner:b', 1, 'gpt-image-2.5-flare-low', 'expired', 'input/${expired}', 'image/png', NULL, NULL, 'saved-expired', NULL, NULL, 1765130000200, 1765130100000, 1765216500000, NULL),
      ('${unmarked}', 'owner', 'owner:c', 1, 'gpt-image-2.5-flare-low', 'completed', 'input/${unmarked}', 'image/png', 'output/${unmarked}/token', NULL, 'saved-unmarked', NULL, NULL, 1765130000100, 1765130100000, 1765216500000, NULL)`);
    await sql("INSERT INTO credit_periods (user_id, month, allowance, created_at) VALUES ('owner', '2026-12', 10, 1765130000000)");
    for (const id of [completed, expired, unmarked]) await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES ('${id}', 'owner', '2026-12', 'committed', 1765130000000, 1765130100000)`);
    await env.PORTRAITS.put(`output/${completed}/token/original`, png(1));
    await env.PORTRAITS.put(`output/${completed}/token/watermarked`, png(2));
    await env.PORTRAITS.put(`output/${unmarked}/token`, png(3));
    const before = [await allCredits(), await rows("SELECT * FROM portrait_generations"), await keys(env.PORTRAITS)];

    // A duplicate delivery of each, then the scheduled cleanup, long after the objects were saved.
    for (const id of [completed, expired, unmarked]) expect(await deliver({ id })).toBe("ack");
    const real = Date.now;
    const clock = spyOn(Date, "now").mockImplementation(() => real() + 40 * 86_400_000);
    try { await worker.scheduled(undefined, env as never); } finally { clock.mockRestore(); }

    const style = { slug: "old-style", name: "Old Style" };
    expect(await (await get("generations")).json()).toEqual({ nextCursor: null, generations: [
      { id: completed, style, status: "ready", createdAt: 1765130000300, hasResult: true },
      { id: expired, style, status: "expired", createdAt: 1765130000200, hasResult: false },
      { id: unmarked, style, status: "ready", createdAt: 1765130000100, hasResult: false }] });
    expect(await (await get(`generations/${completed}`)).json()).toEqual({ status: "completed", styleId: 1, errorCode: null, expiresAt: null });
    expect(await (await get(`generations/${expired}`)).json()).toEqual({ status: "expired", styleId: 1, errorCode: null, expiresAt: null });
    expect(await bytes(`generations/${completed}/preview`)).toEqual([200, "image/webp", png(2)]);
    for (const id of [expired, unmarked]) expect(await status(`generations/${id}/preview`)).toBe(404);

    expect(await (await get("generations", "stranger")).json()).toEqual({ generations: [], nextCursor: null });
    for (const path of [completed, `${completed}/preview`, expired]) expect(await status(`generations/${path}`, "stranger")).toBe(404);
    expect((await get(`generations/${completed}`, "stranger", "DELETE")).status).toBe(404);

    expect([await allCredits(), await rows("SELECT * FROM portrait_generations"), await keys(env.PORTRAITS)]).toEqual(before);
    expect({ posts, gets, sent }).toEqual({ posts: [], gets: [], sent: [] });
  });
});

describe("generations that ended without a result", () => {
  const nothing = { posts: [], gets: [], renders: [], sent: [] };
  it("lists a failed and an uncertain story and opens nothing of them", async () => {
    const [failed, unknown] = [uuid(1), uuid(2)];
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, provider_id, lease_id, due_at, created_at, theme, story_preview, has_photo) VALUES
      ('${failed}', 'owner', 'comicBook', 'newsprint-pop', 'failed', 2, 5, NULL, NULL, 1765540800000, 1765540000200, NULL, 'An old story.', 0),
      ('${unknown}', 'owner', 'motionStory', 'fluid-vector', 'unknown', 1, 0, NULL, NULL, 1765540800000, 1765540000100, 'An old theme', 'An old story.', 0)`);
    for (const id of [failed, unknown]) {
      await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES ('story:${id}', 'owner', '2026-12', 'released', 1, 1, 5)`);
      await save(id, { input: plainInput("comicBook"), plan: JSON.stringify(withoutCast.comicBook), ...receipts("plan", "reference"), ...artifacts.comicBook() });
      expect(await deliver({ id, kind: "story" })).toBe("ack");
    }
    await worker.scheduled(undefined, env as never);
    const summary = { theme: null, storyPreview: "An old story.", hasPhoto: false };
    expect(await (await get("stories")).json()).toEqual({ nextCursor: null, jobs: [
      { id: failed, format: "comicBook", mood: "newsprint-pop", status: "failed", stage: 2, total: 4, createdAt: 1765540000200, ...summary },
      { id: unknown, format: "motionStory", mood: "fluid-vector", status: "unknown", stage: 1, total: 5, createdAt: 1765540000100, ...summary, theme: "An old theme" }] });
    for (const id of [failed, unknown]) for (const view of ["pages", "pages/0", "thumbnail", "file"]) expect(await status(`stories/${id}/${view}`)).toBe(404);
    expect(await settled()).toEqual({ [`story:${failed}`]: "released", [`story:${unknown}`]: "released" });
    expect({ posts, gets, renders, sent }).toEqual(nothing);
  });

  it("lists a failed and an uncertain portrait and opens nothing of them", async () => {
    const [failed, unknown] = [uuid(1), uuid(2)];
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, created_at, updated_at, error_code) VALUES
      ('${failed}', 'owner', 'owner:a', 1, 'gpt-image-2.5-flare-low', 'failed', 'input/${failed}', 'image/png', 1765130000200, 1765130100000, 'provider_rejected_422'),
      ('${unknown}', 'owner', 'owner:b', 1, 'gpt-image-2.5-flare-low', 'unknown', 'input/${unknown}', 'image/png', 1765130000100, 1765130100000, 'submission_outcome_unknown')`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES ('${failed}', 'owner', '2026-12', 'released', 1, 1), ('${unknown}', 'owner', '2026-12', 'reserved', 1, 1)`);
    for (const id of [failed, unknown]) expect(await deliver({ id })).toBe("ack");
    await worker.scheduled(undefined, env as never);
    const style = { slug: "old-style", name: "Old Style" };
    expect(await (await get("generations")).json()).toEqual({ nextCursor: null, generations: [
      { id: failed, style, status: "failed", createdAt: 1765130000200, hasResult: false }, { id: unknown, style, status: "failed", createdAt: 1765130000100, hasResult: false }] });
    expect(await (await get(`generations/${failed}`)).json()).toEqual({ status: "failed", styleId: 1, errorCode: "provider_rejected_422", expiresAt: null });
    expect(await (await get(`generations/${unknown}`)).json()).toEqual({ status: "unknown", styleId: 1, errorCode: "submission_outcome_unknown", expiresAt: null });
    for (const id of [failed, unknown]) expect(await status(`generations/${id}/preview`)).toBe(404);
    expect(await settled()).toEqual({ [failed]: "released", [unknown]: "reserved" });
    expect({ posts, gets, renders, sent }).toEqual(nothing);
  });
});

describe("running stories", () => {
  const model = { plan: "/openrouter/router", music: "/fal-ai/ace-step" } as Record<string, string>;
  const edit = "/openai/gpt-image-2.5/flare/edit", create = "/openai/gpt-image-2.5/flare/text-to-image", music = "/fal-ai/ace-step/prompt-to-audio";
  const chat = (plan: object) => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(plan), refusal: null } }] });
  /** The previous endpoint answered with the plan's text in `output`. */
  const output = (plan: object) => ({ output: JSON.stringify(plan) });
  const upTo = (format: StoryFormat, plan: object, ...names: string[]): Files => ({
    plan: JSON.stringify(plan), ...receipts("plan"), ...Object.fromEntries(names.map(name => [name, artifacts[format]()[name]])),
  });

  type Running = {
    name: string; format: StoryFormat; stage: number; status?: string; providerId?: string; input: string; files: Files;
    /** Tasks with a saved receipt that are still unfinished, and what the provider answers for a plan. */
    pending: string[]; plan?: unknown;
    /** The only paid requests allowed afterwards, in order. */
    posts: string[]; shots?: string;
  };
  const running: Running[] = [
    { name: "a comic waiting for its plan", format: "comicBook", stage: 0, input: fullInput("comicBook"), files: {}, pending: ["plan"], plan: chat(withSpeakers.comicBook), posts: [edit, edit, edit, edit] },
    { name: "a comic waiting for its reference sheet", format: "comicBook", stage: 1, input: plainInput("comicBook"), files: upTo("comicBook", withoutCast.comicBook), pending: ["reference"], posts: [edit, edit, edit] },
    { name: "a comic waiting for its cover and pages", format: "comicBook", stage: 2, input: fullInput("comicBook", { comicLayout: "GUIDE" }), files: upTo("comicBook", withFigures.comicBook, "reference"), pending: ["cover", "page-1", "page-2"], posts: [] },
    { name: "a comic whose last page was not submitted yet", format: "comicBook", stage: 2, input: plainInput("comicBook"), files: upTo("comicBook", withSpeakers.comicBook, "reference", "cover"), pending: ["page-1"], posts: [edit] },
    { name: "a book whose plan was asked from the previous endpoint", format: "childrensBook", stage: 0, input: plainInput("childrensBook"), files: {}, pending: ["plan"], plan: output(withoutCast.childrensBook), posts: [create, edit, edit] },
    { name: "a book waiting for its reference sheet", format: "childrensBook", stage: 1, input: fullInput("childrensBook"), files: upTo("childrensBook", withSpeakers.childrensBook), pending: ["reference"], posts: [edit, edit] },
    { name: "a book waiting for its cover and storyboard", format: "childrensBook", stage: 2, input: plainInput("childrensBook"), files: upTo("childrensBook", withoutCast.childrensBook, "reference"), pending: ["cover", "storyboard"], posts: [] },
    { name: "a four-shot film waiting for its plan", format: "motionStory", stage: 0, input: plainInput("motionStory"), files: {}, pending: ["plan"], plan: chat(withSpeakers.motionStory), posts: [create, edit, music], shots: "4" },
    { name: "a four-shot film waiting for its reference sheet", format: "motionStory", stage: 1, input: fullInput("motionStory"), files: upTo("motionStory", withoutCast.motionStory), pending: ["reference"], posts: [edit, music], shots: "4" },
    { name: "a four-shot film waiting for its storyboard and music", format: "motionStory", stage: 2, input: plainInput("motionStory"), files: upTo("motionStory", withoutCast.motionStory, "reference"), pending: ["storyboard", "music"], posts: [], shots: "4" },
    { name: "a six-shot film whose music was not submitted yet", format: "motionStory", stage: 2, input: fullInput("motionStory", { motionShots: "6", motionBoard: "SIX" }), files: upTo("motionStory", withFigures.sixShots, "reference"), pending: ["storyboard"], posts: [music], shots: "6" },
    { name: "a story whose plan was asked for a second time", format: "comicBook", stage: 0, input: plainInput("comicBook"),
      files: { ...receipts("plan"), "plan-rejected": "invalid_plan_json" }, pending: ["plan-2"], plan: chat(withSpeakers.comicBook), posts: [create, edit, edit, edit] },
    { name: "a story whose plan was asked for a third time", format: "childrensBook", stage: 0, input: plainInput("childrensBook"),
      files: { ...receipts("plan", "plan-2"), "plan-rejected": "invalid_plan_json", "plan-2-rejected": "unknown_speaker" }, pending: ["plan-3"], plan: chat(withSpeakers.childrensBook), posts: [create, edit, edit] },
    { name: "a story that stopped after its request was accepted", format: "childrensBook", stage: 2, status: "submitting", providerId: "storyboard", input: plainInput("childrensBook"),
      files: upTo("childrensBook", withSpeakers.childrensBook, "reference"), pending: ["cover", "storyboard"], posts: [] },
    { name: "a story that was submitting without naming its task", format: "comicBook", stage: 0, status: "submitting", input: plainInput("comicBook"),
      files: {}, pending: ["plan"], plan: output(withoutCast.comicBook), posts: [create, edit, edit, edit] },
  ];

  for (const job of running) it(`finishes ${job.name} without paying again for a saved receipt`, async () => {
    const id = uuid(1), total = job.format === "comicBook" ? 4 : 5;
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, provider_id, lease_id, due_at, created_at)
      VALUES ('${id}', 'owner', '${job.format}', 'any', '${job.status ?? "processing"}', ${job.stage}, 0, ${job.providerId ? `'${job.providerId}'` : "NULL"}, ${job.providerId ? "'dead-worker'" : "NULL"}, 0, 1765540000000)`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES ('story:${id}', 'owner', '2026-12', 'reserved', 1765540000000, 1765540000000, 5)`);
    const files = { input: job.input, ...job.files, ...receipts(...job.pending) };
    await save(id, files);
    if (job.plan) results[`saved-${job.pending[0]}`] = job.plan;

    expect(await finishStory(id)).toEqual({ status: "ready", stage: total });
    expect(posts.map(post => post.path)).toEqual(job.posts);
    // Each saved request is read at the address it was made under. A finished task's receipt is not read again.
    const saved = gets.filter(url => url.includes("/requests/saved-"));
    expect(saved).toEqual(job.pending.flatMap(task => {
      const url = `https://queue.fal.run${model[task.replace(/-[23]$/, "")] ?? "/openai/gpt-image-2.5"}/requests/saved-${task}`;
      return [`${url}/status`, url];
    }));
    for (const [name, value] of Object.entries(files)) expect(await read(id, name)).toBe(typeof value === "string" ? value : new TextDecoder().decode(value));
    expect(renders.at(-1)).toEqual({ path: "/render", shots: job.shots ?? null,
      files: { comicBook: ["plan", "cover", "page-1", "page-2"], childrensBook: ["plan", "cover", "split"], motionStory: ["split", "music"] }[job.format] });
    expect(posts.filter(post => post.path === music).map(post => post.body.duration)).toEqual(job.posts.includes(music) ? [job.shots === "6" ? 12 : 16] : []);
    expect(await settled()).toEqual({ [`story:${id}`]: "committed" });
    expect(await (await get(`stories/${id}/file`)).text()).toBe("exported file");
  });

  it("reads a saved receipt whatever characters its request ID has", async () => {
    const id = uuid(1);
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, due_at, created_at) VALUES ('${id}', 'owner', 'motionStory', 'any', 'processing', 2, 0, 0, 1765540000000)`);
    await save(id, { input: plainInput("motionStory"), ...upTo("motionStory", withoutCast.motionStory, "reference", "storyboard"), "music-request": "old/id_1:a" });
    expect(await finishStory(id)).toEqual({ status: "ready", stage: 5 });
    expect(gets).toEqual(["https://queue.fal.run/fal-ai/ace-step/requests/old%2Fid_1%3Aa/status", "https://queue.fal.run/fal-ai/ace-step/requests/old%2Fid_1%3Aa"]);
    expect(posts).toEqual([]);
  });

  for (const [provider, column] of [["the plan", "'plan'"], ["no task", "NULL"]]) it(`ends a story that was submitting ${provider} without a receipt, and never sends it again`, async () => {
    const id = uuid(1);
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, provider_id, lease_id, due_at, created_at)
      VALUES ('${id}', 'owner', 'comicBook', 'any', 'submitting', 0, 0, ${column}, 'dead-worker', 0, 1765540000000)`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES ('story:${id}', 'owner', '2026-12', 'reserved', 1765540000000, 1765540000000, 5)`);
    await save(id, { input: plainInput("comicBook") });
    expect(await finishStory(id)).toEqual({ status: "unknown", stage: 0 });
    await sql("UPDATE story_jobs SET due_at=0");
    expect(await deliver({ id, kind: "story" })).toBe("ack");
    expect({ posts, gets }).toEqual({ posts: [], gets: [] });
    expect(await settled()).toEqual({ [`story:${id}`]: "released" });
  });

  it("fails a story whose three plans were rejected, without a fourth request", async () => {
    const id = uuid(1);
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, due_at, created_at) VALUES ('${id}', 'owner', 'comicBook', 'any', 'pending', 0, 0, 0, 1765540000000)`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES ('story:${id}', 'owner', '2026-12', 'reserved', 1765540000000, 1765540000000, 5)`);
    await save(id, { input: plainInput("comicBook"), ...receipts("plan", "plan-2", "plan-3"), "plan-rejected": "invalid_plan_json", "plan-2-rejected": "invalid_plan_json", "plan-3-rejected": "invalid_plan_json" });
    expect(await finishStory(id)).toEqual({ status: "failed", stage: 0 });
    expect({ posts, gets }).toEqual({ posts: [], gets: [] });
    expect(await settled()).toEqual({ [`story:${id}`]: "released" });
  });
});

describe("running portraits", () => {
  const photo = new Uint8Array([0xff, 0xd8, 0xff, 9]);
  const portraits = [
    { name: "a queued portrait whose prompt is in D1", status: "queued", key: (id: string) => `input/${id}`, type: "image/png", prompt: "Prompt kept in D1" },
    { name: "a queued portrait whose prompt is saved with its photo", status: "queued", key: (id: string) => `input/${id}/reference`, type: "image/jpeg", metadata: "Prompt saved with the photo", prompt: "Prompt saved with the photo" },
    { name: "a processing portrait with a bare request ID", status: "processing", key: (id: string) => `input/${id}`, type: "image/jpeg" },
  ];
  for (const { name, status: state, key, type, metadata, prompt } of portraits) it(`finishes ${name}`, async () => {
    const id = uuid(1), recent = Date.now() - 60_000;
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, provider_request_id, created_at, updated_at)
      VALUES ('${id}', 'owner', 'owner:a', 1, 'gpt-image-2.5-flare-low', '${state}', '${key(id)}', '${type}', ${state === "processing" ? "'saved-portrait'" : "NULL"}, ${recent}, ${recent})`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES ('${id}', 'owner', '2026-12', 'reserved', ${recent}, ${recent})`);
    await env.PORTRAITS.put(key(id), photo, metadata ? { customMetadata: { prompt: metadata } } : undefined);

    // One delivery submits a queued portrait, the next collects its result, and a duplicate changes nothing.
    for (let runs = 0; runs < 3; runs++) expect(await deliver({ id })).toBe("ack");
    expect(posts).toEqual(state === "processing" ? [] : [{ path: "/openai/gpt-image-2.5/flare/edit", id: "new-1", body: expect.objectContaining({
      prompt, image_urls: [`data:${type};base64,${Buffer.from(photo).toString("base64")}`] }) }]);
    const url = `https://queue.fal.run/openai/gpt-image-2.5/requests/${state === "processing" ? "saved-portrait" : "new-1"}`;
    expect(gets).toEqual([`${url}/status`, url]);
    expect(await (await get(`generations/${id}`)).json()).toEqual({ status: "completed", styleId: 1, errorCode: null, expiresAt: null });
    expect(await bytes(`generations/${id}/preview`)).toEqual([200, "image/webp", new Uint8Array([...media, 77])]);
    expect(await rows("SELECT model_id FROM portrait_generations")).toEqual([{ model_id: "gpt-image-2.5-flare-low" }]);
    expect(await settled()).toEqual({ [id]: "committed" });
    expect((await keys(env.PORTRAITS)).filter(name => name.startsWith("input/"))).toEqual([]);
  });
});

describe("interrupted portraits", () => {
  it("ends a portrait that stopped while submitting as uncertain, and never sends it again", async () => {
    const id = uuid(1), started = Date.now() - 600_000;
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, lease_until, created_at, updated_at)
      VALUES ('${id}', 'owner', 'owner:a', 1, 'gpt-image-2.5-flare-low', 'submitting', 'input/${id}', 'image/jpeg', ${started + 120_000}, ${started}, ${started})`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES ('${id}', 'owner', '2026-12', 'reserved', 1, 1)`);
    await env.PORTRAITS.put(`input/${id}`, "photo");
    for (let runs = 0; runs < 3; runs++) expect(await deliver({ id })).toBe("ack");
    expect({ posts, gets }).toEqual({ posts: [], gets: [] });
    expect(await (await get(`generations/${id}`)).json()).toEqual({ status: "unknown", styleId: 1, errorCode: "submission_outcome_unknown", expiresAt: null });
    expect(await settled()).toEqual({ [id]: "reserved" }); // it may have been paid for
    expect(await keys(env.PORTRAITS)).toEqual([]);
  });
});

describe("saved credits", () => {
  it("settles weighted and unit reservations of stories and a portrait's own, and touches no others", async () => {
    const [weighted, units, weightedFailed, unitsFailed, waiting] = [1, 2, 3, 4, 5].map(uuid), portrait = uuid(6);
    // The first two have their export, so they become ready; the next two have no input, so they fail; the last is not due.
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, due_at, created_at) VALUES
      ('${weighted}', 'owner', 'comicBook', 'any', 'processing', 3, 0, 0, 1765540000000), ('${units}', 'owner', 'comicBook', 'any', 'processing', 3, 0, 0, 1765540000000),
      ('${weightedFailed}', 'owner', 'comicBook', 'any', 'pending', 0, 0, 0, 1765540000000), ('${unitsFailed}', 'owner', 'comicBook', 'any', 'pending', 0, 0, 0, 1765540000000),
      ('${waiting}', 'owner', 'comicBook', 'any', 'pending', 0, 0, 9999999999999, 1765540000000)`);
    for (const id of [weighted, units]) await save(id, { export: "%PDF" });
    // A portrait older than its processing limit fails.
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, provider_request_id, created_at, updated_at)
      VALUES ('${portrait}', 'owner', 'owner:a', 1, 'gpt-image-2.5-flare-low', 'processing', 'input/${portrait}', 'image/jpeg', 'saved-portrait', 1765540000000, 1765540000000)`);
    // Unit rows were written before the amount column existed and rely on its default.
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES
      ('story:${units}:1', 'owner', '2026-12', 'reserved', 1, 1), ('story:${units}:2', 'owner', '2026-12', 'reserved', 1, 1), ('story:${units}:3', 'owner', '2026-12', 'released', 1, 1),
      ('story:${unitsFailed}:1', 'owner', '2026-12', 'reserved', 1, 1), ('story:${unitsFailed}:2', 'owner', '2026-12', 'reserved', 1, 1),
      ('story:${waiting}:1', 'owner', '2026-12', 'reserved', 1, 1), ('${portrait}', 'owner', '2026-12', 'reserved', 1, 1)`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount) VALUES
      ('story:${weighted}', 'owner', '2026-12', 'reserved', 1, 1, 5), ('story:${weightedFailed}', 'owner', '2026-12', 'reserved', 1, 1, 5), ('story:${waiting}', 'owner', '2026-12', 'reserved', 1, 1, 5)`);

    // Every message arrives twice.
    for (const id of [weighted, units, weightedFailed, unitsFailed, waiting]) for (let copy = 0; copy < 2; copy++) expect(await deliver({ id, kind: "story" })).toBe("ack");
    for (let copy = 0; copy < 2; copy++) expect(await deliver({ id: portrait })).toBe("ack");

    expect((await rows("SELECT id, status FROM story_jobs ORDER BY id")).map(row => row.status)).toEqual(["ready", "ready", "failed", "failed", "pending"]);
    expect((await creditRows()).map(row => [row.generation_id, row.status, row.amount])).toEqual([
      [portrait, "released", 1],
      [`story:${weighted}`, "committed", 5],
      [`story:${units}:1`, "committed", 1], [`story:${units}:2`, "committed", 1], [`story:${units}:3`, "released", 1],
      [`story:${weightedFailed}`, "released", 5],
      [`story:${unitsFailed}:1`, "released", 1], [`story:${unitsFailed}:2`, "released", 1],
      [`story:${waiting}`, "reserved", 5], [`story:${waiting}:1`, "reserved", 1],
    ]);
    expect({ posts, gets }).toEqual({ posts: [], gets: [] });
  });
});

describe("deleting saved generations", () => {
  /** One finished story with unit credits and one portrait whose objects use the first storage keys. */
  async function account(user: string, story: string, portrait: string, state = { story: "ready", portrait: "completed" }) {
    await sql(`INSERT INTO story_jobs (id, user_id, format, mood, status, stage, attempts, due_at, created_at) VALUES ('${story}', '${user}', 'comicBook', 'any', '${state.story}', 4, 0, 9999999999999, 1765540000000)`);
    await sql(`INSERT INTO portrait_generations (id, user_id, idempotency_key, style_id, model_id, status, input_key, input_type, output_key, watermarked_key, provider_request_id, created_at, updated_at, expires_at)
      VALUES ('${portrait}', '${user}', '${user}:a', 1, 'gpt-image-2.5-flare-low', '${state.portrait}', 'input/${portrait}', 'image/png', 'output/${portrait}/token/original', 'output/${portrait}/token/watermarked', 'saved-portrait', 1765130000000, 1765130000000, 1765216500000)`);
    await sql(`INSERT INTO credit_periods (user_id, month, allowance, created_at) VALUES ('${user}', '2026-12', 10, 1765130000000)`);
    await sql(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at) VALUES
      ('${portrait}', '${user}', '2026-12', 'committed', 1, 1), ('story:${story}:1', '${user}', '2026-12', 'committed', 1, 1), ('story:${story}:2', '${user}', '2026-12', 'committed', 1, 1)`);
    await save(story, { input: plainInput("comicBook"), plan: JSON.stringify(withoutCast.comicBook), ...receipts("plan", "plan-2"), "plan-rejected": "invalid_plan_json", ...artifacts.comicBook() });
    for (const key of [`input/${portrait}`, `output/${portrait}/token/original`, `output/${portrait}/token/watermarked`]) await env.PORTRAITS.put(key, png(1));
  }
  const left = async () => ({
    stories: (await rows("SELECT user_id FROM story_jobs")).map(row => row.user_id), portraits: (await rows("SELECT user_id FROM portrait_generations")).map(row => row.user_id),
    credits: [...new Set((await rows("SELECT user_id FROM credit_reservations UNION SELECT user_id FROM credit_periods")).map(row => row.user_id))],
    objects: [...new Set([...await keys(env.STORIES), ...await keys(env.PORTRAITS)].map(key => key.split("/")[1]))].sort(),
  });

  it("deletes one old story and one old portrait with all their objects and keeps their credits spent", async () => {
    await account("owner", uuid(1), uuid(2));
    await account("stranger", uuid(3), uuid(4));
    const before = await creditRows();
    expect((await get(`stories/${uuid(1)}`, "owner", "DELETE")).status).toBe(204);
    expect(await left()).toMatchObject({ stories: ["stranger"], objects: [uuid(2), uuid(3), uuid(4)] });
    expect((await get(`generations/${uuid(2)}`, "owner", "DELETE")).status).toBe(204);
    expect(await left()).toMatchObject({ portraits: ["stranger"], objects: [uuid(3), uuid(4)] });
    expect(await creditRows()).toEqual(before);
    for (const path of [`stories/${uuid(1)}`, `generations/${uuid(2)}`]) expect((await get(path, "owner", "DELETE")).status).toBe(404);
  });

  it("purges an account that has both, and nothing of another account", async () => {
    await account("owner", uuid(1), uuid(2));
    await account("stranger", uuid(3), uuid(4));
    expect(await deliver({ id: "owner", kind: "purge" })).toBe("ack");
    expect(await left()).toEqual({ stories: ["stranger"], portraits: ["stranger"], credits: ["stranger"], objects: [uuid(3), uuid(4)] });
    expect(sent).toEqual([]);
  });

  it("purges running items too and sweeps what a late worker saved, under old and new keys", async () => {
    await account("owner", uuid(1), uuid(2), { story: "processing", portrait: "processing" });
    await account("stranger", uuid(3), uuid(4));
    expect(await deliver({ id: "owner", kind: "purge" })).toBe("ack");
    expect(sent).toEqual([{ body: { id: "owner", kind: "purge", sweep: { portraits: [uuid(2)], stories: [uuid(1)] } }, delaySeconds: 900 }]);
    await save(uuid(1), { "cover-request": "late" });
    for (const key of [`input/${uuid(2)}`, `input/${uuid(2)}/reference`, `output/${uuid(2)}/late/original`]) await env.PORTRAITS.put(key, png(1));
    expect(await deliver({ id: "owner", kind: "purge", sweep: { portraits: [uuid(2)], stories: [uuid(1)] } })).toBe("ack");
    expect(await left()).toEqual({ stories: ["stranger"], portraits: ["stranger"], credits: ["stranger"], objects: [uuid(3), uuid(4)] });
  });
});
