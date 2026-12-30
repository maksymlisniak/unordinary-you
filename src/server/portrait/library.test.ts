import { describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { seedPortraitStyles } from "../db/seed";
import { portraitGenerations } from "../db/schema";
import type { AppEnv } from "../middlewares/auth";
import { app } from "../index";
import { createPortraitRoutes } from "./routes";

describe("GET /api/generations", () => {
  it("requires sign-in", async () => {
    const response = await app.request("/api/generations", {}, { CLERK_SECRET_KEY: "test", CLERK_PUBLISHABLE_KEY: "test" });
    expect(response.status).toBe(401);
  });

  it("lists only the owner's generations, newest first, without private fields", async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05", d1Databases: ["DB"] }));
    try {
      const db = await mf.getD1Database("DB") as unknown as D1Database;
      await migrate(getDb(db), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
      await seedPortraitStyles(getDb(db));
      const now = Date.now();
      const row = (id: string, userId: string, status: string, createdAt: number, extra: Partial<typeof portraitGenerations.$inferInsert> = {}) => ({
        id, userId, idempotencyKey: `key-${id}`, styleId: 1, modelId: "secret-model", status, inputKey: `input/${id}`, inputType: "image/jpeg",
        providerRequestId: "secret-request", createdAt, updatedAt: createdAt, ...extra,
      });
      await getDb(db).insert(portraitGenerations).values([
        row("a-ready", "owner", "completed", now - 3000, { watermarkedKey: "output/a-ready/w", outputKey: "output/a-ready/o", expiresAt: now + 60_000 }),
        row("b-old", "owner", "expired", now - 5000, { expiresAt: now - 1 }),
        row("c-new", "owner", "queued", now - 1000),
        row("d-failed", "owner", "unknown", now - 4000),
        row("e-other", "stranger", "completed", now, { watermarkedKey: "output/e/w", expiresAt: now + 60_000 }),
      ]);
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const response = await routes.request("/api/generations", {}, { DB: db });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.json() as { generations: Record<string, unknown>[] };
      expect(body.generations.map(item => [item.id, item.status, item.hasResult])).toEqual([
        ["c-new", "processing", false], ["a-ready", "ready", true], ["d-failed", "failed", false], ["b-old", "expired", false],
      ]);
      expect(body.generations[0]).toEqual({ id: "c-new", style: { slug: "doodle-you", name: expect.any(String) }, status: "processing", createdAt: now - 1000, hasResult: false });
      const text = JSON.stringify(body);
      for (const secret of ["secret", "input/", "output/", "prompt", "key-", "stranger", "e-other"]) expect(text).not.toContain(secret);
      const stranger = await (await routes.request("/api/generations", { headers: { "X-Test-User": "stranger" } }, { DB: db })).json() as { generations: { id: string }[] };
      expect(stranger.generations.map(item => item.id)).toEqual(["e-other"]);
    } finally { await mf.dispose(); }
  });

  it("keeps the user ID out of the log and the response when the database fails", async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05", d1Databases: ["DB"] }));
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db = await mf.getD1Database("DB") as unknown as D1Database; // without migrations every query fails
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", "user_private"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const response = await routes.request("/api/generations", {}, { DB: db });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("user_private");
      expect(logged).toHaveBeenCalledTimes(1);
      const entry = Bun.inspect(logged.mock.calls[0]);
      expect(entry).toContain("no such table: portrait_generations");
      expect(entry).not.toContain("user_private");
    } finally { logged.mockRestore(); await mf.dispose(); }
  });
});
