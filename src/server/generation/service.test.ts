import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { seedPortraitStyles } from "../db/seed";
import { portraitGenerations } from "../db/schema";
import { createGeneration, processGeneration, type GenerationEnv } from "./service";
import type { PortraitProvider } from "./provider";

const testDb = useTestDatabase();
function environment() {
  const objects = new Map<string, ArrayBuffer>();
  const bucket = {
    async put(key: string, value: ArrayBuffer) { objects.set(key, value); },
    async get(key: string) { const data = objects.get(key); return data ? { async arrayBuffer() { return data; } } : null; },
    async delete(key: string) { objects.delete(key); },
  };
  return { env: { DB: testDb.database, PORTRAITS: bucket, GENERATION_QUEUE: { async send() {} }, FAL_KEY: "test" } as unknown as GenerationEnv, objects };
}

describe("portrait generation", () => {
  it("deduplicates requests and never resubmits a provider job on queue redelivery", async () => {
    await seedPortraitStyles(getDb(testDb.database));
    const { env } = environment();
    const input = { userId: "user", idempotencyKey: "one", styleId: 1, image: new Uint8Array([1]).buffer, contentType: "image/png" };
    const id = await createGeneration(env, input);
    expect(await createGeneration(env, input)).toBe(id);
    let submissions = 0;
    const provider: PortraitProvider = { async submit() { submissions++; return "request-1"; }, async result() { return { state: "pending" }; } };
    expect(await processGeneration(env, id, provider)).toBe(true);
    expect(await processGeneration(env, id, provider)).toBe(true);
    expect(submissions).toBe(1);
  });
  it("does not retry an uncertain submission and removes the input", async () => {
    await seedPortraitStyles(getDb(testDb.database));
    const { env, objects } = environment();
    const id = await createGeneration(env, { userId: "user", idempotencyKey: "two", styleId: 1, image: new Uint8Array([1]).buffer, contentType: "image/png" });
    let submissions = 0;
    const provider: PortraitProvider = { async submit() { submissions++; throw new Error("network"); }, async result() { return { state: "pending" }; } };
    await processGeneration(env, id, provider);
    await processGeneration(env, id, provider);
    const row = await getDb(testDb.database).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
    expect(row?.status).toBe("unknown"); expect(objects.size).toBe(0); expect(submissions).toBe(1);
  });
});
