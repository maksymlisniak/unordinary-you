import type { D1Database, R2Bucket, Queue, MessageBatch, ImagesBinding } from "@cloudflare/workers-types";
import { credits } from "../credits";
import { generationRepository } from "./repository";
import { generationStorage, generationQueue } from "./storage";
import { generationRetention, OUTPUT_RETENTION_MS, PROCESSING_LEASE_MS } from "./retention";
import { createPortraitProvider, ProviderRejectedError, type PortraitProvider, type ProviderEnv } from "../providers";
import { selectedPortraitModel } from "./config";
import { falDailyLimit, reserveFalSubmission } from "./quota";
import { prepareReferenceImage } from "../image-processing/reference";
import { watermarkPortrait } from "../watermark";
import { getPortraitModel } from "../providers";

export type GenerationEnv = ProviderEnv & { DB: D1Database; PORTRAITS: R2Bucket; GENERATION_QUEUE: Queue<{ id: string }>; PORTRAIT_MODEL_ID?: string; FAL_DAILY_LIMIT?: string; MONTHLY_CREDITS?: string; IMAGES: ImagesBinding };
const now = () => Date.now();


/** Internal entry point. The caller must authenticate and supply an application-level unique key. */
async function createGeneration(env: GenerationEnv, input: { userId: string; idempotencyKey: string; styleId: number; image: ArrayBuffer; contentType: string }) {
  if (!input.userId || !input.idempotencyKey || input.idempotencyKey.length > 200 || !["image/png", "image/jpeg", "image/webp"].includes(input.contentType) || !input.image.byteLength || input.image.byteLength > 15 * 1024 * 1024) throw new Error("invalid_input");
  const model = selectedPortraitModel(env.PORTRAIT_MODEL_ID);
  if (model.provider === "fal" && falDailyLimit(env.FAL_DAILY_LIMIT) === 0) throw new Error("paid_generation_disabled");
  const repo = generationRepository(env.DB);
  const key = `${input.userId}:${input.idempotencyKey}`;
  const existing = await repo.findByKey(key);
  if (existing) {
    if (existing.errorCode === "insufficient_credits") throw new Error("insufficient_credits");
    return existing.id;
  }
  const style = await repo.activeStyle(input.styleId);
  if (!style) throw new Error("style_not_found");
  const id = crypto.randomUUID(); const inputKey = `input/${id}`; const timestamp = now();
  try {
    await repo.insert({ id, userId: input.userId, idempotencyKey: key, styleId: input.styleId, modelId: model.id, status: "uploading", inputKey, inputType: model.inputImage.format, createdAt: timestamp, updatedAt: timestamp });
  } catch (error) {
    const duplicate = await repo.findByKey(key);
    if (duplicate) return duplicate.id;
    throw error;
  }
  try {
    if (await credits(env.DB, env.MONTHLY_CREDITS).reserve(input.userId, id, timestamp) === "insufficient") {
      await repo.transition(id, "uploading", { status: "failed", errorCode: "insufficient_credits", updatedAt: now() });
      throw new Error("insufficient_credits");
    }
    const prepared = await prepareReferenceImage(env.IMAGES, input.image, model.inputImage);
    await generationStorage(env.PORTRAITS).put(inputKey, prepared.image, prepared.contentType);
    const updated = await repo.transition(id, "uploading", { status: "queued", updatedAt: now() });
    if (!updated) { await generationStorage(env.PORTRAITS).delete(inputKey); throw new Error("upload_expired"); }
  } catch (error) {
    await repo.transition(id, "uploading", { status: "failed", errorCode: "input_upload_failed", updatedAt: now() });
    await credits(env.DB).release(id);
    throw error;
  }
  await generationQueue(env.GENERATION_QUEUE).enqueue(id);
  return id;
}

