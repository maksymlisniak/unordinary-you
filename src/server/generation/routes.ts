import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../middlewares/auth";
import { generationLifecycle, type GenerationEnv } from "./service";
import { listGenerations } from "./library";
import { parsePageQuery } from "../pagination";
import { deletePortrait, type DeletionEnv } from "../deletion";

const MAX_BODY_BYTES = 15 * 1024 * 1024 + 64 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createGenerationRoutes() {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
  routes.post("/", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "file_too_large" }, 413) }), async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS || !c.env.GENERATION_QUEUE || !c.env.IMAGES) return c.json({ error: "generation_unavailable" }, 503);
    const key = c.req.header("Idempotency-Key");
    if (!key || !ID_PATTERN.test(key)) return c.json({ error: "invalid_request" }, 400);
    let form: FormData;
    try { form = await c.req.formData(); } catch { return c.json({ error: "invalid_request" }, 400); }
    const image = form.get("image"); const rawStyle = form.get("styleId");
    if (!(image instanceof File) || typeof rawStyle !== "string" || !/^[1-9]\d*$/.test(rawStyle) || !Number.isSafeInteger(Number(rawStyle)) || !["image/png", "image/jpeg", "image/webp"].includes(image.type) || image.size === 0 || image.size > 15 * 1024 * 1024) return c.json({ error: "invalid_image_or_style" }, 400);
    try {
      const id = await generationLifecycle(c.env as GenerationEnv).create({ userId: c.get("userId"), idempotencyKey: key, styleId: Number(rawStyle), image: await image.arrayBuffer(), contentType: image.type });
      return c.json({ id }, 202);
    } catch (error) {
      if (error instanceof Error && error.message === "insufficient_credits") return c.json({ error: "insufficient_credits" }, 402);
      if (error instanceof Error && error.message === "paid_generation_disabled") return c.json({ error: "generation_disabled" }, 503);
      if (error instanceof Error && error.message === "style_not_found") return c.json({ error: "style_unavailable" }, 400);
      return c.json({ error: "generation_unavailable" }, 503);
    }
  });
  routes.get("/", async (c) => {
    if (!c.env.DB) return c.json({ error: "generation_unavailable" }, 503);
    const page = parsePageQuery(c.req.query("limit"), c.req.query("cursor"));
    if (!page) return c.json({ error: "invalid_page" }, 400);
    const { items, nextCursor } = await listGenerations(c.env.DB, c.get("userId"), page);
    return c.json({ generations: items, nextCursor });
  });
  routes.get("/:id", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return c.json({ error: "generation_unavailable" }, 503);
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    const result = await generationLifecycle(c.env as GenerationEnv).getForUser(id, c.get("userId"));
    if (!result) return c.json({ error: "not_found" }, 404);
    return c.json(result);
  });
  /** Owner-only. 204 once deleted, 404 when it is not the caller's (or already gone), 409 while it is still processing. */
  routes.delete("/:id", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return c.json({ error: "generation_unavailable" }, 503);
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    try {
      const result = await deletePortrait(c.env as DeletionEnv, c.get("userId"), id);
      if (result === "not_found") return c.json({ error: "not_found" }, 404);
      if (result === "in_progress") return c.json({ error: "in_progress" }, 409);
      return c.body(null, 204);
    } catch { return c.json({ error: "generation_unavailable" }, 503); }
  });
  routes.get("/:id/preview", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return c.json({ error: "generation_unavailable" }, 503);
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    const image = await generationLifecycle(c.env as GenerationEnv).getPreviewForUser(id, c.get("userId"));
    if (!image) return c.json({ error: "not_found" }, 404);
    return new Response(await image.arrayBuffer(), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  });
  return routes;
}
