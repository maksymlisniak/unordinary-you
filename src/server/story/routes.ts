import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { storyPhotoLimit } from "../../shared/story";
import type { AppEnv } from "../middlewares/auth";
import type { StoryBindings } from "./jobs";
import { createStory, getStoryFile, listStories } from "./service";
import { getStoryPage, getStoryPages } from "./pages";

export const storyRoutes = new Hono<AppEnv>();

const isMultipart = (contentType?: string) => contentType?.startsWith("multipart/form-data");
const uploadLimit = bodyLimit({ maxSize: storyPhotoLimit + 16_384 });
const jsonLimit = bodyLimit({ maxSize: 16_384 });

storyRoutes.post("/", (c, next) => (isMultipart(c.req.header("content-type")) ? uploadLimit : jsonLimit)(c, next), async c => {
  const multipart = isMultipart(c.req.header("content-type"));
  const input = multipart
    ? await c.req.formData().then(form => ({
      id: form.get("id"), format: form.get("format"), mood: form.get("mood"),
      theme: form.get("theme"), story: form.get("story"), photo: form.get("photo"),
    })).catch(() => null)
    : await c.req.json().catch(() => null);
  try {
    const result = await createStory(c.env as StoryBindings, c.get("userId"), input);
    return c.json(result.body, result.status);
  } catch {
    return c.json({ error: "Could not save your story. Try again in a moment." }, 503);
  }
});

storyRoutes.get("/", async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json({ jobs: await listStories(c.env as StoryBindings, c.get("userId")) });
});

const privateHeaders = (type: string) => ({ "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });

storyRoutes.get("/:id/file", async c => {
  const file = await getStoryFile(c.env as StoryBindings, c.get("userId"), c.req.param("id"));
  if (!file) return c.notFound();
  return new Response(file.body, { headers: privateHeaders(file.type) });
});

storyRoutes.get("/:id/pages", async c => {
  const manifest = await getStoryPages(c.env as StoryBindings, c.get("userId"), c.req.param("id")).catch(() => undefined);
  if (!manifest) return c.notFound();
  return new Response(JSON.stringify(manifest), { headers: privateHeaders("application/json; charset=utf-8") });
});

storyRoutes.get("/:id/pages/:n{[0-9]+}", async c => {
  const page = await getStoryPage(c.env as StoryBindings, c.get("userId"), c.req.param("id"), Number(c.req.param("n"))).catch(() => undefined);
  if (!page) return c.notFound();
  return new Response(page.body, { headers: privateHeaders(page.type) });
});
