import { clerkMiddleware, getAuth } from "@clerk/hono";
import { Hono } from "hono";

import { generationLifecycle, type GenerationEnv } from "./generation/service";
import type { MessageBatch } from "@cloudflare/workers-types";
import { authenticateWithClerk, checkAuthConfig, requireUser, type AppEnv } from "./middlewares/auth";
import { createCreditRoutes } from "./credits/routes";
import { createGenerationRoutes } from "./generation/routes";
import { portraitQuiz } from "./styles/quiz";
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
app.use("/api/credits/*", checkAuthConfig, authenticateWithClerk, requireUser);
app.route("/api/credits", createCreditRoutes());
app.use("/api/generations/*", checkAuthConfig, authenticateWithClerk, requireUser);
app.route("/api/generations", createGenerationRoutes());
app.route("/api/styles", createStylesRoutes());
app.get("/api/portrait-quiz", (c) => c.json(portraitQuiz));

export { app };
export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<{ id: string }>, env: GenerationEnv) {
    await generationLifecycle(env).handleQueue(batch);
  },
  async scheduled(_event: unknown, env: GenerationEnv) { await generationLifecycle(env).maintain(); },
};
