import { clerkMiddleware, getAuth } from "@clerk/hono";
import { Hono } from "hono";

const app = new Hono<{ Bindings: { CLERK_SECRET_KEY?: string; CLERK_PUBLISHABLE_KEY?: string; CLERK_JWT_KEY?: string } }>();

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

export default app;
