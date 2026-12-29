import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { migrate } from "drizzle-orm/d1/migrator";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { testImagesBinding } from "../../../test/images";
import type { StoryFormat } from "../../shared/story";
import { getDb } from "../db/db";
import { generationLifecycle, type GenerationEnv } from "../generation/service";
import { processStory, type StoryBindings } from "../story/jobs";
import { stages, type StoryInput } from "../story/pipeline";
import recorded from "./__fixtures__/requests.json";

/**
 * What the app sends to its AI provider, recorded in requests.json from the real entry points.
 * A difference is a change in paid traffic: edit the file by hand, and only when that change is intended.
 */
type Post = { method?: string; url: string; headers: Record<string, string>; body: { image_urls?: string[] } & Record<string, unknown> };

const apiKey = "contract-key";
const dataUrl = (type: string, bytes: Uint8Array) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
const sheet = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const portraitPhoto = new Uint8Array([0xff, 0xd8, 0xff, 4, 5, 6]);
const storyPhoto = dataUrl("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 7, 8, 9]));
/** Known images are named in the recording; anything else is recorded as a hash of its bytes, like the generated layout guide. */
const markers: Record<string, string> = {
  [dataUrl("image/png", sheet)]: "<reference sheet>",
  [dataUrl("image/jpeg", portraitPhoto)]: "<portrait photo>",
  [storyPhoto]: "<story photo>",
};
const marker = (image: string) => {
  const [, type, data] = /^data:([^;]+);base64,(.+)$/.exec(image) ?? [];
  return markers[image] ?? `<${type} sha256:${createHash("sha256").update(Buffer.from(data ?? image, "base64")).digest("hex")}>`;
};

const registry = (format: StoryFormat, extra: Record<string, string> = {}): StoryInput["registry"] => ({
  templates: {
    "story.director": "DIRECTOR format={{format}} count={{count}} style={{style}} rules={{rules}} theme={{theme}} story={{story}} schema={{schema}}",
    "story.reference": "REFERENCE identity={{identity}} style={{style}} photo={{photo}} cast={{cast}}",
    "story.image": "IMAGE identity={{identity}} style={{style}} task={{task}} reference={{reference}} layout={{layout}} content={{content}} textRules={{textRules}} photo={{photo}} cast={{cast}} speakers={{speakers}}",
    "story.music": "MUSIC direction={{direction}} seconds={{seconds}} style={{style}}",
  },
  style: "fixture style",
  directives: {
    [format]: `fixture ${format} rules`, cover: "COVER", comicPage: "COMIC PAGE", board: "FOUR CELLS",
    referenceImage: "USE THE SHEET", noText: "NO TEXT", photo: "USE THE PHOTO", ...extra,
  },
});

const picture = (moment: string, ...names: string[]) => ({
  moment, setting: "a quiet yard",
  figures: names.map((name, index) => ({ name, wearing: "a blue coat", missing: index ? "the usual hat, bare head" : "", doing: "looking up" })),
});
const base = {
  language: "en", title: "The \"Slow\" Clock & Co", outline: "steps", visualIdentity: "Ink on paper",
  cast: [{ name: "Ann", look: "girl, red hair", role: "finder" }, { name: "Bob", look: "old man, grey beard", role: "" }, { name: "Cat", look: "black cat", role: "friend" }],
};
const line = (speaker: string, text: string, heardFrom = "") => ({ speaker, text, heardFrom });
/** The planner's answers: every kind of balloon and head position, and pictures with none, one and several characters. */
const answers = {
  comicBook: { ...base, cover: picture("Ann finds a clock", "Ann", "Cat"), strips: [
    { ...picture("Two friends meet", "Ann", "Bob"), dialogue: [line("Bob", "Good morning!"), line("Ann", "Hello.")] },
    { ...picture("Ann listens", "Ann"), dialogue: [line("Bob", "Over here!", "a closed door")] },
    { ...picture("An empty yard"), dialogue: [] },
    { ...picture("Three in a row", "Ann", "Bob", "Cat"), dialogue: [line("Cat", "Look up!")] },
    { ...picture("Ann holds a radio", "Ann"), dialogue: [line("Bob", "Can you hear me?", "the radio in Ann's hand"), line("Ann", "Yes.")] },
    { ...picture("Bob waves", "Bob"), dialogue: [line("Ann", "Wait for me!")] },
  ] },
  childrensBook: { ...base, cover: picture("Ann finds a clock", "Ann"), pages: ["one", "two", "three", "four"].map(page => ({ ...picture(`Page ${page}`, "Ann", "Cat"), text: `Words of page ${page}.` })) },
  motionStory: (shots: number) => ({ ...base, music: "Slow piano, then strings", shots: Array.from({ length: shots }, (_, index) => picture(`Shot ${index + 1}`, "Ann")) }),
};
/** A saved plan for the cases that start at a later stage. */
const savedComicPlan = {
  title: "Saved", language: "en", visualIdentity: "Ink on paper", cover: "A saved cover", coverFigures: ["Ann"], cast: [{ name: "Ann", look: "girl, red hair" }],
  scenes: [1, 2].map(page => ({ visual: `Saved page ${page}`, figures: ["Ann"], heads: [[0.33], [0.5], [0.25, 0.75]], lettering: [{ panel: 1, side: "left", speaker: "Ann", text: "Hi!", at: 0.33 }] })),
};

let mf: Miniflare;
let env: StoryBindings & GenerationEnv;
let posts: { task: string; request: Post }[];
let gets: string[];
let planned: object;
/** The task or portrait whose submission is marked in D1 when a POST arrives. */
let submitting: () => Promise<string>;
let spies: { mockRestore(): void }[];

beforeEach(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05",
    d1Databases: ["DB"], r2Buckets: ["STORIES", "PORTRAITS"],
  }));
  env = {
    DB: await mf.getD1Database("DB"), STORIES: await mf.getR2Bucket("STORIES"), PORTRAITS: await mf.getR2Bucket("PORTRAITS"),
    GENERATION_QUEUE: { async send() {} }, IMAGES: testImagesBinding(), FAL_KEY: apiKey, FAL_DAILY_LIMIT: "100",
    STORY_RENDERER_URL: "https://renderer.invalid", STORY_RENDERER_TOKEN: "fixture",
  } as unknown as typeof env;
  await migrate(getDb(env.DB), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
  [posts, gets, planned] = [[], [], {}];
  const original = globalThis.fetch;
  spies = [
    spyOn(console, "info").mockImplementation(() => undefined),
    spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (arg, init) => {
      const request = new Request(arg, { method: init?.method, headers: init?.headers, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
      const url = new URL(request.url);
      if (url.hostname === "queue.fal.run") {
        expect(request.headers.get("authorization")).toBe(`Key ${apiKey}`);
        if (request.method === "GET") {
          gets.push(request.url);
          if (url.pathname.endsWith("/status")) return Response.json({ status: "COMPLETED" });
          if (url.pathname.startsWith("/openrouter/")) return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(planned) } }] });
          return Response.json(url.pathname.startsWith("/fal-ai/ace-step/") ? { audio: { url: "https://v3.fal.media/music" } } : { images: [{ url: "https://v3.fal.media/image" }] });
        }
        const task = await submitting();
        const body = await request.json() as Post["body"];
        posts.push({ task, request: {
          method: request.method, url: request.url,
          headers: { ...Object.fromEntries(request.headers), authorization: "Key <FAL_KEY>" },
          body: { ...body, ...(body.image_urls ? { image_urls: body.image_urls.map(marker) } : {}) },
        } });
        return Response.json({ request_id: `request-${task}` });
      }
      if (url.hostname === "v3.fal.media") return new Response(sheet);
      if (url.hostname === "renderer.invalid") return new Response("rendered");
      if (["localhost", "127.0.0.1"].includes(url.hostname)) return original(arg, init);
      throw new Error(`unexpected request to ${url.hostname}`);
    }),
  ];
});
afterEach(async () => { spies.forEach(spy => spy.mockRestore()); await mf.dispose(); });

