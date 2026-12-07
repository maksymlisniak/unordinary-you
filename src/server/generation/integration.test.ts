import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { seedPortraitStyles } from "../db/seed";
import { getDb } from "../db/db";
import { portraitGenerations } from "../db/schema";
import { createGeneration, maintainGenerations, processGeneration, type GenerationEnv } from "./service";
import { selectedPortraitModel } from "./config";
import { FalProvider, ProviderRejectedError, type PortraitProvider } from "./provider";

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05", d1Databases: ["DB"], r2Buckets: ["PORTRAITS"] }));
  const db = await mf.getD1Database("DB") as unknown as D1Database;
  const bucket = await mf.getR2Bucket("PORTRAITS") as unknown as R2Bucket;
  await migrate(getDb(db), { migrationsFolder: `${import.meta.dir}/../db/migrations` });
  await seedPortraitStyles(getDb(db));
  const messages: { id: string }[] = [];
  const env = { DB: db, PORTRAITS: bucket, GENERATION_QUEUE: { async send(message: { id: string }) { messages.push(message); } }, FAL_KEY: process.env.FAL_KEY ?? process.env.FAL_API_KEY ?? "" } as unknown as GenerationEnv;
  return { mf, db, bucket, env, messages };
}
const testImage = new Uint8Array(await Bun.file(`${import.meta.dir}/../../../public/images/optimized/woman.webp`).arrayBuffer()).buffer;

describe("generation integration", () => {
  it("persists a job, processes a result, deletes its input and expires its output", async () => {
    const { mf, db, bucket, env, messages } = await setup();
    const originalFetch = globalThis.fetch;
    try {
      const id = await createGeneration(env, { userId: "integration-user", idempotencyKey: "one", styleId: 1, image: testImage, contentType: "image/webp" });
      expect(messages).toEqual([{ id }]);
      const provider: PortraitProvider = { async submit() { return "test-request"; }, async result() { return { state: "completed", imageUrl: "https://example.test/portrait" }; } };
      globalThis.fetch = (async () => new Response(new Uint8Array([82,73,70,70]), { headers: { "content-type": "image/webp" } })) as unknown as typeof fetch;
      expect(await processGeneration(env, id, provider)).toBe(true);
      expect(await processGeneration(env, id, provider)).toBe(false);
      let row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("completed");
      expect(await bucket.get(`input/${id}`)).toBeNull();
      expect(await bucket.get(row!.outputKey!)).not.toBeNull();
      const outputKey = row!.outputKey!;
      await getDb(db).update(portraitGenerations).set({ expiresAt: Date.now() - 1 }).where(eq(portraitGenerations.id, id));
      await maintainGenerations(env);
      row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("expired");
      expect(await bucket.get(outputKey)).toBeNull();
    } finally { globalThis.fetch = originalFetch; await mf.dispose(); }
  });
  it("only one concurrent delivery polls a processing job", async () => {
    const { mf, env } = await setup();
    try {
      const id = await createGeneration(env, { userId: "user", idempotencyKey: "race", styleId: 1, image: testImage, contentType: "image/webp" });
      let polls = 0;
      let release!: () => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const hold = new Promise<void>((resolve) => { release = resolve; });
      const provider: PortraitProvider = { async submit() { return "req-1"; }, async result() { polls++; started(); await hold; return { state: "pending" }; } };
      await processGeneration(env, id, provider);
      const first = processGeneration(env, id, provider);
      await entered;
      expect(await processGeneration(env, id, provider)).toBe(false);
      release(); await first;
      expect(polls).toBe(1);
    } finally { await mf.dispose(); }
  });
  it("records explicit provider rejection separately from an unknown submission", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      const id = await createGeneration(env, { userId: "user", idempotencyKey: "rejected", styleId: 1, image: testImage, contentType: "image/webp" });
      const provider: PortraitProvider = { async submit() { throw new ProviderRejectedError(401); }, async result() { return { state: "pending" }; } };
      await processGeneration(env, id, provider);
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
      expect(row?.status).toBe("failed");
      expect(row?.errorCode).toBe("provider_rejected_401");
      expect(await bucket.get(`input/${id}`)).toBeNull();
    } finally { await mf.dispose(); }
  });

  it("continues cleanup when another job cannot be enqueued", async () => {
    const { mf, db, bucket, env } = await setup();
    try {
      await createGeneration(env, { userId: "user", idempotencyKey: "queued", styleId: 1, image: testImage, contentType: "image/webp" });
      const completed = await createGeneration(env, { userId: "user", idempotencyKey: "finished", styleId: 1, image: testImage, contentType: "image/webp" });
      const key = `output/${completed}/test`;
      await bucket.put(key, new Uint8Array([1]));
      await getDb(db).update(portraitGenerations).set({ status: "completed", outputKey: key, expiresAt: Date.now() - 1 }).where(eq(portraitGenerations.id, completed));
      env.GENERATION_QUEUE = { async send() { throw new Error("queue unavailable"); } } as unknown as GenerationEnv["GENERATION_QUEUE"];
      await maintainGenerations(env);
      expect(await bucket.get(key)).toBeNull();
      const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, completed)).get();
      expect(row?.status).toBe("expired");
    } finally { await mf.dispose(); }
  });

});

describe.if(process.env.RUN_PAID_FAL_TEST === "1")("paid fal end-to-end", () => {
  it("generates and stores a portrait using fal", async () => {
    if (!process.env.FAL_KEY && !process.env.FAL_API_KEY) throw new Error("FAL_KEY or FAL_API_KEY is required");
    const { mf, db, bucket, env } = await setup();
    try {
      const id = await createGeneration(env, { userId: "paid-test", idempotencyKey: crypto.randomUUID(), styleId: 1, image: testImage, contentType: "image/webp" });
      const provider = new FalProvider(env.FAL_KEY ?? env.FAL_API_KEY ?? "", selectedPortraitModel(env.PORTRAIT_MODEL_ID));
      await processGeneration(env, id, provider);
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        const row = await getDb(db).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
        if (row?.status === "completed") { expect(await bucket.get(row.outputKey!)).not.toBeNull(); expect(await bucket.get(`input/${id}`)).toBeNull(); return; }
        if (row?.status !== "processing") throw new Error(`Generation ended with status ${row?.status}`);
        await Bun.sleep(5000);
        await processGeneration(env, id, provider);
      }
      throw new Error("Generation did not complete before timeout");
    } finally { await mf.dispose(); }
  }, 300000);
});
