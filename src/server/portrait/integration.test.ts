import { remove as deletePortrait } from "./deletion";
import { Hono } from "hono";
import { createCreditRoutes } from "../credits/routes";
import { createPortraitRoutes } from "./routes";
import { app } from "../index";
import type { AppEnv } from "../middlewares/auth";
import { credits } from "../credits";
import { testImagesBinding } from "../../../test/images";
import { interceptD1 } from "../../../test/intercept-d1";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { desc, eq } from "drizzle-orm";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database, R2Bucket, MessageBatch } from "@cloudflare/workers-types";
import worker from "../index";
import { seedPortraitStyles } from "../db/seed";
import { getDb } from "../db/db";
import { portraitGenerations } from "../db/schema";
import { portraitLifecycle, type PortraitEnv } from "./service";
import { portraitRetention } from "./retention";
import { portraitRepository } from "./repository";
import { portraitStorage, portraitInputKey } from "./storage";
import { portraitPromptFixture } from "../../../test/portrait-prompts";
import { composePortraitPrompt, registryKey } from "../prompts/registry";
import { createProviders, type Providers } from "../providers";

async function setup(deliverQueue = false) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: `export default { fetch() { return new Response('ok'); }, async queue(batch, env) {
      for (const message of batch.messages) await env.PORTRAITS.put('delivery/' + message.body.id, 'delivered');
    } }`,
    compatibilityDate: "2026-12-05", d1Databases: ["DB"], r2Buckets: ["PORTRAITS", "STORIES"],
    ...(deliverQueue ? {
      queueProducers: { GENERATION_QUEUE: "portraits" },
      queueConsumers: { portraits: { maxBatchSize: 1, maxBatchTimeout: 0 } },
    } : {}),
  }));
  const queue = deliverQueue ? await mf.getQueueProducer("GENERATION_QUEUE") : undefined;
  const db = await mf.getD1Database("DB") as unknown as D1Database;
  const bucket = await mf.getR2Bucket("PORTRAITS") as unknown as R2Bucket;
  const stories = await mf.getR2Bucket("STORIES") as unknown as R2Bucket;
  await stories.put(registryKey, JSON.stringify(portraitPromptFixture));
  await migrate(getDb(db), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
  await seedPortraitStyles(getDb(db));
  const messages: { id: string }[] = [];
  const env = { DB: db, PORTRAITS: bucket, STORIES: stories, IMAGES: testImagesBinding(), GENERATION_QUEUE: { async send(message: { id: string }) { messages.push(message); await queue?.send(message); } }, FAL_KEY: process.env.FAL_KEY ?? process.env.FAL_API_KEY ?? "" } as unknown as PortraitEnv;
  return { mf, db, bucket, stories, env, messages };
}
const testImage = new Uint8Array(await Bun.file(`${import.meta.dir}/../../../test/fixtures/reference.jpg`).arrayBuffer()).buffer;

/** Answers of a fake image channel. */
const accepted = (requestId: string) => ({ outcome: "accepted" as const, ref: `ref of ${requestId}`, requestId });
const completed = (bytes: number[]) => ({ state: "completed" as const, value: { data: new Uint8Array(bytes).buffer, contentType: "image/webp" } });

const testWatermark = async (_images: PortraitEnv["IMAGES"], image: ArrayBuffer) => new Uint8Array([99, ...new Uint8Array(image)]).buffer;