async function processGeneration(env: GenerationEnv, id: string, provider?: PortraitProvider, watermark = watermarkPortrait): Promise<boolean> {
  const repo = generationRepository(env.DB); const timestamp = now();
  const row = await repo.get(id);
  if (!row) return false;
  if (row.status === "completed" || row.status === "expired") {
    await credits(env.DB).commit(id);
    await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "failed") {
    await credits(env.DB).release(id);
    await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "uploading" || row.status === "unknown") return false;
  if (row.status === "submitting") {
    if ((row.leaseUntil ?? 0) > timestamp) return true;
    const updated = await repo.transition(id, "submitting", { status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: timestamp }, { leaseExpiredBefore: timestamp });
    if (updated) await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "queued" && getPortraitModel(row.modelId).provider === "fal" && falDailyLimit(env.FAL_DAILY_LIMIT) === 0) {
    const changed = await repo.transition(id, "queued", { status: "failed", errorCode: "paid_generation_disabled", updatedAt: timestamp });
    if (changed) { await credits(env.DB).release(id); await generationStorage(env.PORTRAITS).delete(row.inputKey); }
    return false;
  }
  provider ??= createPortraitProvider(row.modelId, env);
  if (row.status === "queued") {
    const model = getPortraitModel(row.modelId);
    const limit = model.provider === "fal" ? falDailyLimit(env.FAL_DAILY_LIMIT) : null;
    const claimed = await repo.transition(id, "queued", { status: "submitting", leaseUntil: timestamp + PROCESSING_LEASE_MS, updatedAt: timestamp });
    if (!claimed) return false;
    const object = await generationStorage(env.PORTRAITS).get(row.inputKey);
    const style = await repo.getStyle(row.styleId);
    if (!object || !style) {
      const changed = await repo.transition(id, "submitting", { status: "failed", errorCode: "missing_input", updatedAt: now() });
      if (changed) { await credits(env.DB).release(id); await generationStorage(env.PORTRAITS).delete(row.inputKey); } return false;
    }
    if (limit !== null && !(await reserveFalSubmission(env.DB, limit, now()))) {
      const changed = await repo.transition(id, "submitting", { status: "failed", errorCode: limit === 0 ? "paid_generation_disabled" : "fal_daily_limit_reached", updatedAt: now() });
      if (changed) { await credits(env.DB).release(id); await generationStorage(env.PORTRAITS).delete(row.inputKey); }
      return false;
    }
    let requestId: string;
    try { requestId = await provider.submit({ prompt: style.prompt, image: await object.arrayBuffer(), contentType: row.inputType }); }
    catch (error) {
      const rejected = error instanceof ProviderRejectedError;
      const changed = await repo.transition(id, "submitting", { status: rejected ? "failed" : "unknown", errorCode: rejected ? `provider_rejected_${error.status}` : "submission_outcome_unknown", updatedAt: now() });
      if (changed) { if (rejected) await credits(env.DB).release(id); await generationStorage(env.PORTRAITS).delete(row.inputKey); } return false;
    }
    await repo.transition(id, "submitting", { status: "processing", providerRequestId: requestId, leaseUntil: null, updatedAt: now() });
    return true;
  }
  if (row.status !== "processing" || !row.providerRequestId) return false;
  const token = crypto.randomUUID();
  const claimed = await repo.transition(id, "processing", { leaseToken: token, leaseUntil: timestamp + PROCESSING_LEASE_MS, updatedAt: timestamp }, { leaseAvailableBefore: timestamp });
  if (!claimed) return false;
  let stage: "provider_result" | "watermark" | "output_storage" = "provider_result";
  try {
    if (timestamp - row.createdAt > OUTPUT_RETENTION_MS) {
      const changed = await repo.transition(id, "processing", { status: "failed", errorCode: "processing_timeout", leaseToken: null, leaseUntil: null, updatedAt: now() }, { leaseToken: token });
      if (changed) { await credits(env.DB).release(id); await generationStorage(env.PORTRAITS).delete(row.inputKey); } return false;
    }
    const result = await provider.result(row.providerRequestId);
    if (result.state === "pending") return true;
    stage = "watermark";
    const preview = await watermark(env.IMAGES, result.image);
    stage = "output_storage";
    const outputKey = `output/${id}/${token}/original`;
    const watermarkedKey = `output/${id}/${token}/watermarked`;
    await generationStorage(env.PORTRAITS).put(outputKey, result.image, result.contentType);
    await generationStorage(env.PORTRAITS).put(watermarkedKey, preview, "image/webp");
    const completedAt = now();
    const completed = await repo.transition(id, "processing", { status: "completed", errorCode: null, outputKey, watermarkedKey, expiresAt: generationRetention(repo, generationStorage(env.PORTRAITS)).expiresAt(completedAt), leaseToken: null, leaseUntil: null, updatedAt: completedAt }, { leaseToken: token });
    if (!completed) { await generationStorage(env.PORTRAITS).delete(outputKey); await generationStorage(env.PORTRAITS).delete(watermarkedKey); return false; }
    await credits(env.DB).commit(id);
    await generationStorage(env.PORTRAITS).delete(row.inputKey); return false;
  } catch (error) {
    const errorCode = error instanceof Error && /^provider_[a-z_]+$/.test(error.message) ? error.message : `${stage}_error`;
    console.error({ event: "generation_processing_error", generationId: id, stage, errorCode, errorType: error instanceof Error ? error.name : "unknown" });
    await repo.transition(id, "processing", { errorCode }, { leaseToken: token });
    throw error;
  } finally {
    await repo.transition(id, "processing", { leaseToken: null, leaseUntil: null }, { leaseToken: token });
  }
}

