import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { storyPhotoLimit } from "../../shared/story";
import type { AppEnv } from "../middlewares/auth";
import type { StoryBindings } from "./jobs";
import { errorFields, logFailure, requestJobId } from "../log";
import { createStory, getStory, getStoryFile, listStories } from "./service";
import { getStoryPage, getStoryPages, getStoryThumbnail } from "./pages";
import { remove, type StoryDeletionEnv } from "./deletion";
import { parsePageQuery } from "../pagination";

export const storyRoutes = new Hono<AppEnv>();

const isMultipart = (contentType?: string) => contentType?.startsWith("multipart/form-data");
const uploadLimit = bodyLimit({ maxSize: storyPhotoLimit + 16_384 });
const jsonLimit = bodyLimit({ maxSize: 16_384 });

storyRoutes.post("/", (c, next) => (isMultipart(c.req.header("content-type")) ? uploadLimit : jsonLimit)(c, next), async c => {
  const multipart = isMultipart(c.req.header("content-type"));
  // A body that cannot be parsed is a client error: createStory answers null with 400.
  const input = multipart
    ? await c.req.formData().then(form => ({
      id: form.get("id"), format: form.get("format"), mood: form.get("mood"),
      theme: form.get("theme"), story: form.get("story"), photo: form.get("photo"),
    })).catch(() => null)
    : await c.req.json().catch(() => null);
  try {
    const result = await createStory(c.env as StoryBindings, c.get("userId"), input);
    return c.json(result.body, result.status);
  } catch (error) {
    logFailure("story_create_failed", { jobId: requestJobId(input?.id), ...errorFields(error) });
    return c.json({ error: "Could not save your story. Try again in a moment." }, 503);
  }
});

storyRoutes.get("/", async c => {
  c.header("Cache-Control", "private, no-store");
  const page = parsePageQuery(c.req.query("limit"), c.req.query("cursor"));
  if (!page) return c.json({ error: "invalid_page" }, 400);
  return c.json(await listStories(c.env as StoryBindings, c.get("userId"), page));
});

const privateHeaders = (type: string) => ({ "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });

/** Viewer reads answer 404 on any failure, so the log is the only sign that one broke. */
const readFailed = (id: string, view: string) => (error: unknown) => {
  logFailure("story_read_failed", { jobId: requestJobId(id), view, ...errorFields(error) });
  return undefined;
};

/** Owner-only. 404 when the story is missing or someone else's; 503 when that could not be found out. */
storyRoutes.get("/:id", async c => {
  c.header("Cache-Control", "private, no-store");
  try {
    const job = await getStory(c.env as StoryBindings, c.get("userId"), c.req.param("id"));
    return job ? c.json({ job }) : c.json({ error: "not_found" }, 404);
  } catch (error) {
    readFailed(c.req.param("id"), "job")(error);
    return c.json({ error: "Could not load this story. Try again in a moment." }, 503);
  }
});

storyRoutes.get("/:id/file", async c => {
  const file = await getStoryFile(c.env as StoryBindings, c.get("userId"), c.req.param("id"));
  if (!file) return c.notFound();
  return new Response(file.body, { headers: privateHeaders(file.type) });
});

storyRoutes.get("/:id/pages", async c => {
  const manifest = await getStoryPages(c.env as StoryBindings, c.get("userId"), c.req.param("id")).catch(readFailed(c.req.param("id"), "pages"));
  if (!manifest) return c.notFound();
  return new Response(JSON.stringify(manifest), { headers: privateHeaders("application/json; charset=utf-8") });
});

storyRoutes.get("/:id/pages/:n{[0-9]+}", async c => {
  const page = await getStoryPage(c.env as StoryBindings, c.get("userId"), c.req.param("id"), Number(c.req.param("n"))).catch(readFailed(c.req.param("id"), "page"));
  if (!page) return c.notFound();
  return new Response(page.body, { headers: privateHeaders(page.type) });
});

storyRoutes.get("/:id/thumbnail", async c => {
  const image = await getStoryThumbnail(c.env as StoryBindings, c.get("userId"), c.req.param("id")).catch(readFailed(c.req.param("id"), "thumbnail"));
  if (!image) return c.notFound();
  return new Response(image.body, { headers: privateHeaders(image.type) });
});

/** Owner-only. 204 once deleted, 404 when it is not the caller's (or already gone), 409 while the story is still being made. */
storyRoutes.delete("/:id", async c => {
  c.header("Cache-Control", "private, no-store");
  const jobId = requestJobId(c.req.param("id"));
  if (!c.env.DB) {
    logFailure("story_delete_failed", { jobId, errorCode: "not_configured" });
    return c.json({ error: "Story storage is unavailable." }, 503);
  }
  try {
    const result = await remove(c.env as StoryDeletionEnv, c.get("userId"), c.req.param("id"));
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "in_progress") return c.json({ error: "in_progress" }, 409);
    return c.body(null, 204);
  } catch (error) {
    logFailure("story_delete_failed", { jobId, ...errorFields(error) });
    return c.json({ error: "Could not delete this story. Try again in a moment." }, 503);
  }
});
