import { expect, it } from "bun:test";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import { getDb } from "../db/db";
import type { AppEnv } from "../middlewares/auth";
import { storyFormats, storyLength, type StoryFormat } from "../../shared/story";
import { registryKey } from "../prompts/registry";
import { storyKey, type StoryBindings } from "./jobs";
import { storyRoutes } from "./routes";

const keys = ["cover", "comicPage", "board", "referenceImage", "noText"];
const registry = JSON.stringify({
  "story.director": "{{story}}", "story.reference": "{{identity}}", "story.image": "{{content}}", "story.music": "{{direction}}",
  styles: Object.fromEntries(Object.values(storyFormats).flatMap(({ moods }) => Object.keys(moods).map(mood => [mood, "style"]))),
  pipeline: Object.fromEntries([...Object.keys(storyFormats), ...keys].map(key => [key, "rule"])),
});

it("counts a multipart story's line breaks the way the form does", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05",
    d1Databases: ["DB"], r2Buckets: ["STORIES"],
  }));
  try {
    const env = {
      DB: await mf.getD1Database("DB"), STORIES: await mf.getR2Bucket("STORIES"), GENERATION_QUEUE: { send: async () => {} },
      FAL_KEY: "fixture", STORY_RENDERER_URL: "https://renderer.invalid", STORY_RENDERER_TOKEN: "fixture",
    } as unknown as StoryBindings;
    await migrate(getDb(env.DB), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
    await env.STORIES.put(registryKey, registry);
    const routes = new Hono<AppEnv>();
    routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User")!); await next(); });
    routes.route("/api/stories", storyRoutes);
    const create = async (format: StoryFormat, story: string) => {
      const id = crypto.randomUUID();
      const body = new FormData();
      for (const [key, value] of Object.entries({ id, format, mood: Object.keys(storyFormats[format].moods)[0], theme: "", story })) body.set(key, value);
      const response = await routes.request("/api/stories", { method: "POST", body, headers: { "X-Test-User": id } }, env);
      return { id, status: response.status };
    };
    for (const format of Object.keys(storyFormats) as StoryFormat[]) {
      const { max } = storyFormats[format];
      const story = "line\n\n".repeat(max).slice(0, max - 1) + "x";
      expect(storyLength(story)).toBe(max);
      const { id, status } = await create(format, story);
      expect(status).toBe(202);
      expect((await (await env.STORIES.get(storyKey(id, "input")))!.json<{ story: string }>()).story).toBe(story);
      expect((await create(format, `${story}x`)).status).toBe(400);
    }
  } finally { await mf.dispose(); }
}, 30_000);
