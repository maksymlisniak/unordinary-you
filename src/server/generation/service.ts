import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { D1Database, R2Bucket, Queue } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { portraitGenerations, portraitStyles } from "../db/schema";
import { FalProvider, ProviderRejectedError, type PortraitProvider } from "./provider";
import { getPortraitModel, selectedPortraitModel } from "./config";

export type GenerationEnv = { DB: D1Database; PORTRAITS: R2Bucket; GENERATION_QUEUE: Queue<{ id: string }>; FAL_KEY?: string; FAL_API_KEY?: string; PORTRAIT_MODEL_ID?: string };
const now = () => Date.now();
const DAY = 86400000;
const LEASE = 120000;

/** Internal entry point. The caller must authenticate and supply an application-level unique key. */
export async function createGeneration(env: GenerationEnv, input: { userId: string; idempotencyKey: string; styleId: number; image: ArrayBuffer; contentType: string }) {
  if (!input.userId || !input.idempotencyKey || input.idempotencyKey.length > 200 || !["image/png", "image/jpeg", "image/webp"].includes(input.contentType) || !input.image.byteLength || input.image.byteLength > 15 * 1024 * 1024) throw new Error("invalid_input");
  const model = selectedPortraitModel(env.PORTRAIT_MODEL_ID); const db = getDb(env.DB);
  const key = `${input.userId}:${input.idempotencyKey}`;
  const existing = await db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get();
  if (existing) return existing.id;
  const style = await db.select().from(portraitStyles).where(and(eq(portraitStyles.id, input.styleId), eq(portraitStyles.isActive, true))).get();
  if (!style) throw new Error("style_not_found");
  const id = crypto.randomUUID(); const inputKey = `input/${id}`; const timestamp = now();
  try {
    await db.insert(portraitGenerations).values({ id, userId: input.userId, idempotencyKey: key, styleId: input.styleId, modelId: model.id, status: "uploading", inputKey, inputType: input.contentType, createdAt: timestamp, updatedAt: timestamp });
  } catch (error) {
    const duplicate = await db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get();
    if (duplicate) return duplicate.id;
    throw error;
  }
  try {
    await env.PORTRAITS.put(inputKey, input.image, { httpMetadata: { contentType: input.contentType } });
    const updated = await db.update(portraitGenerations).set({ status: "queued", updatedAt: now() }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "uploading"))).returning();
    if (!updated.length) { await env.PORTRAITS.delete(inputKey); throw new Error("upload_expired"); }
  } catch (error) {
    await db.update(portraitGenerations).set({ status: "failed", errorCode: "input_upload_failed", updatedAt: now() }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "uploading")));
    throw error;
  }
  await env.GENERATION_QUEUE.send({ id });
  return id;
}

