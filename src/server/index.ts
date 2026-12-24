import { clerkMiddleware, getAuth } from "@clerk/hono";
import { Hono } from "hono";

import { generationLifecycle, type GenerationEnv } from "./generation/service";
import type { MessageBatch } from "@cloudflare/workers-types";
import { authenticateWithClerk, checkAuthConfig, requireUser, type AppEnv } from "./middlewares/auth";
import { createCreditRoutes } from "./credits/routes";
import { createGenerationRoutes } from "./generation/routes";
import { portraitQuiz } from "./styles/quiz";
import { createStylesRoutes } from "./styles";

import { maintainStories, processStory, type StoryBindings } from "./story/jobs";
import { errorFields, logFailure } from "./story/log";
import { storyRoutes } from "./story/routes";
import { createClerkWebhookRoutes } from "./webhooks/clerk";
import { handlePurgeMessage, type DeletionEnv, type PurgeMessage } from "./deletion";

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
app.use("/api/stories/*", checkAuthConfig, authenticateWithClerk, requireUser);
app.route("/api/stories", storyRoutes);
// Signed by Svix, not by a Clerk session: intentionally outside the auth middleware.
app.route("/api/webhooks/clerk", createClerkWebhookRoutes());
app.route("/api/styles", createStylesRoutes());
app.get("/api/portrait-quiz", (c) => c.json(portraitQuiz));

type WorkerEnv = GenerationEnv & Partial<Pick<StoryBindings, "STORIES">> & Omit<StoryBindings, "STORIES"> & { CLERK_WEBHOOK_SIGNING_SECRET?: string };
type QueueMessage = { id: string; kind?: "story" | "purge"; sweep?: PurgeMessage["sweep"] };

export { app };
export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<QueueMessage>, env: WorkerEnv) {
    const portraits = batch.messages.filter(message => !message.body.kind) as unknown as MessageBatch<{ id: string }>["messages"];
    await Promise.all([
      portraits.length ? generationLifecycle(env).handleQueue({ ...batch, messages: portraits }) : undefined,
      ...batch.messages.filter(message => message.body.kind === "purge").map(async message => {
        try { await handlePurgeMessage(env as unknown as DeletionEnv, message.body as PurgeMessage); message.ack(); }
        catch { console.error({ event: "account_purge_failed" }); message.retry({ delaySeconds: 60 }); }
      }),
      ...batch.messages.filter(message => message.body.kind === "story").map(async message => {
        try {
          if (!env.STORIES) throw new Error("Missing story bucket");
          await processStory({ ...env, STORIES: env.STORIES }, message.body.id);
          message.ack();
        } catch (error) {
          logFailure("story_queue_retry", { jobId: message.body.id, ...errorFields(error) });
          message.retry();
        }
      }),
    ]);
  },
  async scheduled(_event: unknown, env: WorkerEnv) {
    await Promise.all([generationLifecycle(env).maintain(), env.STORIES ? maintainStories({ ...env, STORIES: env.STORIES }) : undefined]);
  },
};
