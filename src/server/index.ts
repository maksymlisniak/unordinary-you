import { clerkMiddleware, getAuth } from "@clerk/hono";
import { Hono } from "hono";

import { maintainGenerations, processGeneration, type GenerationEnv } from "./generation/service";
import type { MessageBatch } from "@cloudflare/workers-types";
import type { AppEnv } from "./middlewares/auth";
import { createStylesRoutes } from "./styles";

const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json({ status: "ok" }));
app.use("/api/me", async (c, next) => {
  if (!c.env.CLERK_SECRET_KEY || !c.env.CLERK_PUBLISHABLE_KEY)
    return c.json({ error: "Authentication is not configured" }, 503);
  return clerkMiddleware({
    secretKey: c.env.CLERK_SECRET_KEY,
    publishableKey: c.env.CLERK_PUBLISHABLE_KEY,
    jwtKey: c.env.CLERK_JWT_KEY,
  })(c, next);
});
app.get("/api/me", (c) => {
  const userId = getAuth(c)?.userId;
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  return c.json({ userId });
});
app.route("/api/styles", createStylesRoutes());

export { app };
export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<{ id: string }>, env: GenerationEnv) {
    for (const message of batch.messages) {
      try {
        await processGeneration(env, message.body.id);
        message.ack();
      } catch { message.retry({ delaySeconds: 60 }); }
    }
  },
  async scheduled(_event: unknown, env: GenerationEnv) { await maintainGenerations(env); },
};