describe("generation integration", () => {
  it("snapshots the shared registry before queue delivery and ignores later registry edits", async () => {
    const { mf, env, bucket, stories } = await setup(true);
    try {
      const lifecycle = portraitLifecycle(env);
      const request = { userId: "owner", idempotencyKey: "snapshot", styleId: 1, image: testImage, contentType: "image/jpeg" };
      const original = composePortraitPrompt(portraitPromptFixture, "doodle-you");
      const id = await lifecycle.create(request);
      for (let tries = 0; tries < 40 && !await bucket.head(`delivery/${id}`); tries++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(await bucket.head(`delivery/${id}`)).not.toBeNull();
      expect((await bucket.head(portraitInputKey(id)))?.customMetadata?.prompt).toBe(original);
      const updated = { ...portraitPromptFixture, "brand.ai": "Updated signature." };
      await stories.put(registryKey, JSON.stringify(updated));
      expect(await lifecycle.create(request)).toBe(id);
      const next = await lifecycle.create({ ...request, idempotencyKey: "another-portrait" });
      const sent: string[] = [];
      const provider: Providers["image"] = {
        async submit(_model, { prompt }) { sent.push(prompt); return accepted("provider-id"); },
        async result() { return { state: "pending" }; },
      };
      await lifecycle.process(id, provider);
      await lifecycle.process(next, provider);
      expect(sent).toEqual([original, composePortraitPrompt(updated, "doodle-you")]);
    } finally { await mf.dispose(); }
  });

  it("rejects a new portrait without a registry before reserving credits", async () => {
    const { mf, db, env, stories, messages } = await setup();
    try {
      await stories.delete(registryKey);
      await expect(portraitLifecycle(env).create({
        userId: "owner", idempotencyKey: "missing-registry", styleId: 1, image: testImage, contentType: "image/jpeg",
      })).rejects.toThrow("prompt_registry_unavailable");
      expect(await getDb(db).select().from(portraitGenerations)).toEqual([]);
      expect(await credits(db).balance("owner")).toMatchObject({ reserved: 0, spent: 0 });
      expect(messages).toEqual([]);
    } finally { await mf.dispose(); }
  });

  it("retries an R2 read failure before claiming a paid submission", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({
        userId: "owner", idempotencyKey: "snapshot-r2-failure", styleId: 1, image: testImage, contentType: "image/jpeg",
      });
      const outcomes: string[] = [];
      let submissions = 0;
      const provider: Providers["image"] = {
        async submit() { submissions++; return accepted("provider-id"); },
        async result() { return { state: "pending" }; },
      };
      const message = { body: { id }, ack() { outcomes.push("ack"); }, retry() { outcomes.push("retry"); } };
      const batch = { messages: [message] } as unknown as MessageBatch<{ id: string }>;
      env.PORTRAITS = new Proxy(bucket, {
        get(target, prop) {
          if (prop === "get") return async () => { throw new Error("temporary R2 failure"); };
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await lifecycle.handleQueue(batch, provider);
      expect(outcomes).toEqual(["retry"]);
      expect(submissions).toBe(0);
      expect(await portraitRepository(db).get(id)).toMatchObject({ status: "queued" });
      expect(await credits(db).balance("owner")).toMatchObject({ reserved: 1, spent: 0 });
      env.PORTRAITS = bucket;
      await lifecycle.handleQueue(batch, provider);
      expect(outcomes).toEqual(["retry", "ack"]);
      expect(submissions).toBe(1);
    } finally { await mf.dispose(); }
  });

  it("only falls back to D1 prompts for jobs created before R2 snapshots", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      await db.prepare("UPDATE portrait_styles SET prompt=? WHERE id=1").bind("Legacy portrait prompt.").run();
      const lifecycle = portraitLifecycle(env);
      const newer = await lifecycle.create({
        userId: "owner", idempotencyKey: "missing-snapshot", styleId: 1, image: testImage, contentType: "image/jpeg",
      });
      const repo = portraitRepository(db);
      const row = (await repo.get(newer))!;
      const legacy = crypto.randomUUID();
      const legacyInput = `input/${legacy}`;
      await repo.insert({ ...row, id: legacy, idempotencyKey: "legacy-job", inputKey: legacyInput });
      await bucket.put(legacyInput, testImage);
      await bucket.put(row.inputKey, testImage);
      const sent: string[] = [];
      const provider: Providers["image"] = {
        async submit(_model, { prompt }) { sent.push(prompt); return accepted("provider-id"); },
        async result() { return { state: "pending" }; },
      };
      await lifecycle.process(newer, provider);
      expect(await repo.get(newer)).toMatchObject({ status: "failed", errorCode: "missing_input" });
      expect(await credits(db).balance("owner")).toMatchObject({ reserved: 0, spent: 0 });
      await lifecycle.process(legacy, provider);
      expect(sent).toEqual(["Legacy portrait prompt."]);
    } finally { await mf.dispose(); }
  });

  it("protects generation routes and returns only the owner's watermarked preview", async () => {
    const { mf, db, env } = await setup();
    try {
      const anonymous = await app.request("/api/generations", { method: "POST" }, { CLERK_SECRET_KEY: "test", CLERK_PUBLISHABLE_KEY: "test" });
      expect(anonymous.status).toBe(401);
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const form = () => { const data = new FormData(); data.set("styleId", "1"); data.set("image", new File([testImage], "photo.jpg", { type: "image/jpeg" })); return data; };
      const headers = { "Idempotency-Key": crypto.randomUUID() };
      const response = await routes.request("/api/generations", { method: "POST", headers, body: form() }, env);
      expect(response.status).toBe(202);
      const { id } = await response.json() as { id: string };
      const duplicate = await routes.request("/api/generations", { method: "POST", headers, body: form() }, env);
      expect((await duplicate.json() as { id: string }).id).toBe(id);
      const lifecycle = portraitLifecycle(env);
      const provider: Providers["image"] = { async submit() { return accepted("test-request"); }, async result() { return completed([1, 2, 3]); } };
      await lifecycle.process(id, provider, testWatermark);
      await lifecycle.process(id, provider, testWatermark);
      const stranger = { "X-Test-User": "stranger" };
      expect((await routes.request(`/api/generations/${id}`, { headers: stranger }, env)).status).toBe(404);
      expect((await routes.request(`/api/generations/${id}/preview`, { headers: stranger }, env)).status).toBe(404);
      const details = await (await routes.request(`/api/generations/${id}`, {}, env)).json() as { styleId: number };
      expect(details.styleId).toBe(1);
      const preview = await routes.request(`/api/generations/${id}/preview`, {}, env);
      expect(preview.status).toBe(200);
      expect(preview.headers.get("cache-control")).toContain("no-store");
      expect([...new Uint8Array(await preview.arrayBuffer())]).toEqual([99, 1, 2, 3]);
      // Finished portraits no longer expire, even if a legacy expiry has passed.
      await getDb(db).update(portraitGenerations).set({ expiresAt: Date.now() - 1 }).where(eq(portraitGenerations.id, id));
      await lifecycle.maintain();
      expect((await routes.request(`/api/generations/${id}/preview`, {}, env)).status).toBe(200);
      expect((await (await routes.request(`/api/generations/${id}`, {}, env)).json() as { status: string }).status).toBe("completed");
    } finally { await mf.dispose(); }
  });
  it("accepts only the three active portrait styles and charges nothing for a retired one", async () => {
    const { mf, db, env } = await setup();
    try {
      await db.prepare("INSERT INTO portrait_styles (slug, name, description, prompt, sort_order, is_active) VALUES ('paper-identity', 'Old', 'Old', 'Old', 9, 0)").run();
      const rows = (await db.prepare("SELECT id, slug FROM portrait_styles WHERE is_active = 1 ORDER BY sort_order").all<{ id: number; slug: string }>()).results;
      expect(rows.map(row => row.slug)).toEqual(["doodle-you", "paper-cut-collage", "crayon"]);
      const retired = await db.prepare("SELECT id FROM portrait_styles WHERE slug = 'paper-identity'").first<{ id: number }>();
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", "style-user"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const post = (styleId: string) => { const body = new FormData(); body.set("styleId", styleId); body.set("image", new File([testImage], "photo.jpg", { type: "image/jpeg" })); return routes.request("/api/generations", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body }, env); };
      expect((await post(String(retired!.id))).status).toBe(400);
      expect((await post("9999")).status).toBe(400);
      expect((await post("crayon")).status).toBe(400);
      expect((await credits(db).balance("style-user", Date.now())).reserved).toBe(0);
      expect((await post(String(rows[2].id))).status).toBe(202);
    } finally { await mf.dispose(); }
  });

  it("exposes only the authenticated user's credit balance", async () => {
    const { mf, env } = await setup();
    try {
      const anonymous = await app.request("/api/credits", {}, { CLERK_SECRET_KEY: "test", CLERK_PUBLISHABLE_KEY: "test" });
      expect(anonymous.status).toBe(401);
      await credits(env.DB).reserve({ userId: "alice", reservationId: "one", amount: 1, timestamp: Date.now() });
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "alice"); await next(); });
      routes.route("/api/credits", createCreditRoutes());
      const alice = await routes.request("/api/credits", {}, env);
      expect(alice.headers.get("cache-control")).toContain("no-store");
      expect(await alice.json()).toMatchObject({ available: 9, reserved: 1, allowance: 10 });
      const bob = await routes.request("/api/credits", { headers: { "X-Test-User": "bob" } }, env);
      expect(await bob.json()).toMatchObject({ available: 10, reserved: 0 });
    } finally { await mf.dispose(); }
  });
  it("applies the configured monthly allowance to both balance and generation", async () => {
    const { mf, env } = await setup();
    try {
      env.MONTHLY_CREDITS = "2";
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", "configured-user"); await next(); });
      routes.route("/api/credits", createCreditRoutes());
      expect(await (await routes.request("/api/credits", {}, env)).json()).toMatchObject({ allowance: 2, available: 2 });
      const lifecycle = portraitLifecycle(env);
      for (let i = 0; i < 2; i++) await lifecycle.create({ userId: "configured-user", idempotencyKey: `configured-${i}`, styleId: 1, image: testImage, contentType: "image/jpeg" });
      await expect(lifecycle.create({ userId: "configured-user", idempotencyKey: "configured-third", styleId: 1, image: testImage, contentType: "image/jpeg" })).rejects.toThrow("insufficient_credits");
      expect(await (await routes.request("/api/credits", {}, env)).json()).toMatchObject({ allowance: 2, available: 0, reserved: 2 });
    } finally { await mf.dispose(); }
  });
  it("starts the month with the configured allowance when a portrait is the first to use it", async () => {
    const { mf, env } = await setup();
    try {
      await portraitLifecycle({ ...env, MONTHLY_CREDITS: "3" }).create({ userId: "user", idempotencyKey: "first", styleId: 1, image: testImage, contentType: "image/jpeg" });
      expect(await credits(env.DB).balance("user")).toMatchObject({ allowance: 3, available: 2, reserved: 1 });
    } finally { await mf.dispose(); }
  });
  it("reserves credits on creation, charges on success, and releases on rejection", async () => {
    const { mf, env } = await setup();
    try {
      env.PORTRAIT_CREDITS = "3";
      const lifecycle = portraitLifecycle(env);
      const good = await lifecycle.create({ userId: "user", idempotencyKey: "credit-success", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const bad = await lifecycle.create({ userId: "user", idempotencyKey: "credit-failure", styleId: 1, image: testImage, contentType: "image/jpeg" });
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 4, reserved: 6, spent: 0 });
      env.PORTRAIT_CREDITS = "1";
      const ok: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { return completed([1]); } };
      const rejected: Providers["image"] = { async submit() { return { outcome: "rejected", status: 400 }; }, async result() { return { state: "pending" }; } };
      await lifecycle.process(good, ok, testWatermark);
      await lifecycle.process(good, ok, testWatermark);
      await lifecycle.process(good, ok, testWatermark);
      await lifecycle.process(bad, rejected, testWatermark);
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 7, reserved: 0, spent: 3 });
    } finally { await mf.dispose(); }
  });
  it("keeps credits reserved for an uncertain provider submission", async () => {
    const { mf, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "credit-unknown", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const provider: Providers["image"] = { async submit() { return { outcome: "uncertain", code: "provider_submit_network_error" }; }, async result() { return { state: "pending" }; } };
      await lifecycle.process(id, provider, testWatermark);
      await lifecycle.maintain();
      expect((await lifecycle.getForUser(id, "user"))?.status).toBe("unknown");
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 9, reserved: 1, spent: 0 });
    } finally { await mf.dispose(); }
  });
  it("recovers settlement after a completed generation's credit write fails", async () => {
    const { mf, env, bucket } = await setup();
    try {
      const realDb = env.DB;
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "credit-recovery", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await realDb.prepare(`CREATE TRIGGER test_fail_finish BEFORE UPDATE ON portrait_generations
        WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'test finish failure'); END`).run();
      const provider: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { return completed([1]); } };
      const lifecycle = portraitLifecycle(env);
      await lifecycle.process(id, provider, testWatermark);
      await expect(lifecycle.process(id, provider, testWatermark)).rejects.toThrow();
      expect((await lifecycle.getForUser(id, "user"))?.status).toBe("processing");
      expect(await lifecycle.getPreviewForUser(id, "user")).toBeNull();
      expect(await deletePortrait(env, "user", id)).toBe("in_progress");
      expect(await credits(realDb).balance("user")).toMatchObject({ available: 9, reserved: 1, spent: 0 });
      await realDb.prepare("DROP TRIGGER test_fail_finish").run();
      await lifecycle.process(id, provider, testWatermark);
      expect(await credits(realDb).balance("user")).toMatchObject({ available: 9, reserved: 0, spent: 1 });
      expect(await bucket.get(portraitInputKey(id))).toBeNull();
    } finally { await mf.dispose(); }
  });
  it("recovers a failed generation's credit release after a transient database failure", async () => {
    const { mf, env } = await setup();
    try {
      const realDb = env.DB;
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "release-recovery", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await realDb.prepare(`CREATE TRIGGER test_fail_finish BEFORE UPDATE ON portrait_generations
        WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'test finish failure'); END`).run();
      let submissions = 0;
      const provider: Providers["image"] = { async submit() { submissions++; return { outcome: "rejected", status: 400 }; }, async result() { return { state: "pending" }; } };
      const lifecycle = portraitLifecycle(env);
      await expect(lifecycle.process(id, provider, testWatermark)).rejects.toThrow();
      expect((await lifecycle.getForUser(id, "user"))?.status).toBe("submitting");
      expect(await deletePortrait(env, "user", id)).toBe("in_progress");
      expect(await credits(realDb).balance("user")).toMatchObject({ available: 9, reserved: 1, spent: 0 });
      await realDb.prepare("DROP TRIGGER test_fail_finish").run();
      await lifecycle.process(id, provider, testWatermark);
      expect(submissions).toBe(1);
      expect(await credits(realDb).balance("user")).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });
  it("releases a quota-denied reservation after the terminal batch retries", async () => {
    const { mf, env } = await setup();
    try {
      env.FAL_DAILY_LIMIT = "1";
      const lifecycle = portraitLifecycle(env);
      const create = (userId: string) => lifecycle.create({ userId, idempotencyKey: "quota-retry", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let submissions = 0;
      const provider: Providers["image"] = {
        async submit() { submissions++; return accepted("request"); },
        async result() { return { state: "pending" }; },
      };
      await lifecycle.process(await create("first"), provider);
      const denied = await create("second");
      await env.DB.prepare(`CREATE TRIGGER test_fail_finish BEFORE UPDATE ON portrait_generations
        WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'test finish failure'); END`).run();
      await expect(lifecycle.process(denied, provider)).rejects.toThrow();
      expect(await lifecycle.getForUser(denied, "second")).toMatchObject({ status: "submitting", errorCode: "fal_daily_limit_reached" });
      await env.DB.prepare("DROP TRIGGER test_fail_finish").run();
      await lifecycle.process(denied, provider);
      expect(submissions).toBe(1);
      expect(await credits(env.DB).balance("second")).toMatchObject({ reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("settles a legacy failed portrait that the owner deletes before scheduled recovery", async () => {
    const { mf, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "legacy-delete", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await env.DB.prepare("UPDATE portrait_generations SET status='failed' WHERE id=?").bind(id).run();
      expect(await credits(env.DB).balance("user")).toMatchObject({ reserved: 1 });
      expect(await deletePortrait(env, "user", id)).toBe("deleted");
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("keeps the credits of a portrait whose outcome is uncertain when its owner deletes it", async () => {
    const { mf, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "unknown-delete", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await env.DB.prepare("UPDATE portrait_generations SET status='unknown' WHERE id=?").bind(id).run();
      expect(await deletePortrait(env, "user", id)).toBe("deleted");
      expect(await portraitRepository(env.DB).get(id)).toBeUndefined();
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 9, reserved: 1, spent: 0 });
    } finally { await mf.dispose(); }
  });

  for (const [name, run] of [
    ["a queue message", (env: PortraitEnv, ids: string[]) => worker.queue({ messages: ids.map(id => ({ body: { id }, ack() {}, retry() { throw new Error("unexpected retry"); } })) } as unknown as MessageBatch<{ id: string }>, env)],
    ["the scheduled run", (env: PortraitEnv) => worker.scheduled(undefined, env)],
  ] as const) it(`settles the credits that an old finished portrait still holds through ${name}`, async () => {
    const { mf, env } = await setup();
    try {
      const expected: Record<string, string> = {};
      for (const [status, credit] of [["completed", "committed"], ["expired", "committed"], ["failed", "released"], ["unknown", "reserved"]]) {
        const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: `old-${status}`, styleId: 1, image: testImage, contentType: "image/jpeg" });
        await env.DB.prepare("UPDATE portrait_generations SET status=? WHERE id=?").bind(status, id).run();
        expected[id] = credit;
      }
      for (let repeat = 0; repeat < 2; repeat++) {
        await run(env, Object.keys(expected));
        const { results } = await env.DB.prepare("SELECT generation_id AS id, status FROM credit_reservations").all<{ id: string; status: string }>();
        expect(Object.fromEntries(results.map(row => [row.id, row.status]))).toEqual(expected);
      }
    } finally { await mf.dispose(); }
  });

  for (const [name, allowance] of [["gives both the same portrait and charges once", "10"], ["refuses both for lack of credits", "0"]])
    it(`${name} when two requests with one key meet at the insert`, async () => {
      const { mf, db, env, messages } = await setup();
      try {
        env.MONTHLY_CREDITS = allowance;
        const input = { userId: "user", idempotencyKey: "same", styleId: 1, image: testImage, contentType: "image/jpeg" };
        const outcome = (request: Promise<string>) => request.catch((error: Error) => error.message);
        let first: string | undefined;
        // Both have found no portrait with the key; the other request finishes before this one inserts.
        const DB = interceptD1(db, sql => sql.startsWith("insert into portrait_generations"), async execute => {
          first = await outcome(portraitLifecycle(env).create(input));
          return execute();
        });
        const second = await outcome(portraitLifecycle({ ...env, DB }).create(input));
        const rows = await getDb(db).select().from(portraitGenerations);
        expect(rows).toHaveLength(1);
        const enough = allowance === "10";
        expect([first, second]).toEqual(Array(2).fill(enough ? rows[0].id : "insufficient_credits"));
        expect(messages).toEqual(enough ? [{ id: rows[0].id }] : []);
        expect(await credits(db).balance("user")).toMatchObject({ reserved: enough ? 1 : 0, spent: 0 });
      } finally { await mf.dispose(); }
    });

  it("fails an unfinished upload after ten minutes, not earlier, and returns its credits", async () => {
    const { mf, db, env } = await setup();
    const time = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => time);
    try {
      for (const [id, age] of [["waiting", 600_000], ["late", 600_001]] as const) {
        await portraitRepository(db).insert({
          id, userId: "user", idempotencyKey: id, styleId: 1, modelId: "unused",
          status: "uploading", inputKey: portraitInputKey(id), inputType: "image/jpeg", createdAt: time - age, updatedAt: time - age,
        });
        await credits(db).reserve({ userId: "user", reservationId: id, amount: 1, timestamp: time });
      }
      await portraitLifecycle(env).maintain();
      const state = async (id: string) => {
        const { status, errorCode } = (await portraitRepository(db).get(id))!;
        return [status, errorCode, await db.prepare("SELECT status FROM credit_reservations WHERE generation_id=?").bind(id).first("status")];
      };
      expect(await state("waiting")).toEqual(["uploading", null, "reserved"]);
      expect(await state("late")).toEqual(["failed", "input_upload_timeout", "released"]);
    } finally { clock.mockRestore(); await mf.dispose(); }
  });

  it("does not queue an upload that finishes after the scheduled run ended it, and keeps no photo or credits", async () => {
    const { mf, db, env, bucket, messages } = await setup();
    try {
      const PORTRAITS = new Proxy(bucket, { get(target, name) {
        const value = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        if (name !== "put") return value.bind(target);
        return async (...args: Parameters<R2Bucket["put"]>) => {
          await db.prepare("UPDATE portrait_generations SET created_at=created_at-600001").run(); // ten minutes pass
          await portraitLifecycle(env).maintain();
          return target.put(...args);
        };
      } });
      await expect(portraitLifecycle({ ...env, PORTRAITS }).create({ userId: "user", idempotencyKey: "slow", styleId: 1, image: testImage, contentType: "image/jpeg" })).rejects.toThrow("upload_expired");
      expect(await getDb(db).select().from(portraitGenerations)).toMatchObject([{ status: "failed", errorCode: "input_upload_timeout" }]);
      expect((await bucket.list()).objects).toEqual([]);
      expect(messages).toEqual([]);
      expect(await credits(db).balance("user")).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  it("does not reserve credits after an interrupted upload is expired and deleted", async () => {
    const { mf, env } = await setup();
    try {
      const id = crypto.randomUUID();
      const started = Date.now() - 11 * 60_000;
      await portraitRepository(env.DB).insert({
        id, userId: "user", idempotencyKey: "late-reservation", styleId: 1, modelId: "unused",
        status: "uploading", inputKey: portraitInputKey(id), inputType: "image/jpeg", createdAt: started, updatedAt: started,
      });
      await portraitLifecycle(env).maintain();
      expect(await deletePortrait(env, "user", id)).toBe("deleted");
      expect(await credits(env.DB).reserve({
        userId: "user", reservationId: id, amount: 1, timestamp: started, guard: portraitRepository(env.DB).uploadingCondition(id, "user"),
      })).toBe("insufficient");
      expect(await credits(env.DB).balance("user")).toMatchObject({ reserved: 0, spent: 0 });
    } finally { await mf.dispose(); }
  });

  for (const [name, change] of [
    ["ended by the scheduled run", "UPDATE portrait_generations SET status='failed'"],
    ["deleted", "DELETE FROM portrait_generations"],
    ["given to another user", "UPDATE portrait_generations SET user_id='other'"],
  ]) it(`holds no credits for a portrait that was ${name} right before it reserves`, async () => {
    const { mf, db, env, messages } = await setup();
    try {
      const DB = interceptD1(db, sql => /^insert (or ignore )?into credit_periods\b/.test(sql), async execute => { await db.prepare(change).run(); return execute(); });
      const input = { userId: "user", idempotencyKey: "late", styleId: 1, image: testImage, contentType: "image/jpeg" };
      await expect(portraitLifecycle({ ...env, DB }).create(input)).rejects.toThrow("insufficient_credits");
      expect((await db.prepare("SELECT * FROM credit_reservations").all()).results).toEqual([]);
      expect(messages).toEqual([]);
    } finally { await mf.dispose(); }
  });

  it("rejects creation when all ten monthly credits are reserved", async () => {
    const { mf, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      for (let i = 0; i < 10; i++) await lifecycle.create({ userId: "user", idempotencyKey: `limit-${i}`, styleId: 1, image: testImage, contentType: "image/jpeg" });
      const input = { userId: "user", idempotencyKey: "over-limit", styleId: 1, image: testImage, contentType: "image/jpeg" };
      await expect(lifecycle.create(input)).rejects.toThrow("insufficient_credits");
      await expect(lifecycle.create(input)).rejects.toThrow("insufficient_credits");
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", "user"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const form = new FormData(); form.set("styleId", "1"); form.set("image", new File([testImage], "photo.jpg", { type: "image/jpeg" }));
      const response = await routes.request("/api/generations", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: form }, env);
      expect(response.status).toBe(402);
      expect(await response.json()).toEqual({ error: "insufficient_credits" });
      expect(await credits(env.DB).balance("user")).toMatchObject({ available: 0, reserved: 10, spent: 0 });
    } finally { await mf.dispose(); }
  });
  it("keeps private values out of the response and the log when the database fails while reserving, and holds no credits", async () => {
    const { mf, env } = await setup();
    const logs: unknown[][] = [];
    const spies = [spyOn(console, "error").mockImplementation((...args) => { logs.push(args); }), spyOn(console, "info").mockImplementation((...args) => { logs.push(args); })];
    try {
      const routes = new Hono<AppEnv>();
      routes.use("*", async (c, next) => { c.set("userId", "user_private"); await next(); });
      routes.route("/api/generations", createPortraitRoutes());
      const statements: [string, (sql: string) => boolean, boolean][] = [
        ["month", sql => /^insert (or ignore )?into credit_periods\b/.test(sql), false],
        ["reservation, not saved", sql => sql.startsWith("insert into credit_reservations"), false],
        ["reservation, answer lost", sql => sql.startsWith("insert into credit_reservations"), true],
      ];
      for (const [name, matches, saved] of statements) {
        let failed = false;
        const DB = interceptD1(env.DB, matches, async execute => { failed = true; if (saved) await execute(); throw new Error("D1_ERROR: planted"); });
        const form = new FormData(); form.set("styleId", "1"); form.set("image", new File([testImage], "photo.jpg", { type: "image/jpeg" }));
        const response = await routes.request("/api/generations", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: form }, { ...env, DB });
        expect([name, failed, response.status, await response.text()]).toEqual([name, true, 503, JSON.stringify({ error: "generation_unavailable" })]);
        const [row] = await getDb(env.DB).select().from(portraitGenerations).orderBy(desc(portraitGenerations.createdAt)).limit(1);
        expect(logs.splice(0)).toEqual([
          [{ event: "generation_failed", generationId: row.id, stage: "upload", errorCode: "input_upload_failed" }],
          [{ event: "generation_create_failed", stage: "create", errorType: "Error", errorCode: "unexpected_error" }],
        ]);
        expect(await credits(env.DB).balance("user_private")).toMatchObject({ available: 10, reserved: 0, spent: 0 });
      }
    } finally { for (const spy of spies) spy.mockRestore(); await mf.dispose(); }
  });
  it("rejects creation when the monthly credits are spent", async () => {
    const { mf, db, env } = await setup();
    try {
      env.PORTRAIT_CREDITS = "10";
      const lifecycle = portraitLifecycle(env);
      const input = { userId: "user", idempotencyKey: "spends-all", styleId: 1, image: testImage, contentType: "image/jpeg" };
      await lifecycle.create(input);
      await db.prepare("UPDATE credit_reservations SET status='committed'").run(); // as when the portrait completes
      env.PORTRAIT_CREDITS = "1";
      await expect(lifecycle.create({ ...input, idempotencyKey: "one-more" })).rejects.toThrow("insufficient_credits");
      expect(await credits(db).balance("user")).toMatchObject({ available: 0, reserved: 0, spent: 10 });
    } finally { await mf.dispose(); }
  });
  it("persists a job, processes a result, deletes its input and keeps its outputs", async () => {
    const { mf, db, bucket, env, messages } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "integration-user", idempotencyKey: "one", styleId: 1, image: testImage, contentType: "image/jpeg" });
      expect(messages).toEqual([{ id }]);
      const provider: Providers["image"] = { async submit() { return accepted("test-request"); }, async result() { return completed([82,73,70,70]); } };
      expect(await portraitLifecycle(env).process(id, provider, testWatermark)).toBe(true);
      expect(await portraitLifecycle(env).process(id, provider, testWatermark)).toBe(false);
      let row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("completed");
      expect(await bucket.get(portraitInputKey(id))).toBeNull();
      expect(await bucket.get(row!.outputKey!)).not.toBeNull();
      expect(await bucket.get(row!.watermarkedKey!)).not.toBeNull();
      const outputKey = row!.outputKey!;
      const watermarkedKey = row!.watermarkedKey!;
      expect(row?.expiresAt).toBeNull();
      await portraitLifecycle(env).maintain();
      row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("completed");
      expect(await bucket.get(outputKey)).not.toBeNull();
      expect(await bucket.get(watermarkedKey)).not.toBeNull();
    } finally { await mf.dispose(); }
  });
  it("submits only once when two queue deliveries start together", async () => {
    const { mf, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "concurrent-submit", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let count = 0;
      let release!: () => void; let started!: () => void;
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const hold = new Promise<void>((resolve) => { release = resolve; });
      const provider: Providers["image"] = { async submit() { count++; started(); await hold; return accepted("req-1"); }, async result() { return { state: "pending" }; } };
      const first = lifecycle.process(id, provider, testWatermark);
      await entered;
      await lifecycle.process(id, provider, testWatermark);
      release(); await first;
      await lifecycle.process(id, provider, testWatermark);
      expect(count).toBe(1);
    } finally { await mf.dispose(); }
  });
  it("only one concurrent delivery polls a processing job", async () => {
    const { mf, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "race", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let polls = 0;
      let release!: () => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const hold = new Promise<void>((resolve) => { release = resolve; });
      const provider: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { polls++; started(); await hold; return { state: "pending" }; } };
      await portraitLifecycle(env).process(id, provider, testWatermark);
      const first = portraitLifecycle(env).process(id, provider, testWatermark);
      await entered;
      expect(await portraitLifecycle(env).process(id, provider, testWatermark)).toBe(false);
      release(); await first;
      expect(polls).toBe(1);
    } finally { await mf.dispose(); }
  });
  it("records explicit provider rejection separately from an unknown submission", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "rejected", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const provider: Providers["image"] = { async submit() { return { outcome: "rejected", status: 401 }; }, async result() { return { state: "pending" }; } };
      await portraitLifecycle(env).process(id, provider, testWatermark);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("failed");
      expect(row?.errorCode).toBe("provider_rejected_401");
      expect(await bucket.get(portraitInputKey(id))).toBeNull();
    } finally { await mf.dispose(); }
  });

  it("continues cleanup when another job cannot be enqueued", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "queued", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const completed = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "finished", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const key = `output/${completed}/test`;
      await bucket.put(key, new Uint8Array([1]));
      await getDb(db).update(portraitGenerations).set({ status: "completed", outputKey: key, expiresAt: Date.now() - 1 }).where(eq(portraitGenerations.id, completed));
      env.GENERATION_QUEUE = { async send() { throw new Error("queue unavailable"); } } as unknown as PortraitEnv["GENERATION_QUEUE"];
      await portraitLifecycle(env).maintain();
      expect(await bucket.get(key)).not.toBeNull();
      expect(await bucket.get(portraitInputKey(completed))).toBeNull();
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, completed)).get();
      expect(row?.status).toBe("completed");
    } finally { await mf.dispose(); }
  });

  it("retries queue publication through maintenance after an enqueue failure", async () => {
    const { mf, db, env, messages } = await setup();
    const original = env.GENERATION_QUEUE;
    try {
      env.GENERATION_QUEUE = { async send() { throw new Error("unavailable"); } } as unknown as PortraitEnv["GENERATION_QUEUE"];
      await expect(portraitLifecycle(env).create({ userId: "user", idempotencyKey: "queue-failure", styleId: 1, image: testImage, contentType: "image/webp" })).rejects.toThrow();
      const rows = await getDb(db).select().from(portraitGenerations);
      expect(rows[0].status).toBe("queued");
      env.GENERATION_QUEUE = original;
      await portraitLifecycle(env).maintain();
      expect(messages).toContainEqual({ id: rows[0].id });
    } finally { await mf.dispose(); }
  });
  it("queues a portrait that stopped while submitting through maintenance, but not one whose submission may still be running", async () => {
    const { mf, db, env, messages } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const submitting = async (idempotencyKey: string, leaseUntil: number) => {
        const id = await lifecycle.create({ userId: "user", idempotencyKey, styleId: 1, image: testImage, contentType: "image/jpeg" });
        await getDb(db).update(portraitGenerations).set({ status: "submitting", leaseUntil }).where(eq(portraitGenerations.id, id));
        return id;
      };
      const stopped = await submitting("stopped", Date.now() - 1);
      await submitting("running", Date.now() + 120_000);
      messages.length = 0;
      await lifecycle.maintain();
      expect(messages).toEqual([{ id: stopped }]);
    } finally { await mf.dispose(); }
  });
  it("retries input deletion after R2 fails during cleanup", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "delete-failure", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await getDb(db).update(portraitGenerations).set({ status: "failed" }).where(eq(portraitGenerations.id, id));
      const proxied = new Proxy(bucket, { get(target, prop) { if (prop === "delete") return async () => { throw new Error("temporary R2 failure"); }; const value = Reflect.get(target, prop, target); return typeof value === "function" ? value.bind(target) : value; } });
      env.PORTRAITS = proxied;
      await portraitLifecycle(env).maintain();
      expect(await bucket.get(portraitInputKey(id))).not.toBeNull();
      env.PORTRAITS = bucket;
      await portraitLifecycle(env).maintain();
      expect(await bucket.get(portraitInputKey(id))).toBeNull();
    } finally { await mf.dispose(); }
  });
  it("discards a late result after its processing lease has been replaced", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "stale", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let release!: () => void; let started!: () => void;
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const hold = new Promise<void>((resolve) => { release = resolve; });
      const provider: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { started(); await hold; return completed([1]); } };
      await portraitLifecycle(env).process(id, provider, testWatermark);
      const processing = portraitLifecycle(env).process(id, provider, testWatermark);
      await entered;
      await getDb(db).update(portraitGenerations).set({ leaseToken: "replacement", leaseUntil: Date.now() + 120000 }).where(eq(portraitGenerations.id, id));
      release(); await processing;
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("processing");
      expect(row?.leaseToken).toBe("replacement");
      expect((await bucket.list({ prefix: `output/${id}/` })).objects).toHaveLength(0);
      expect(await bucket.get(portraitInputKey(id))).not.toBeNull();
    } finally { await mf.dispose(); }
  });
  it("cleans old orphan objects but preserves referenced and recent objects", async () => {
    const { mf, bucket, env } = await setup();
    const originalNow = Date.now;
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "orphans", styleId: 1, image: testImage, contentType: "image/jpeg" });
      await bucket.put("output/missing/old", new Uint8Array([1]));
      Date.now = () => originalNow() + 2 * 86400000;
      await bucket.put("output/missing/recent", new Uint8Array([1]));
      // Miniflare timestamps use its own clock; substitute the listed timestamp only for the recent object.
      const proxy = new Proxy(bucket, { get(target, prop) { if (prop === "list") return async (...args: Parameters<R2Bucket["list"]>) => { const page = await target.list(...args); return { ...page, objects: page.objects.map((object) => object.key.endsWith("/recent") ? { ...object, uploaded: new Date(Date.now()) } : object) }; }; const value = Reflect.get(target, prop, target); return typeof value === "function" ? value.bind(target) : value; } });
      env.PORTRAITS = proxy;
      await portraitLifecycle(env).maintain();
      expect(await bucket.get("output/missing/old")).toBeNull();
      expect(await bucket.get("output/missing/recent")).not.toBeNull();
      expect(await bucket.get(portraitInputKey(id))).not.toBeNull();
    } finally { Date.now = originalNow; await mf.dispose(); }
  });
  it("acknowledges handled queue messages and retries transient failures", async () => {
    const { mf, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "queue-handler", styleId: 1, image: testImage, contentType: "image/jpeg" });
      env.FAL_KEY = undefined; env.FAL_API_KEY = undefined;
      const calls: string[] = [];
      const messages = [
        { body: { id: "missing" }, ack() { calls.push("ack"); }, retry() { calls.push("unexpected retry"); } },
        { body: { id }, ack() { calls.push("unexpected ack"); }, retry(options: { delaySeconds: number }) { calls.push(`retry:${options.delaySeconds}`); } },
      ];
      await worker.queue({ messages } as unknown as MessageBatch<{ id: string }>, env);
      expect(calls).toEqual(["ack", "retry:60"]);
    } finally { await mf.dispose(); }
  });

  it("keeps a portrait queued while no provider key is set, and submits it once when the key is back", async () => {
    const { mf, env } = await setup();
    let submissions = 0;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return Response.json({ status: "IN_PROGRESS" });
      return Response.json({ request_id: `request-${++submissions}` });
    });
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "missing-key", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const deliver = async () => {
        const outcomes: string[] = [];
        const message = { body: { id }, ack() { outcomes.push("ack"); }, retry() { outcomes.push("retry"); } };
        await worker.queue({ messages: [message] } as unknown as MessageBatch<{ id: string }>, env);
        return { outcomes, status: (await lifecycle.getForUser(id, "user"))?.status, submissions };
      };
      env.FAL_KEY = undefined; env.FAL_API_KEY = undefined;
      for (let delivery = 0; delivery < 2; delivery++) expect(await deliver()).toEqual({ outcomes: ["retry"], status: "queued", submissions: 0 });
      env.FAL_KEY = "test";
      for (let delivery = 0; delivery < 2; delivery++) expect(await deliver()).toEqual({ outcomes: ["ack"], status: "processing", submissions: 1 });
    } finally { fetchMock.mockRestore(); await mf.dispose(); }
  });

  it("checks pending results through delayed queue messages without resubmitting to fal", async () => {
    const { mf, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "quick-poll", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let submits = 0; let polls = 0; let failedSend = false;
      const deliveries: number[] = []; const outcomes: string[] = [];
      env.GENERATION_QUEUE = { async send(_body: { id: string }, options: { delaySeconds: number }) {
        if (!failedSend) { failedSend = true; throw new Error("queue unavailable"); }
        deliveries.push(options.delaySeconds);
      } } as unknown as PortraitEnv["GENERATION_QUEUE"];
      const provider: Providers["image"] = {
        async submit() { submits++; return accepted("request"); },
        async result() { polls++; return polls === 1 ? { state: "pending" } : completed([1]); },
      };
      const message = { body: { id }, ack() { outcomes.push("ack"); }, retry(options: { delaySeconds: number }) { outcomes.push(`retry:${options.delaySeconds}`); } };
      const batch = { messages: [message] } as unknown as MessageBatch<{ id: string }>;
      await lifecycle.handleQueue(batch, provider, testWatermark);
      expect(outcomes).toEqual(["retry:60"]);
      await lifecycle.handleQueue(batch, provider, testWatermark);
      await lifecycle.handleQueue(batch, provider, testWatermark);
      expect(submits).toBe(1);
      expect(polls).toBe(2);
      expect(deliveries).toEqual([10]);
      expect(outcomes).toEqual(["retry:60", "ack", "ack"]);
      expect((await lifecycle.getForUser(id, "user"))?.status).toBe("completed");
    } finally { await mf.dispose(); }
  });

  it("keeps the saved model when the configured default changes", async () => {
    const { mf, db, env } = await setup(); const originalFetch = globalThis.fetch;
    try {
      env.FAL_KEY = "test";
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "model", styleId: 1, image: testImage, contentType: "image/jpeg" });
      env.PORTRAIT_MODEL_ID = "no-longer-valid";
      let endpoint = "";
      globalThis.fetch = (async (input: string | URL | Request) => { endpoint = String(input); return Response.json({ request_id: "req-123" }); }) as unknown as typeof fetch;
      await portraitLifecycle(env).process(id);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("processing");
      expect(row?.modelId).toBe("gpt-image-2.5-flare-low");
      expect(endpoint).toContain("openai/gpt-image-2.5/flare/edit");
    } finally { globalThis.fetch = originalFetch; await mf.dispose(); }
  });
  it("retries a failed result download without resubmitting to the provider", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "download", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let submits = 0; let polls = 0;
      const provider: Providers["image"] = { async submit() { submits++; return accepted("req-1"); }, async result() { if (++polls === 1) throw new Error("download failed"); return completed([1]); } };
      await portraitLifecycle(env).process(id, provider, testWatermark);
      await expect(portraitLifecycle(env).process(id, provider, testWatermark)).rejects.toThrow("download failed");
      await portraitLifecycle(env).process(id, provider, testWatermark);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("completed");
      expect(await bucket.get(row!.outputKey!)).not.toBeNull();
      expect(await bucket.get(row!.watermarkedKey!)).not.toBeNull();
      expect(submits).toBe(1);
    } finally { await mf.dispose(); }
  });

  it("never expires a completed portrait and leaves legacy expired rows as they are", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "retention-boundary", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const legacy = await lifecycle.create({ userId: "user", idempotencyKey: "retention-legacy", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const outputKey = `output/${id}/test`;
      await bucket.put(outputKey, new Uint8Array([1]));
      const retention = portraitRetention(portraitRepository(db), portraitStorage(bucket));
      await getDb(db).update(portraitGenerations).set({ status: "completed", outputKey, expiresAt: 1 }).where(eq(portraitGenerations.id, id));
      await getDb(db).update(portraitGenerations).set({ status: "expired" }).where(eq(portraitGenerations.id, legacy));
      await retention.clean((await portraitRepository(db).get(id))!);
      expect(await bucket.get(outputKey)).not.toBeNull();
      expect(await bucket.get(portraitInputKey(id))).toBeNull();
      expect((await portraitRepository(db).get(id))?.status).toBe("completed");
      await lifecycle.maintain();
      expect((await portraitRepository(db).get(legacy))?.status).toBe("expired");
    } finally { await mf.dispose(); }
  });

  it("enforces one shared daily quota across users and never charges again on redelivery", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      env.FAL_DAILY_LIMIT = "1";
      const lifecycle = portraitLifecycle(env);
      const first = await lifecycle.create({ userId: "user-a", idempotencyKey: "one", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const second = await lifecycle.create({ userId: "user-b", idempotencyKey: "two", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let calls = 0;
      const provider: Providers["image"] = { async submit() { calls++; return accepted("req-1"); }, async result() { return { state: "pending" }; } };
      await lifecycle.process(first, provider);
      await lifecycle.process(first, provider);
      await lifecycle.process(second, provider);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, second)).get();
      expect(calls).toBe(1);
      expect(row?.status).toBe("failed");
      expect(row?.errorCode).toBe("fal_daily_limit_reached");
      expect(await bucket.get(portraitInputKey(second))).toBeNull();
    } finally { await mf.dispose(); }
  });
  it("keeps a queued portrait when the limit is malformed, and submits it once when the limit is fixed", async () => {
    const { mf, db, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "malformed-limit", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let submissions = 0;
      const provider: Providers["image"] = { async submit() { submissions++; return accepted("req-1"); }, async result() { return { state: "pending" }; } };
      const used = () => db.prepare("SELECT submissions FROM fal_daily_usage").first<number>("submissions");
      env.FAL_DAILY_LIMIT = "many";
      await expect(lifecycle.process(id, provider)).rejects.toThrow("invalid_fal_daily_limit");
      expect([(await lifecycle.getForUser(id, "user"))?.status, await used(), submissions]).toEqual(["queued", null, 0]);
      env.FAL_DAILY_LIMIT = "5";
      for (let delivery = 0; delivery < 2; delivery++) await lifecycle.process(id, provider);
      expect([(await lifecycle.getForUser(id, "user"))?.status, await used(), submissions]).toEqual(["processing", 1, 1]);
    } finally { await mf.dispose(); }
  });
  it("claims a portrait before it reserves the daily limit", async () => {
    const { mf, db, env } = await setup();
    try {
      const id = await portraitLifecycle(env).create({ userId: "user", idempotencyKey: "claim-first", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const provider: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { return { state: "pending" }; } };
      const whenReserving: unknown[] = [];
      const intercepted = interceptD1(db, sql => sql.includes("fal_daily_usage"), async run => {
        whenReserving.push((await portraitRepository(db).get(id))?.status);
        return run();
      });
      await portraitLifecycle({ ...env, DB: intercepted }).process(id, provider);
      expect(whenReserving).toEqual(["submitting"]);
    } finally { await mf.dispose(); }
  });
  it("blocks new and already queued paid jobs when the limit is zero", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const input = { userId: "user", idempotencyKey: "zero", styleId: 1, image: testImage, contentType: "image/webp" };
      const queued = await lifecycle.create(input);
      env.FAL_DAILY_LIMIT = "0";
      await expect(lifecycle.create({ ...input, idempotencyKey: "new" })).rejects.toThrow("paid_generation_disabled");
      env.FAL_KEY = undefined; env.FAL_API_KEY = undefined;
      await lifecycle.process(queued);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, queued)).get();
      expect(row?.errorCode).toBe("paid_generation_disabled");
      expect(await bucket.get(portraitInputKey(queued))).toBeNull();
    } finally { await mf.dispose(); }
  });

  it("retries watermark failures without creating a second paid request or exposing an original", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "watermark-failure", styleId: 1, image: testImage, contentType: "image/jpeg" });
      let submits = 0;
      const provider: Providers["image"] = { async submit() { submits++; return accepted("req-1"); }, async result() { return completed([1, 2]); } };
      await lifecycle.process(id, provider, testWatermark);
      const errors = spyOn(console, "error").mockImplementation(() => undefined);
      let logged: unknown[];
      try {
        await expect(lifecycle.process(id, provider, async () => { throw new Error("images unavailable"); })).rejects.toThrow("images unavailable");
        logged = errors.mock.calls.map(([entry]) => entry);
      } finally { errors.mockRestore(); }
      // A fixed code, never the error's own message, which can quote private text.
      expect(logged).toEqual([{ event: "generation_processing_error", generationId: id, stage: "watermark", errorCode: "watermark_error", errorType: "Error" }]);
      let row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("processing");
      expect(row?.errorCode).toBe("watermark_error");
      expect(row?.outputKey).toBeNull();
      expect(row?.watermarkedKey).toBeNull();
      expect((await bucket.list({ prefix: `output/${id}/` })).objects).toHaveLength(0);
      await lifecycle.process(id, provider, testWatermark);
      row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("completed");
      expect(await bucket.get(row!.outputKey!)).not.toBeNull();
      expect(await bucket.get(row!.watermarkedKey!)).not.toBeNull();
      expect(submits).toBe(1);
    } finally { await mf.dispose(); }
  });

  it("stores the original with the content type the provider sent", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "content-type", styleId: 1, image: testImage, contentType: "image/jpeg" });
      const provider: Providers["image"] = { async submit() { return accepted("req-1"); }, async result() { return { state: "completed", value: { data: new Uint8Array([1]).buffer, contentType: "image/png" } }; } };
      await lifecycle.process(id, provider, testWatermark);
      await lifecycle.process(id, provider, testWatermark);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect((await bucket.head(row!.outputKey!))?.httpMetadata?.contentType).toBe("image/png");
      expect((await bucket.head(row!.watermarkedKey!))?.httpMetadata?.contentType).toBe("image/webp");
    } finally { await mf.dispose(); }
  });

  it("does not enqueue or reserve a paid request when image conversion fails", async () => {
    const { mf, db, env, messages, bucket } = await setup();
    try {
      env.IMAGES = { input() { throw new Error("images unavailable"); } } as unknown as PortraitEnv["IMAGES"];
      await expect(portraitLifecycle(env).create({ userId: "user", idempotencyKey: "image-fail", styleId: 1, image: testImage, contentType: "image/jpeg" })).rejects.toThrow("images unavailable");
      const rows = await getDb(db).select().from(portraitGenerations);
      expect(rows[0].status).toBe("failed");
      expect(messages).toHaveLength(0);
      expect(await bucket.get(rows[0].inputKey)).toBeNull();
      const quota = await db.prepare("SELECT COUNT(*) AS count FROM fal_daily_usage").first<{ count: number }>();
      expect(quota?.count).toBe(0);
    } finally { await mf.dispose(); }
  });
  it("stores and sends the model's prepared image format", async () => {
    const { mf, db, env, bucket } = await setup();
    try {
      const lifecycle = portraitLifecycle(env);
      const id = await lifecycle.create({ userId: "user", idempotencyKey: "image-format", styleId: 1, image: testImage, contentType: "image/png" });
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.inputType).toBe("image/jpeg");
      expect((await bucket.get(row!.inputKey))?.httpMetadata?.contentType).toBe("image/jpeg");
      let received = "";
      const provider: Providers["image"] = { async submit(_model, input) { received = /^data:([^;]+);base64,/.exec(input.references[0])![1]; return accepted("req-1"); }, async result() { return { state: "pending" }; } };
      await lifecycle.process(id, provider, testWatermark);
      expect(received).toBe("image/jpeg");
    } finally { await mf.dispose(); }
  });

});