async function maintainGenerations(env: GenerationEnv) {
  const repo = generationRepository(env.DB); const retention = generationRetention(repo, generationStorage(env.PORTRAITS)); const timestamp = now(); let cursor = "";
  for (;;) {
    const rows = await repo.listAfter(cursor);
    if (!rows.length) break;
    for (const row of rows) {
      cursor = row.id;
      try {
        if (row.status === "uploading" && row.createdAt < timestamp - 10 * 60000) await repo.transition(row.id, "uploading", { status: "failed", errorCode: "input_upload_timeout", updatedAt: timestamp });
        if (row.status === "completed" || row.status === "expired") await credits(env.DB).commit(row.id);
        if (row.status === "failed") await credits(env.DB).release(row.id);
        if (row.status === "queued" || row.status === "processing" || (row.status === "submitting" && (row.leaseUntil ?? 0) < timestamp)) await generationQueue(env.GENERATION_QUEUE).enqueue(row.id);
        await retention.clean(row, timestamp);
      } catch { console.error({ event: "generation_maintenance_failed", generationId: row.id }); }
    }
  }
  await retention.reconcile(timestamp);
}

/** The Worker and callers share this lifecycle interface; storage and transitions stay internal. */
export function generationLifecycle(env: GenerationEnv) {
  return {
    create: (input: Parameters<typeof createGeneration>[1]) => createGeneration(env, input),
    process: (id: string, provider?: PortraitProvider, watermark?: typeof watermarkPortrait) => processGeneration(env, id, provider, watermark),
    maintain: () => maintainGenerations(env),
    async getForUser(id: string, userId: string) {
      const row = await generationRepository(env.DB).get(id);
      if (!row || row.userId !== userId) return null;
      if (row.status === "completed" && row.expiresAt !== null && row.expiresAt <= now()) return { status: "expired" as const, styleId: row.styleId, errorCode: null, expiresAt: row.expiresAt };
      return { status: row.status, styleId: row.styleId, errorCode: row.errorCode, expiresAt: row.expiresAt };
    },
    async getPreviewForUser(id: string, userId: string) {
      const row = await generationRepository(env.DB).get(id);
      if (!row || row.userId !== userId || row.status !== "completed" || !row.watermarkedKey || row.expiresAt === null || row.expiresAt <= now()) return null;
      return generationStorage(env.PORTRAITS).get(row.watermarkedKey);
    },
    async handleQueue(batch: MessageBatch<{ id: string }>, provider?: PortraitProvider, watermark?: typeof watermarkPortrait) {
      for (const message of batch.messages) {
        try {
          const pending = await processGeneration(env, message.body.id, provider, watermark);
          if (pending) await generationQueue(env.GENERATION_QUEUE).enqueue(message.body.id, 10);
          message.ack();
        }
        catch { message.retry({ delaySeconds: 60 }); }
      }
    },
  };
}