async function story(format: StoryFormat, input: StoryInput, stage = 0, files: Record<string, string | Uint8Array> = {}) {
  const id = "00000000-0000-4000-8000-000000000001";
  await env.DB.prepare(`INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,'owner',?,'fixture','pending',?,0,0,0)`)
    .bind(id, format, stage).run();
  for (const [name, value] of Object.entries({ input: JSON.stringify(input), ...files })) await env.STORIES.put(`stories/${id}/${name}`, value);
  const read = () => env.DB.prepare("SELECT status, stage, provider_id FROM story_jobs WHERE id=?").bind(id).first<{ status: string; stage: number; provider_id: string }>();
  submitting = async () => {
    const row = await read();
    expect(row?.status).toBe("submitting");
    return row!.provider_id;
  };
  const run = async () => {
    await env.DB.prepare("UPDATE story_jobs SET due_at=0 WHERE id=?").bind(id).run();
    await processStory(env, id);
  };
  const finish = async () => {
    for (let runs = 0; runs < 20 && (await read())?.status !== "ready"; runs++) await run();
    expect(await read()).toMatchObject({ status: "ready" });
  };
  return { run, finish };
}

/** The submissions by task. Every one of them has been counted against the daily limit. */
const requests = async () => {
  expect(await env.DB.prepare("SELECT SUM(submissions) AS total FROM fal_daily_usage").first<number>("total")).toBe(posts.length);
  const byTask = Object.fromEntries(posts.map(({ task, request }) => [task, request]));
  expect(posts).toHaveLength(Object.keys(byTask).length); // a task that is sent twice is paid for twice
  return byTask;
};
const renderedLocally = ["split", "export"];
const aiTasks = (format: StoryFormat) => stages[format].flat().filter(task => !renderedLocally.includes(task));
const polls = (task: string) => gets.filter(url => url.split("/").includes(`request-${task}`));

