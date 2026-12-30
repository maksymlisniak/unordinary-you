import { clerkMiddleware, getAuth } from "@clerk/hono";
import type { StoryBindings } from "../story/jobs";
import type { PortraitEnv } from "../portrait/service";
import { createMiddleware } from "hono/factory";

export type AppEnv = {
  Bindings: Partial<PortraitEnv & StoryBindings> & {
    CLERK_SECRET_KEY?: string;
    CLERK_PUBLISHABLE_KEY?: string;
    CLERK_JWT_KEY?: string;
    /** The only site origin whose sessions are accepted; unset in development. */
    CLERK_AUTHORIZED_ORIGIN?: string;
  };
  Variables: { userId: string };
};

export const checkAuthConfig = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.req.header("Authorization")?.startsWith("Bearer "))
    return c.json({ error: "Unauthorized" }, 401);
  if (!c.env.CLERK_SECRET_KEY || !c.env.CLERK_PUBLISHABLE_KEY)
    return c.json({ error: "Authentication is not configured" }, 503);
  await next();
});

export const authenticateWithClerk = createMiddleware<AppEnv>((c, next) =>
  clerkMiddleware({
    secretKey: c.env.CLERK_SECRET_KEY,
    publishableKey: c.env.CLERK_PUBLISHABLE_KEY,
    jwtKey: c.env.CLERK_JWT_KEY,
    authorizedParties: c.env.CLERK_AUTHORIZED_ORIGIN ? [c.env.CLERK_AUTHORIZED_ORIGIN] : undefined,
  })(c, next),
);

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const userId = getAuth(c)?.userId;
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", userId);
  await next();
});
