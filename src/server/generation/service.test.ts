import { portraitPromptFixture } from "../../../test/portrait-prompts";
import { testImagesBinding } from "../../../test/images";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { seedPortraitStyles } from "../db/seed";
import { portraitGenerations } from "../db/schema";
import { generationLifecycle, type GenerationEnv } from "./service";
import type { PortraitProvider } from "../providers";

const testDb = useTestDatabase();
function environment() {
  const objects = new Map<string, { bytes: ArrayBuffer; customMetadata?: Record<string, string> }>();
  const bucket = {
    async put(key: string, bytes: ArrayBuffer, options?: { customMetadata?: Record<string, string> }) { objects.set(key, { bytes, customMetadata: options?.customMetadata }); },
    async get(key: string) { const data = objects.get(key); return data ? { customMetadata: data.customMetadata, async arrayBuffer() { return data.bytes; } } : null; },
    async delete(key: string) { objects.delete(key); },
  };
  return { env: { DB: testDb.database, PORTRAITS: bucket, STORIES: { async get() { const raw = JSON.stringify(portraitPromptFixture); return { size: raw.length, async text() { return raw; } }; } }, IMAGES: testImagesBinding(), GENERATION_QUEUE: { async send() {} }, FAL_KEY: "test" } as unknown as GenerationEnv, objects };
}

describe("portrait generation", () => {
  it("deduplicates requests and never resubmits a provider job on queue redelivery", async () => {
    await seedPortraitStyles(getDb(testDb.database));
    const { env } = environment();
    const input = { userId: "user", idempotencyKey: "one", styleId: 1, image: new Uint8Array([1]).buffer, contentType: "image/png" };
    const id = await generationLifecycle(env).create(input);
    expect(await generationLifecycle(env).create(input)).toBe(id);
    let submissions = 0;
    const provider: PortraitProvider = { async submit() { submissions++; return "request-1"; }, async result() { return { state: "pending" }; } };
    expect(await generationLifecycle(env).process(id, provider)).toBe(true);
    expect(await generationLifecycle(env).process(id, provider)).toBe(true);
    expect(submissions).toBe(1);
  });
  it("does not retry an uncertain submission and removes the input", async () => {
    await seedPortraitStyles(getDb(testDb.database));
    const { env, objects } = environment();
    const id = await generationLifecycle(env).create({ userId: "user", idempotencyKey: "two", styleId: 1, image: new Uint8Array([1]).buffer, contentType: "image/png" });
    let submissions = 0;
    const provider: PortraitProvider = { async submit() { submissions++; throw new Error("network"); }, async result() { return { state: "pending" }; } };
    await generationLifecycle(env).process(id, provider);
    await generationLifecycle(env).process(id, provider);
    const row = await getDb(testDb.database).select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
    expect(row?.status).toBe("unknown"); expect(objects.size).toBe(0); expect(submissions).toBe(1);
  });
});
