import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../middlewares/auth";
import { portraitLifecycle, type PortraitEnv } from "./service";
import { listPortraits } from "./library";
import { errorFields, logFailure, requestJobId } from "../log";
import { parsePageQuery } from "../pagination";
import { remove, type PortraitDeletionEnv } from "./deletion";

const MAX_BODY_BYTES = 15 * 1024 * 1024 + 64 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notConfigured(c: Context<AppEnv>, stage: "create" | "read" | "delete") {
  logFailure(`generation_${stage}_failed`, { generationId: requestJobId(c.req.param("id")), stage, errorCode: "not_configured" });
  return c.json({ error: "generation_unavailable" }, 503);
}

export function createPortraitRoutes() {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
  routes.post("/", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "file_too_large" }, 413) }), async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS || !c.env.GENERATION_QUEUE || !c.env.IMAGES) return notConfigured(c, "create");
    const key = c.req.header("Idempotency-Key");
    if (!key || !ID_PATTERN.test(key)) return c.json({ error: "invalid_request" }, 400);
    let form: FormData;
    try { form = await c.req.formData(); } catch { return c.json({ error: "invalid_request" }, 400); }
    const image = form.get("image"); const rawStyle = form.get("styleId");
    if (!(image instanceof File) || typeof rawStyle !== "string" || !/^[1-9]\d*$/.test(rawStyle) || !Number.isSafeInteger(Number(rawStyle)) || !["image/png", "image/jpeg", "image/webp"].includes(image.type) || image.size === 0 || image.size > 15 * 1024 * 1024) return c.json({ error: "invalid_image_or_style" }, 400);
    try {
      const id = await portraitLifecycle(c.env as PortraitEnv).create({ userId: c.get("userId"), idempotencyKey: key, styleId: Number(rawStyle), image: await image.arrayBuffer(), contentType: image.type });
      return c.json({ id }, 202);
    } catch (error) {
      if (error instanceof Error && error.message === "insufficient_credits") return c.json({ error: "insufficient_credits" }, 402);
      if (error instanceof Error && error.message === "style_not_found") return c.json({ error: "style_unavailable" }, 400);
      logFailure("generation_create_failed", { stage: "create", ...errorFields(error) });
      const disabled = error instanceof Error && error.message === "paid_generation_disabled";
      return c.json({ error: disabled ? "generation_disabled" : "generation_unavailable" }, 503);
    }
  });
  routes.get("/", async (c) => {
    if (!c.env.DB) return notConfigured(c, "read");
    const page = parsePageQuery(c.req.query("limit"), c.req.query("cursor"));
    if (!page) return c.json({ error: "invalid_page" }, 400);
    const { items, nextCursor } = await listPortraits(c.env.DB, c.get("userId"), page);
    return c.json({ generations: items, nextCursor });
  });
  routes.get("/:id", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return notConfigured(c, "read");
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    const result = await portraitLifecycle(c.env as PortraitEnv).getForUser(id, c.get("userId"));
    if (!result) return c.json({ error: "not_found" }, 404);
    return c.json(result);
  });
  /** Owner-only. 204 once deleted, 404 when it is not the caller's (or already gone), 409 while it is still processing. */
  routes.delete("/:id", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return notConfigured(c, "delete");
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    try {
      const result = await remove(c.env as PortraitDeletionEnv, c.get("userId"), id);
      if (result === "not_found") return c.json({ error: "not_found" }, 404);
      if (result === "in_progress") return c.json({ error: "in_progress" }, 409);
      return c.body(null, 204);
    } catch (error) {
      logFailure("generation_delete_failed", { generationId: id, stage: "delete", ...errorFields(error) });
      return c.json({ error: "generation_unavailable" }, 503);
    }
  });
  routes.get("/:id/preview", async (c) => {
    if (!c.env.DB || !c.env.PORTRAITS) return notConfigured(c, "read");
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "not_found" }, 404);
    const image = await portraitLifecycle(c.env as PortraitEnv).getPreviewForUser(id, c.get("userId"));
    if (!image) return c.json({ error: "not_found" }, 404);
    return new Response(await image.arrayBuffer(), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  });
  return routes;
}