const films = { 4: {}, 6: { motionShots: "6", motionBoard: "SIX CELLS" } };
const wholeStories = [
  { name: "comicBook", format: "comicBook", theme: "Time & \"tide\"", directives: { comicLayout: "FOLLOW THE GUIDE" }, answer: answers.comicBook },
  { name: "childrensBook", format: "childrensBook", answer: answers.childrensBook },
  { name: "motionStory with four shots", format: "motionStory", directives: films[4], answer: answers.motionStory(4) },
  { name: "motionStory with six shots", format: "motionStory", directives: films[6], answer: answers.motionStory(6) },
] as const;

for (const { name, format, answer, ...options } of wholeStories) it(`sends the recorded request for every AI task of a ${name} without a photo`, async () => {
  planned = answer;
  const input: StoryInput = { story: "Поезд пришёл <раньше> & уехал.", registry: registry(format, "directives" in options ? options.directives : {}) };
  if ("theme" in options) input.theme = options.theme;
  await (await story(format, input)).finish();
  // The order of submission inside a stage is part of the contract, and each task is paid for once.
  expect(posts.map(({ task }) => task)).toEqual(aiTasks(format));
  expect<unknown>(await requests()).toEqual(recorded.requests[name]);
  if (name !== "motionStory with six shots") return;
  // One task per output type: text, image and audio.
  expect({ text: polls("plan"), image: polls("storyboard"), audio: polls("music") }).toEqual(recorded.polls.stories);
}, 20_000);

it("sends the recorded reference request with a photo", async () => {
  const job = await story("comicBook", { story: "A story.", photo: storyPhoto, registry: registry("comicBook") }, 1, { plan: JSON.stringify(savedComicPlan) });
  await job.run();
  expect<unknown>(await requests()).toEqual(recorded.requests["reference with a photo"]);
}, 20_000);

it("sends the recorded request when a rejected plan is asked for again", async () => {
  const job = await story("comicBook", { story: "A story.", registry: registry("comicBook") }, 0, { "plan-request": "request-plan", "plan-rejected": "invalid_story_plan" });
  await job.run();
  expect<unknown>(await requests()).toEqual(recorded.requests["regenerated plan"]);
}, 20_000);

it("sends the recorded comic pages when the saved prompts do not know the layout guide", async () => {
  const job = await story("comicBook", { story: "A story.", registry: registry("comicBook") }, 2, { plan: JSON.stringify(savedComicPlan), reference: sheet });
  await job.run();
  expect<unknown>(await requests()).toEqual(recorded.requests["comic pages without a layout guide"]);
}, 20_000);

async function portrait() {
  const id = "00000000-0000-4000-8000-000000000002";
  await env.DB.prepare("INSERT INTO portrait_styles (id,slug,name,description,prompt) VALUES (1,'fixture','Fixture','Fixture','')").run();
  await env.DB.prepare(`INSERT INTO portrait_generations (id,user_id,idempotency_key,style_id,model_id,status,input_key,input_type,created_at,updated_at)
    VALUES (?,'owner','owner:key',1,'gpt-image-2.5-flare-low','queued',?,'image/jpeg',?,?)`).bind(id, `input/${id}/reference`, Date.now(), Date.now()).run();
  await env.PORTRAITS.put(`input/${id}/reference`, portraitPhoto, { customMetadata: { prompt: "Fixture portrait: café & 星" } });
  const read = () => env.DB.prepare("SELECT status FROM portrait_generations WHERE id=?").bind(id).first<string>("status");
  submitting = async () => { expect(await read()).toBe("submitting"); return "portrait"; };
  const finish = async () => {
    const lifecycle = generationLifecycle(env);
    for (let runs = 0; runs < 2; runs++) await lifecycle.process(id, undefined, async (_images, image) => image);
    expect(await read()).toBe("completed");
  };
  return { finish };
}

it("sends the recorded request for a portrait", async () => {
  const { finish } = await portrait();
  await finish();
  expect<unknown>(await requests()).toEqual(recorded.requests.portrait);
  expect(polls("portrait")).toEqual(recorded.polls.portrait);
}, 20_000);

it("uses the second key name when the first one is not set", async () => {
  Object.assign(env, { FAL_KEY: undefined, FAL_API_KEY: apiKey }); // the mock checks the key of every request
  const job = await story("comicBook", { story: "A story.", registry: registry("comicBook") }, 0, { "plan-request": "request-plan", "plan-rejected": "invalid_story_plan" });
  await job.run();
  const { finish } = await portrait();
  await finish();
  expect<unknown>(await requests()).toEqual({ ...recorded.requests["regenerated plan"], ...recorded.requests.portrait });
}, 20_000);