describe("portraits through the real provider module", () => {
  type Call = { method: string; url: string; authorization: string | null };
  let test: Awaited<ReturnType<typeof setup>>;
  let calls: Call[];
  /** What the provider answers; a thrown error is a network failure. */
  let answer: (url: string) => Response;
  let logs: unknown[];
  let spies: { mockRestore(): void }[];

  beforeEach(async () => {
    test = await setup();
    test.env.FAL_KEY = "test";
    [calls, logs] = [[], []];
    spies = [
      spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (input, init) => {
        calls.push({ method: init?.method ?? "GET", url: String(input), authorization: new Headers(init?.headers).get("authorization") });
        return answer(String(input));
      }),
      spyOn(console, "error").mockImplementation(entry => { logs.push(entry); }),
    ];
  });
  afterEach(async () => { spies.forEach(spy => spy.mockRestore()); await test.mf.dispose(); });

  const create = () => portraitLifecycle(test.env).create({ userId: "user", idempotencyKey: "real-provider", styleId: 1, image: testImage, contentType: "image/jpeg" });
  const process = (id: string) => portraitLifecycle(test.env).process(id, undefined, testWatermark);
  const row = async (id: string) => (await portraitRepository(test.db).get(id))!;
  const balance = () => credits(test.db).balance("user");
  const posts = () => calls.filter(call => call.method === "POST");
  /** A portrait whose submission was accepted earlier and saved as `providerRequestId`. */
  const submitted = async (providerRequestId = "saved-id") => {
    const id = await create();
    await getDb(test.db).update(portraitGenerations).set({ status: "processing", providerRequestId }).where(eq(portraitGenerations.id, id));
    return id;
  };
  const imageUrl = "https://v3.fal.media/image";
  const finished = (url = imageUrl) => (requested: string) => requested.endsWith("/status") ? Response.json({ status: "COMPLETED" })
    : requested === url ? new Response(new Uint8Array([1, 2])) : Response.json({ images: [{ url }] });

  it("fails a portrait the provider refuses for too many requests and releases its credit", async () => {
    answer = () => Response.json({ detail: "private words" }, { status: 429 });
    const id = await create();
    for (let delivery = 0; delivery < 2; delivery++) expect(await process(id)).toBe(false);
    expect(await row(id)).toMatchObject({ status: "failed", errorCode: "provider_rejected_429" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    expect(posts()).toHaveLength(1);
    expect(logs).toEqual([{ event: "generation_submission_failed", generationId: id, stage: "submission", outcome: "rejected", errorCode: "provider_rejected_429", httpStatus: 429 }]);
  });

  const unclear: [string, () => Response, object][] = [
    ["a server error", () => new Response("private words", { status: 503 }), { errorCode: "provider_submit_failed", httpStatus: 503 }],
    ["a lost connection", () => { throw new TypeError("private words"); }, { errorCode: "provider_submit_network_error" }],
    ["an answer without an ID", () => Response.json({}), { errorCode: "provider_invalid_response" }],
  ];
  for (const [name, reply, fields] of unclear) it(`never sends a portrait again after ${name}, and keeps its credit reserved`, async () => {
    answer = reply;
    const id = await create();
    for (let delivery = 0; delivery < 3; delivery++) expect(await process(id)).toBe(false);
    expect(await row(id)).toMatchObject({ status: "unknown", errorCode: "submission_outcome_unknown", providerRequestId: null });
    expect(await balance()).toMatchObject({ available: 9, reserved: 1, spent: 0 });
    expect(await test.bucket.head(portraitInputKey(id))).toBeNull();
    expect(posts()).toHaveLength(1);
    expect(logs).toEqual([expect.objectContaining({ event: "generation_submission_failed", generationId: id, outcome: "uncertain", ...fields })]);
  });

  it("submits with FAL_API_KEY when FAL_KEY is empty", async () => {
    Object.assign(test.env, { FAL_KEY: "", FAL_API_KEY: "second" });
    answer = () => Response.json({ request_id: "abc-123" });
    const id = await create();
    expect(await process(id)).toBe(true);
    expect(calls.map(call => call.authorization)).toEqual(["Key second"]);
    // The preset name and the bare ID, which older code can also read.
    expect(await row(id)).toMatchObject({ status: "processing", modelId: "gpt-image-2.5-flare-low", providerRequestId: "abc-123" });
  });

  it("collects a saved bare request ID at the URL it always had", async () => {
    answer = finished();
    const id = await submitted();
    expect(await process(id)).toBe(false);
    const url = "https://queue.fal.run/openai/gpt-image-2.5/requests/saved-id";
    expect(calls.map(call => call.url)).toEqual([`${url}/status`, url, imageUrl]);
    const { status, outputKey } = await row(id);
    expect(status).toBe("completed");
    // The provider sent no media type.
    expect((await test.bucket.head(outputKey!))?.httpMetadata?.contentType).toBe("image/webp");
  });

  it("collects a saved full ref where the ref says", async () => {
    answer = () => Response.json({ status: "IN_QUEUE" });
    expect(await process(await submitted(JSON.stringify({ v: 1, provider: "fal", namespace: "other/model", id: "full-id" })))).toBe(true);
    expect(calls.map(call => call.url)).toEqual(["https://queue.fal.run/other/model/requests/full-id/status"]);
  });

  const unusable: [string, (url: string) => Response, string][] = [
    ["a request the provider did not complete", () => Response.json({ status: "CANCELLED" }), "provider_invalid_status"],
    ["a result in the provider's secondary storage", finished("https://storage.googleapis.com/falserverless/image"), "provider_invalid_image_url"],
  ];
  for (const [name, reply, errorCode] of unusable) it(`retries ${name} until the time limit, without a new submission`, async () => {
    answer = reply;
    const id = await submitted();
    for (let delivery = 0; delivery < 2; delivery++) await expect(process(id)).rejects.toThrow(errorCode);
    expect(await row(id)).toMatchObject({ status: "processing", errorCode, leaseToken: null });
    expect(calls.every(call => call.url.startsWith("https://queue.fal.run/"))).toBe(true);
    await getDb(test.db).update(portraitGenerations).set({ createdAt: Date.now() - 25 * 3_600_000 }).where(eq(portraitGenerations.id, id));
    expect(await process(id)).toBe(false);
    expect(await row(id)).toMatchObject({ status: "failed", errorCode: "processing_timeout" });
    expect(await balance()).toMatchObject({ available: 10, reserved: 0, spent: 0 });
    expect(posts()).toEqual([]);
  });
});

describe("portrait logs", () => {
  type Level = "error" | "info";
  let test: Awaited<ReturnType<typeof setup>>;
  let logs: [Level, unknown][];
  let answer: (url: string) => Response;
  let spies: { mockRestore(): void }[];

  /** Everything that may not be logged contains the word "private" or is a URL. */
  beforeEach(async () => {
    test = await setup();
    test.env.FAL_KEY = "key_private";
    await test.stories.put(registryKey, JSON.stringify({ ...portraitPromptFixture, "brand.ai": "prompt_private" }));
    logs = [];
    answer = () => Response.json({ request_id: "req-1" });
    const record = (level: Level) => spyOn(console, level).mockImplementation((...args) => { logs.push([level, args.length === 1 ? args[0] : args]); });
    spies = [
      spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => answer(String(input))),
      record("error"), record("info"),
    ];
  });
  afterEach(async () => {
    spies.forEach(spy => spy.mockRestore());
    await test.mf.dispose();
    for (const hidden of ["private", "://", "fal.media", "fal.run"]) expect(Bun.inspect(logs, { depth: 10 })).not.toContain(hidden);
  });

  const nativeError = () => { throw new Error("native text private"); };
  const failingDatabase = (matches: (sql: string) => boolean) => interceptD1(test.db, matches, async () => { throw new Error("D1_ERROR: private"); });
  const failingBucket = (method: string) => new Proxy(test.bucket, { get(target, name) {
    if (name === method) return async () => nativeError();
    const value = Reflect.get(target, name, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const create = (env = test.env) => portraitLifecycle(env).create({ userId: "user_private", idempotencyKey: "key_private", styleId: 1, image: testImage, contentType: "image/jpeg" });
  const change = (id: string, values: string) => test.db.prepare(`UPDATE portrait_generations SET ${values} WHERE id=?`).bind(id).run();
  const status = async (id: string) => (await portraitRepository(test.db).get(id))?.status;
  /** Through the Worker's queue handler; answers what became of the message. */
  const deliver = async (id: string, env = test.env, watermark = testWatermark) => {
    let outcome: unknown;
    const message = { body: { id }, attempts: 2, ack() { outcome = "ack"; }, retry(options: unknown) { outcome = options; } };
    await portraitLifecycle(env).handleQueue({ messages: [message] } as unknown as MessageBatch<{ id: string }>, undefined, watermark);
    return outcome;
  };
  const retried = { delaySeconds: 60 };
  const queueRetry = (generationId: string, errorCode = "unexpected_error", errorType = "Error", more = {}): [Level, unknown] =>
    ["error", { event: "generation_queue_retry", generationId, stage: "queue", attempt: 2, errorType, errorCode, ...more }];
  const failed = (generationId: string, stage: string, errorCode: string): [Level, unknown] => ["error", { event: "generation_failed", generationId, stage, errorCode }];
  /** SQLite skips (`IGNORE`: another worker was faster) or refuses (`ABORT`) every change to the status. */
  const prevent = (next: string, how: "IGNORE" | "ABORT, 'private words'") =>
    test.db.prepare(`CREATE TRIGGER test_prevent BEFORE UPDATE ON portrait_generations WHEN NEW.status='${next}' AND OLD.status<>'${next}' BEGIN SELECT RAISE(${how}); END`).run();
  const allow = () => test.db.prepare("DROP TRIGGER test_prevent").run();

  const image = "https://v3.fal.media/private";
  /** A finished request, with the fields the provider adds to its status and its answer to the result call. */
  const finished = (more: object = {}, result = () => Response.json({ images: [{ url: image }] })) => (url: string) =>
    url.endsWith("/status") ? Response.json({ status: "COMPLETED", ...more }) : url === image ? new Response(new Uint8Array([1])) : result();
  const processing = async () => {
    const id = await create();
    await change(id, "status='processing', provider_request_id='saved-id'");
    return id;
  };

  it("reports an accepted submission and a completed portrait, each once", async () => {
    const id = await create();
    await deliver(id);
    const accepted: [Level, unknown] = ["info", { event: "generation_submission_accepted", generationId: id, stage: "submission", model: "gpt-image-2.5-flare", requestId: "req-1" }];
    expect(logs).toEqual([accepted]);
    answer = finished();
    for (let copy = 0; copy < 2; copy++) expect(await deliver(id)).toBe("ack");
    expect(await status(id)).toBe("completed");
    expect(logs).toEqual([accepted, ["info", { event: "generation_completed", generationId: id, stage: "output_storage" }]]);
  });

  it("keeps the request ID in the log when an accepted submission cannot be saved", async () => {
    const id = await create();
    await prevent("processing", "ABORT, 'private words'");
    expect(await deliver(id)).toEqual(retried);
    expect(logs).toEqual([
      ["info", expect.objectContaining({ event: "generation_submission_accepted", generationId: id, requestId: "req-1" })], queueRetry(id),
    ]);
  });

  for (const [name, break_, errorCode] of [
    ["the provider key is missing", () => ({ ...test.env, FAL_KEY: undefined, FAL_API_KEY: undefined }), "fal_key_not_configured"],
    ["the daily limit is malformed", () => ({ ...test.env, FAL_DAILY_LIMIT: "private" }), "invalid_fal_daily_limit"],
    ["R2 fails", () => ({ ...test.env, PORTRAITS: failingBucket("get") }), "unexpected_error"],
    ["D1 fails", () => ({ ...test.env, DB: failingDatabase(sql => sql.startsWith("select")) }), "unexpected_error"],
    ["the claim fails", () => ({ ...test.env, DB: failingDatabase(sql => sql.startsWith("update portrait_generations")) }), "unexpected_error"],
  ] as [string, () => PortraitEnv, string][]) it(`reports a returned queue message when ${name}`, async () => {
    const id = await create();
    expect(await deliver(id, break_())).toEqual(retried);
    expect(logs).toEqual([queueRetry(id, errorCode)]);
    expect(await status(id)).toBe("queued");
  });

  it("reports a returned queue message of a portrait with an unknown model", async () => {
    const id = await create();
    await change(id, "model_id='model_private'");
    expect(await deliver(id)).toEqual(retried);
    expect(logs).toEqual([queueRetry(id, "unsupported_portrait_model")]);
  });

  /** Each prepares a portrait that the next delivery ends, and names the end. */
  const ends: [string, string, () => Promise<string>, (id: string) => [Level, unknown]][] = [
    ["paid generation is disabled", "failed", async () => { const id = await create(); test.env.FAL_DAILY_LIMIT = "0"; return id; }, id => failed(id, "submission", "paid_generation_disabled")],
    ["the input is missing", "failed", async () => { const id = await create(); await test.bucket.delete(portraitInputKey(id)); return id; }, id => failed(id, "submission", "missing_input")],
    ["the daily limit is reached", "failed", async () => {
      test.env.FAL_DAILY_LIMIT = "1";
      await test.db.prepare("INSERT INTO fal_daily_usage (day, submissions) VALUES (?, 1)").bind(new Date().toISOString().slice(0, 10)).run();
      return create();
    }, id => failed(id, "submission", "fal_daily_limit_reached")],
    ["an earlier delivery recorded the rejection only", "failed", async () => { const id = await create(); await change(id, "status='submitting', error_code='provider_rejected_422'"); return id; }, id => failed(id, "submission", "provider_rejected_422")],
    ["its processing time is over", "failed", async () => { const id = await processing(); await change(id, "created_at=1"); return id; }, id => failed(id, "provider_result", "processing_timeout")],
    ["a submission was interrupted", "unknown", async () => { const id = await create(); await change(id, "status='submitting', lease_until=1"); return id; },
      id => ["error", { event: "generation_unknown", generationId: id, stage: "submission", errorCode: "submission_outcome_unknown" }]],
  ];
  for (const [name, end, prepare, entry] of ends) {
    it(`reports once that a portrait ended because ${name}`, async () => {
      const id = await prepare();
      for (let copy = 0; copy < 2; copy++) expect(await deliver(id)).toBe("ack");
      expect(await status(id)).toBe(end);
      expect(logs).toEqual([entry(id)]);
    });
    it(`does not report an end that another worker prevented when ${name}`, async () => {
      const id = await prepare();
      await prevent(end, "IGNORE");
      await deliver(id);
      expect(await status(id)).not.toBe(end);
      expect(logs).toEqual([]);
    });
    it(`reports a retry, and the end only once it is saved, when D1 fails and ${name}`, async () => {
      const id = await prepare();
      await prevent(end, "ABORT, 'private words'");
      expect(await deliver(id)).toEqual(retried);
      const failures = logs.splice(0);
      expect(failures.at(-1)).toEqual(queueRetry(id));
      expect(failures.slice(0, -1).map(([, log]) => (log as { event: string }).event)).toEqual(name === "its processing time is over" ? ["generation_processing_error"] : []);
      await allow();
      await deliver(id);
      expect(logs).toEqual([entry(id)]);
    });
    it(`reports the end before the photo is deleted when ${name}`, async () => {
      const id = await prepare();
      expect(await deliver(id, { ...test.env, PORTRAITS: failingBucket("delete") })).toEqual(retried);
      expect([logs[0], logs.at(-1)]).toEqual([entry(id), queueRetry(id)]);
    });
  }

  it("reports an upload that the scheduled run ended, once and only when it did", async () => {
    const id = await create();
    await change(id, "status='uploading', created_at=1");
    await prevent("failed", "IGNORE");
    await portraitLifecycle(test.env).maintain();
    expect(logs).toEqual([]);
    await allow();
    for (let run = 0; run < 2; run++) await portraitLifecycle(test.env).maintain();
    expect(logs).toEqual([failed(id, "upload", "input_upload_timeout")]);
  });

  it("reports an accepted submission and a finished result that came after the lease was lost", async () => {
    const id = await create();
    await prevent("processing", "IGNORE");
    await deliver(id);
    expect(logs.splice(0)).toEqual([
      ["info", expect.objectContaining({ event: "generation_submission_accepted", requestId: "req-1" })],
      ["error", { event: "generation_lease_lost", generationId: id, stage: "submission" }],
    ]);
    await allow();
    await change(id, "status='processing', provider_request_id='saved-id', lease_until=NULL");
    await prevent("completed", "IGNORE");
    answer = finished();
    expect(await deliver(id)).toBe("ack");
    expect(logs).toEqual([["error", { event: "generation_lease_lost", generationId: id, stage: "output_storage" }]]);
    expect((await test.bucket.list({ prefix: "output/" })).objects).toEqual([]);
  });

  const machineCode = "content_policy_violation";
  for (const [name, reply, fields] of [
    ["an error status", () => new Response("private words", { status: 503 }), { errorCode: "provider_status_failed", httpStatus: 503 }],
    ["a failed request", finished({ error: "private words", error_type: machineCode }, () => Response.json({ detail: "private words" }, { status: 422 })), { errorCode: "provider_result_failed", httpStatus: 422, providerErrorType: machineCode }],
    ["a failure without a machine code", finished({ error: "private words", error_type: "Private words" }, () => new Response(null, { status: 500 })), { errorCode: "provider_result_failed", httpStatus: 500, providerErrorType: "unknown" }],
    ["a lost connection", () => { throw new TypeError("private words"); }, { errorCode: "provider_status_network_error" }],
  ] as [string, (url: string) => Response, { errorCode: string; httpStatus?: number; providerErrorType?: string }][]) it(`reports the provider's status and machine code after ${name}`, async () => {
    const id = await processing();
    answer = reply;
    expect(await deliver(id)).toEqual(retried);
    expect(logs).toEqual([
      ["error", { event: "generation_processing_error", generationId: id, stage: "provider_result", errorType: "ProviderError", ...fields }],
      queueRetry(id, fields.errorCode, "ProviderError", { httpStatus: fields.httpStatus }),
    ]);
  });

  it("reports an error that came with a completed result", async () => {
    const id = await processing();
    answer = finished({ error: "private words", error_type: machineCode });
    expect(await deliver(id)).toBe("ack");
    expect(logs).toEqual([
      ["error", { event: "generation_provider_request_error", generationId: id, stage: "provider_result", providerErrorType: machineCode }],
      ["info", { event: "generation_completed", generationId: id, stage: "output_storage" }],
    ]);
  });

  it("reports a watermark and a storage failure without their native text", async () => {
    const id = await processing();
    answer = finished();
    expect(await deliver(id, test.env, async () => nativeError())).toEqual(retried);
    expect(await deliver(id, test.env, async () => { throw new Error("watermark_transform_failed"); })).toEqual(retried);
    expect(await deliver(id, { ...test.env, PORTRAITS: failingBucket("put") })).toEqual(retried);
    const error = (stage: string): [Level, unknown] => ["error", { event: "generation_processing_error", generationId: id, stage, errorType: "Error", errorCode: `${stage}_error` }];
    expect(logs).toEqual([error("watermark"), queueRetry(id), error("watermark"), queueRetry(id, "watermark_transform_failed"), error("output_storage"), queueRetry(id)]);
  });

  it("reports a portrait that is processing without a request ID", async () => {
    const id = await processing();
    await change(id, "provider_request_id=NULL");
    expect(await deliver(id)).toBe("ack");
    expect(logs).toEqual([["error", { event: "generation_processing_error", generationId: id, stage: "provider_result", errorCode: "provider_request_id_missing" }]]);
  });

  it("reports which portrait the scheduled run could not maintain, and a safe code", async () => {
    const id = await create();
    const GENERATION_QUEUE = { send: async () => nativeError() } as unknown as PortraitEnv["GENERATION_QUEUE"];
    await portraitLifecycle({ ...test.env, GENERATION_QUEUE }).maintain();
    await change(id, "status='failed'");
    await portraitLifecycle({ ...test.env, PORTRAITS: failingBucket("delete") }).maintain();
    expect(logs).toEqual(Array(2).fill(["error", { event: "generation_maintenance_failed", generationId: id, stage: "maintenance", errorType: "Error", errorCode: "unexpected_error" }]));
  });

  it("reports which portrait's old files could not be cleaned up, but only an ID that is one", async () => {
    const id = crypto.randomUUID();
    for (const key of [`output/${id}/token/original`, "output/name_private/file"]) await test.bucket.put(key, "x");
    const clock = spyOn(Date, "now").mockImplementation(() => new Date().getTime() + 2 * 86_400_000);
    try {
      await portraitLifecycle({ ...test.env, PORTRAITS: failingBucket("delete") }).maintain();
      await portraitLifecycle({ ...test.env, DB: failingDatabase(sql => sql.includes("where portrait_generations.id = ?")) }).maintain();
    } finally { clock.mockRestore(); }
    const entry = (generationId: string | null): [Level, unknown] => ["error", { event: "generation_orphan_cleanup_failed", generationId, stage: "maintenance", errorType: "Error", errorCode: "unexpected_error" }];
    const both = [id, null].map(entry);
    expect(logs).toHaveLength(4);
    for (const run of [logs.slice(0, 2), logs.slice(2)]) expect(run).toEqual(expect.arrayContaining(both));
  });

  const request = (method: string, path = "", env: object = test.env) => {
    const routes = new Hono<AppEnv>();
    routes.use("*", async (c, next) => { c.set("userId", "user_private"); await next(); });
    routes.route("/api/generations", createPortraitRoutes());
    const body = new FormData(); body.set("styleId", "1"); body.set("image", new File([testImage], "name_private.jpg", { type: "image/jpeg" }));
    return routes.request(`/api/generations${path}`, { method, ...(method === "POST" ? { headers: { "Idempotency-Key": crypto.randomUUID() }, body } : {}) }, env);
  };
  const only = async () => (await getDb(test.db).select().from(portraitGenerations))[0].id;
  const createFailed = (errorCode: string): [Level, unknown] => ["error", { event: "generation_create_failed", stage: "create", errorType: "Error", errorCode }];

  for (const [name, break_, errorCode] of [
    ["paid generation is disabled", () => { test.env.FAL_DAILY_LIMIT = "0"; }, "paid_generation_disabled"],
    ["the prompts are missing", () => test.stories.delete(registryKey), "prompt_registry_unavailable"],
    ["the style has no prompt", () => test.stories.put(registryKey, "{}"), "portrait_prompt_unavailable"],
    ["the configured model is unknown", () => { test.env.PORTRAIT_MODEL_ID = "model_private"; }, "unsupported_portrait_model"],
    ["D1 fails", () => { test.env.DB = failingDatabase(sql => sql.startsWith("insert into portrait_generations")); }, "unexpected_error"],
  ] as [string, () => unknown, string][]) it(`reports a refused creation when ${name}`, async () => {
    await break_();
    expect((await request("POST")).status).toBe(503);
    expect(logs).toEqual([createFailed(errorCode)]);
  });

  for (const [name, break_] of [
    ["the photo cannot be prepared", () => { test.env.IMAGES = { input: nativeError } as unknown as PortraitEnv["IMAGES"]; }],
    ["R2 fails", () => { test.env.PORTRAITS = failingBucket("put"); }],
  ] as [string, () => void][]) it(`reports the failed portrait and the refused creation when ${name}`, async () => {
    break_();
    expect((await request("POST")).status).toBe(503);
    expect(logs).toEqual([failed(await only(), "upload", "input_upload_failed"), createFailed("unexpected_error")]);
  });

  it("reports a creation whose upload the scheduled run had already ended, without a second end", async () => {
    const { bucket } = test;
    test.env.PORTRAITS = new Proxy(bucket, { get(target, name) {
      if (name === "put") return async () => { await test.db.prepare("UPDATE portrait_generations SET status='failed'").run(); };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    expect((await request("POST")).status).toBe(503);
    expect(logs).toEqual([createFailed("upload_expired")]);
  });

  it("reports a new portrait that the queue did not accept, by its ID", async () => {
    test.env.GENERATION_QUEUE = { send: async () => nativeError() } as unknown as PortraitEnv["GENERATION_QUEUE"];
    expect((await request("POST")).status).toBe(503);
    const id = await only();
    expect(await status(id)).toBe("queued");
    expect(logs).toEqual([["error", { event: "generation_enqueue_failed", generationId: id, stage: "queue", errorType: "Error", errorCode: "unexpected_error" }], createFailed("unexpected_error")]);
  });

  it("does not report normal refusals: no credits, no such style, no such portrait, still in progress", async () => {
    expect((await request("POST", "", { ...test.env, MONTHLY_CREDITS: "0" })).status).toBe(402);
    await test.db.prepare("UPDATE credit_periods SET allowance=10").run();
    await test.db.prepare("UPDATE portrait_styles SET is_active=0").run();
    expect((await request("POST")).status).toBe(400);
    await test.db.prepare("UPDATE portrait_styles SET is_active=1").run();
    for (const method of ["GET", "DELETE"]) expect((await request(method, `/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await request("DELETE", `/${await create()}`)).status).toBe(409);
    expect(logs).toEqual([]);
  });

  it("reports a failed deletion with a safe code", async () => {
    const id = await create();
    await change(id, "status='failed'");
    for (const env of [{ ...test.env, PORTRAITS: failingBucket("delete") }, { ...test.env, DB: failingDatabase(sql => sql.startsWith("select")) }]) {
      expect((await request("DELETE", `/${id}`, env)).status).toBe(503);
    }
    expect(logs).toEqual(Array(2).fill(["error", { event: "generation_delete_failed", generationId: id, stage: "delete", errorType: "Error", errorCode: "unexpected_error" }]));
    expect(await status(id)).toBe("failed");
  });

  it("reports a missing binding on every route, and only an ID that is one", async () => {
    const id = crypto.randomUUID();
    const env = { ...test.env, DB: undefined };
    for (const [method, path] of [["POST", ""], ["GET", ""], ["GET", `/${id}`], ["GET", `/${id}/preview`], ["DELETE", `/${id}`], ["DELETE", "/name_private"]]) {
      const response = await request(method, path, env);
      expect([response.status, await response.json()]).toEqual([503, { error: "generation_unavailable" }]);
    }
    const entry = (stage: string, generationId: string | null): [Level, unknown] => ["error", { event: `generation_${stage}_failed`, generationId, stage, errorCode: "not_configured" }];
    expect(logs).toEqual([entry("create", null), entry("read", null), entry("read", id), entry("read", id), entry("delete", id), entry("delete", null)]);
  });

  it("reports a completed portrait whose preview is gone, but not one that is unfinished or someone else's", async () => {
    const id = await create();
    expect((await request("GET", `/${id}/preview`)).status).toBe(404);
    await change(id, "status='completed', watermarked_key='output/private'");
    expect(await portraitLifecycle(test.env).getPreviewForUser(id, "stranger")).toBeNull();
    expect(logs).toEqual([]);
    expect((await request("GET", `/${id}/preview`)).status).toBe(404);
    expect(logs).toEqual([["error", { event: "generation_artifact_missing", generationId: id, stage: "read", artifact: "watermarked" }]]);
  });
});

describe.if(process.env.RUN_PAID_FAL_TEST === "1")("paid fal end-to-end", () => {
  it("generates and stores a portrait using fal", async () => {
    if (!process.env.FAL_KEY && !process.env.FAL_API_KEY) throw new Error("FAL_KEY or FAL_API_KEY is required");
    const { mf, db, bucket, env } = await setup();
    try {
      await env.STORIES!.put(registryKey, await Bun.file("src/server/prompts/prompts.private.json").text());
      const id = await portraitLifecycle(env).create({ userId: "paid-test", idempotencyKey: crypto.randomUUID(), styleId: 1, image: testImage, contentType: "image/jpeg" });
      const provider = createProviders(env).image;
      await portraitLifecycle(env).process(id, provider, testWatermark);
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
        if (row?.status === "completed") { expect(await bucket.get(row.outputKey!)).not.toBeNull(); expect(await bucket.get(row.watermarkedKey!)).not.toBeNull(); expect(await bucket.get(portraitInputKey(id))).toBeNull(); return; }
        if (row?.status !== "processing") throw new Error(`Generation ended with status ${row?.status}`);
        await Bun.sleep(5000);
        await portraitLifecycle(env).process(id, provider, testWatermark);
      }
      throw new Error("Generation did not complete before timeout");
    } finally { await mf.dispose(); }
  }, 300000);
});
