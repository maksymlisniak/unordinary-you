import type { D1Database, R2Bucket, Queue, MessageBatch, ImagesBinding } from "@cloudflare/workers-types";
import { credits } from "../credits";
import { generationRepository } from "./repository";
import { generationStorage, generationQueue, portraitInputKey } from "./storage";
import { generationRetention, PROCESSING_TIMEOUT_MS, PROCESSING_LEASE_MS } from "./retention";
import { createPortraitProvider, ProviderRejectedError, type PortraitProvider, type ProviderEnv } from "../providers";
import { selectedPortraitModel } from "./config";
import { falDailyLimit, reserveFalSubmission } from "./quota";
import { prepareReferenceImage } from "../image-processing/reference";
import { watermarkPortrait } from "../watermark";
import { getPortraitModel } from "../providers";
import { generationCostsFromEnv, type GenerationCostEnv } from "../credits/config";
import { composePortraitPrompt, loadPromptRegistry } from "../prompts/registry";

export type GenerationEnv = ProviderEnv & GenerationCostEnv & { DB: D1Database; PORTRAITS: R2Bucket; STORIES?: R2Bucket; GENERATION_QUEUE: Queue<{ id: string }>; PORTRAIT_MODEL_ID?: string; FAL_DAILY_LIMIT?: string; MONTHLY_CREDITS?: string; IMAGES: ImagesBinding };
const now = () => Date.now();
const knownSubmissionFailure = (errorCode: string | null) =>
  errorCode === "paid_generation_disabled" || errorCode === "fal_daily_limit_reached" || /^provider_rejected_\d+$/.test(errorCode ?? "");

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
  const prompt = composePortraitPrompt(await loadPromptRegistry(env.STORIES), style.slug);
  const portraitCost = generationCostsFromEnv(env).portrait;
  const id = crypto.randomUUID(); const inputKey = portraitInputKey(id); const timestamp = now();
  try {
    await repo.insert({ id, userId: input.userId, idempotencyKey: key, styleId: input.styleId, modelId: model.id, status: "uploading", inputKey, inputType: model.inputImage.format, createdAt: timestamp, updatedAt: timestamp });
  } catch (error) {
    const duplicate = await repo.findByKey(key);
    if (duplicate?.errorCode === "insufficient_credits") throw new Error("insufficient_credits");
    if (duplicate) return duplicate.id;
    throw error;
  }
  try {
    if (await credits(env.DB, env.MONTHLY_CREDITS).reserveForPortrait(input.userId, id, timestamp, portraitCost) === "insufficient") {
      await repo.finish(id, "uploading", { status: "failed", errorCode: "insufficient_credits", updatedAt: now() });
      throw new Error("insufficient_credits");
    }
    const prepared = await prepareReferenceImage(env.IMAGES, input.image, model.inputImage);
    await generationStorage(env.PORTRAITS).put(inputKey, prepared.image, prepared.contentType, { prompt });
    const updated = await repo.transition(id, "uploading", { status: "queued", updatedAt: now() });
    if (!updated) { await generationStorage(env.PORTRAITS).delete(inputKey); throw new Error("upload_expired"); }
  } catch (error) {
    await repo.finish(id, "uploading", { status: "failed", errorCode: "input_upload_failed", updatedAt: now() });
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
    await repo.reconcileCredits(id, row.status);
    await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "failed") {
    await repo.reconcileCredits(id, row.status);
    await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "uploading" || row.status === "unknown") return false;
  if (row.status === "submitting") {
    if (knownSubmissionFailure(row.errorCode)) {
      if (await repo.finish(id, "submitting", { status: "failed", errorCode: row.errorCode, updatedAt: timestamp })) {
        await generationStorage(env.PORTRAITS).delete(row.inputKey);
      }
      return false;
    }
    if ((row.leaseUntil ?? 0) > timestamp) return true;
    const updated = await repo.transition(id, "submitting", { status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: timestamp }, { leaseExpiredBefore: timestamp, expectedErrorCode: row.errorCode });
    if (updated) await generationStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "queued" && getPortraitModel(row.modelId).provider === "fal" && falDailyLimit(env.FAL_DAILY_LIMIT) === 0) {
    const changed = await repo.finish(id, "queued", { status: "failed", errorCode: "paid_generation_disabled", updatedAt: timestamp });
    if (changed) { await generationStorage(env.PORTRAITS).delete(row.inputKey); }
    return false;
  }
  provider ??= createPortraitProvider(row.modelId, env);
  if (row.status === "queued") {
    const model = getPortraitModel(row.modelId);
    const limit = model.provider === "fal" ? falDailyLimit(env.FAL_DAILY_LIMIT) : null;
    const object = await generationStorage(env.PORTRAITS).get(row.inputKey);
    let prompt: string | undefined;
    if (row.inputKey === portraitInputKey(id)) prompt = object?.customMetadata?.prompt;
    else if (row.inputKey === `input/${id}`) prompt = (await repo.getStyle(row.styleId))?.prompt;
    // Load the input before claiming submission so an R2 read failure can be retried safely.
    const image = object && prompt?.trim() ? await object.arrayBuffer() : undefined;
    if (!image || !prompt) {
      const changed = await repo.finish(id, "queued", { status: "failed", errorCode: "missing_input", updatedAt: now() });
      if (changed) await generationStorage(env.PORTRAITS).delete(row.inputKey);
      return false;
    }
    const claimed = await repo.transition(id, "queued", { status: "submitting", leaseUntil: now() + PROCESSING_LEASE_MS, updatedAt: now() });
    if (!claimed) return false;
    async function failSubmission(errorCode: string) {
      // Keep the known outcome visible to redelivery until the terminal batch commits.
      const recorded = await repo.transition(id, "submitting", { errorCode });
      return recorded && await repo.finish(id, "submitting", { status: "failed", errorCode, updatedAt: now() });
    }
    if (limit !== null && !(await reserveFalSubmission(env.DB, limit, now()))) {
      const changed = await failSubmission(limit === 0 ? "paid_generation_disabled" : "fal_daily_limit_reached");
      if (changed) await generationStorage(env.PORTRAITS).delete(row.inputKey);
      return false;
    }
    let requestId: string;
    try { requestId = await provider.submit({ prompt, image, contentType: row.inputType }); }
    catch (error) {
      const rejected = error instanceof ProviderRejectedError;
      const changed = rejected
        ? await failSubmission(`provider_rejected_${error.status}`)
        : await repo.transition(id, "submitting", { status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: now() });
      if (changed) await generationStorage(env.PORTRAITS).delete(row.inputKey);
      return false;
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
    if (timestamp - row.createdAt > PROCESSING_TIMEOUT_MS) {
      const changed = await repo.finish(id, "processing", { status: "failed", errorCode: "processing_timeout", leaseToken: null, leaseUntil: null, updatedAt: now() }, { leaseToken: token });
      if (changed) { await generationStorage(env.PORTRAITS).delete(row.inputKey); } return false;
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
    const completed = await repo.finish(id, "processing", { status: "completed", errorCode: null, outputKey, watermarkedKey, expiresAt: null, leaseToken: null, leaseUntil: null, updatedAt: completedAt }, { leaseToken: token });
    if (!completed) { await generationStorage(env.PORTRAITS).delete(outputKey); await generationStorage(env.PORTRAITS).delete(watermarkedKey); return false; }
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
        if (row.status === "uploading" && row.createdAt < timestamp - 10 * 60000) await repo.finish(row.id, "uploading", { status: "failed", errorCode: "input_upload_timeout", updatedAt: timestamp });
        await repo.reconcileCredits(row.id, row.status);
        if (row.status === "queued" || row.status === "processing" || (row.status === "submitting" && ((row.leaseUntil ?? 0) < timestamp || knownSubmissionFailure(row.errorCode)))) await generationQueue(env.GENERATION_QUEUE).enqueue(row.id);
        await retention.clean(row);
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
      return { status: row.status, styleId: row.styleId, errorCode: row.errorCode, expiresAt: null };
    },
    async getPreviewForUser(id: string, userId: string) {
      const row = await generationRepository(env.DB).get(id);
      if (!row || row.userId !== userId || row.status !== "completed" || !row.watermarkedKey) return null;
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

export type PortraitLifecycle = ReturnType<typeof generationLifecycle>;