export async function processGeneration(env: GenerationEnv, id: string, provider?: PortraitProvider): Promise<boolean> {
  const db = getDb(env.DB); const timestamp = now();
  const row = await db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
  if (!row || ["uploading", "completed", "failed", "expired", "unknown"].includes(row.status)) return false;
  if (row.status === "submitting") {
    if ((row.leaseUntil ?? 0) > timestamp) return true;
    const updated = await db.update(portraitGenerations).set({ status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: timestamp }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "submitting"), lt(portraitGenerations.leaseUntil, timestamp))).returning();
    if (updated.length) await env.PORTRAITS.delete(row.inputKey);
    return false;
  }
  if (!provider) {
    const model = getPortraitModel(row.modelId);
    switch (model.provider) {
      case "fal": { const key = env.FAL_KEY ?? env.FAL_API_KEY; if (!key) throw new Error("fal_key_not_configured"); provider = new FalProvider(key, model); break; }
      default: throw new Error("unsupported_portrait_provider");
    }
  }
  if (row.status === "queued") {
    const claimed = await db.update(portraitGenerations).set({ status: "submitting", leaseUntil: timestamp + LEASE, updatedAt: timestamp }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "queued"))).returning();
    if (!claimed.length) return false;
    const object = await env.PORTRAITS.get(row.inputKey);
    const style = await db.select().from(portraitStyles).where(eq(portraitStyles.id, row.styleId)).get();
    if (!object || !style) {
      const changed = await db.update(portraitGenerations).set({ status: "failed", errorCode: "missing_input", updatedAt: now() }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "submitting"))).returning();
      if (changed.length) await env.PORTRAITS.delete(row.inputKey); return false;
    }
    let requestId: string;
    try { requestId = await provider.submit({ prompt: style.prompt, image: await object.arrayBuffer(), contentType: row.inputType }); }
    catch (error) {
      const rejected = error instanceof ProviderRejectedError;
      const changed = await db.update(portraitGenerations).set({ status: rejected ? "failed" : "unknown", errorCode: rejected ? `provider_rejected_${error.status}` : "submission_outcome_unknown", updatedAt: now() }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "submitting"))).returning();
      if (changed.length) await env.PORTRAITS.delete(row.inputKey); return false;
    }
    await db.update(portraitGenerations).set({ status: "processing", providerRequestId: requestId, leaseUntil: null, updatedAt: now() }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "submitting")));
    return true;
  }
  if (row.status !== "processing" || !row.providerRequestId) return false;
  const token = crypto.randomUUID();
  const claimed = await db.update(portraitGenerations).set({ leaseToken: token, leaseUntil: timestamp + LEASE, updatedAt: timestamp }).where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "processing"), or(isNull(portraitGenerations.leaseUntil), lt(portraitGenerations.leaseUntil, timestamp)))).returning();
  if (!claimed.length) return false;
  const owns = and(eq(portraitGenerations.id, id), eq(portraitGenerations.status, "processing"), eq(portraitGenerations.leaseToken, token));
  try {
    if (timestamp - row.createdAt > DAY) {
      const changed = await db.update(portraitGenerations).set({ status: "failed", errorCode: "processing_timeout", leaseToken: null, leaseUntil: null, updatedAt: now() }).where(owns).returning();
      if (changed.length) await env.PORTRAITS.delete(row.inputKey); return false;
    }
    const result = await provider.result(row.providerRequestId);
    if (result.state === "pending") return true;
    const response = await fetch(result.imageUrl, { redirect: "error" });
    if (!response.ok || !response.body) throw new Error("download_failed");
    const outputKey = `output/${id}/${token}`;
    await env.PORTRAITS.put(outputKey, await response.arrayBuffer(), { httpMetadata: { contentType: "image/webp" } });
    const completedAt = now();
    const completed = await db.update(portraitGenerations).set({ status: "completed", outputKey, expiresAt: completedAt + DAY, leaseToken: null, leaseUntil: null, updatedAt: completedAt }).where(owns).returning();
    if (!completed.length) { await env.PORTRAITS.delete(outputKey); return false; }
    await env.PORTRAITS.delete(row.inputKey); return false;
  } finally {
    await db.update(portraitGenerations).set({ leaseToken: null, leaseUntil: null }).where(owns);
  }
}

export async function maintainGenerations(env: GenerationEnv) {
  const db = getDb(env.DB); const timestamp = now(); let cursor = "";
  for (;;) {
    const rows = await db.select().from(portraitGenerations).where(gt(portraitGenerations.id, cursor)).orderBy(portraitGenerations.id).limit(100);
    if (!rows.length) break;
    for (const row of rows) {
      cursor = row.id;
      try {
        if (row.status === "uploading" && row.createdAt < timestamp - 10 * 60000) await db.update(portraitGenerations).set({ status: "failed", errorCode: "input_upload_timeout", updatedAt: timestamp }).where(and(eq(portraitGenerations.id, row.id), eq(portraitGenerations.status, "uploading")));
        if (row.status === "queued" || row.status === "processing" || (row.status === "submitting" && (row.leaseUntil ?? 0) < timestamp)) await env.GENERATION_QUEUE.send({ id: row.id });
        if (["completed", "failed", "unknown", "expired"].includes(row.status)) await env.PORTRAITS.delete(row.inputKey);
        if (row.status === "completed" && row.expiresAt !== null && row.expiresAt <= timestamp) {
          if (row.outputKey) await env.PORTRAITS.delete(row.outputKey);
          await db.update(portraitGenerations).set({ status: "expired", outputKey: null, updatedAt: timestamp }).where(and(eq(portraitGenerations.id, row.id), eq(portraitGenerations.status, "completed")));
        }
      } catch { console.error({ event: "generation_maintenance_failed", generationId: row.id }); }
    }
  }
  for (const prefix of ["input/", "output/"]) {
    let r2Cursor: string | undefined;
    do {
      const page = await env.PORTRAITS.list({ prefix, cursor: r2Cursor, limit: 100 });
      for (const object of page.objects) {
        if (object.uploaded.getTime() > timestamp - DAY - LEASE) continue;
        try {
          const id = object.key.split("/")[1];
          const row = await db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get();
          const referenced = prefix === "input/" ? row && ["uploading", "queued", "submitting", "processing"].includes(row.status) : row?.status === "completed" && row.outputKey === object.key;
          if (!referenced) await env.PORTRAITS.delete(object.key);
        } catch { console.error({ event: "generation_orphan_cleanup_failed" }); }
      }
      r2Cursor = page.truncated ? page.cursor : undefined;
    } while (r2Cursor);
  }
}
