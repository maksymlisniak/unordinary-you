import type { D1Database, R2Bucket, Queue, MessageBatch, ImagesBinding } from "@cloudflare/workers-types";
import { credits } from "../credits";
import { portraitRepository } from "./repository";
import { portraitStorage, portraitQueue, portraitInputKey } from "./storage";
import { portraitRetention, PROCESSING_TIMEOUT_MS, PROCESSING_LEASE_MS } from "./retention";
import { createProviders, ProviderError, type ProviderEnv, type Providers, type Submission } from "../providers";
import { errorFields, logFailure, logMilestone } from "../log";
import { getPortraitModel, selectedPortraitModel } from "./config";
import { limits, type LimitsEnv } from "../limits";
import { prepareReferenceImage } from "../image-processing/reference";
import { watermarkPortrait } from "../watermark";
import { generationCostsFromEnv, type GenerationCostEnv } from "../credits/config";
import { composePortraitPrompt, loadPromptRegistry } from "../prompts/registry";

export type PortraitEnv = ProviderEnv & GenerationCostEnv & LimitsEnv & { DB: D1Database; PORTRAITS: R2Bucket; STORIES?: R2Bucket; GENERATION_QUEUE: Queue<{ id: string }>; PORTRAIT_MODEL_ID?: string; MONTHLY_CREDITS?: string; IMAGES: ImagesBinding };
type ImageChannel = Providers["image"];
const now = () => Date.now();
const knownSubmissionFailure = (errorCode: string | null) =>
  errorCode === "paid_generation_disabled" || errorCode === "fal_daily_limit_reached" || /^provider_rejected_\d+$/.test(errorCode ?? "");

/** Only for a state change that succeeded: a worker that lost its lease does not report the end. */
const logFailed = (generationId: string, stage: string, errorCode: string | null) => logFailure("generation_failed", { generationId, stage, errorCode });

/** Internal entry point. The caller must authenticate and supply an application-level unique key. */
async function createGeneration(env: PortraitEnv, input: { userId: string; idempotencyKey: string; styleId: number; image: ArrayBuffer; contentType: string }) {
  if (!input.userId || !input.idempotencyKey || input.idempotencyKey.length > 200 || !["image/png", "image/jpeg", "image/webp"].includes(input.contentType) || !input.image.byteLength || input.image.byteLength > 15 * 1024 * 1024) throw new Error("invalid_input");
  const model = selectedPortraitModel(env.PORTRAIT_MODEL_ID);
  if (limits(env).daily === 0) throw new Error("paid_generation_disabled");
  const repo = portraitRepository(env.DB);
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
    // Expected when another request with the same key was faster.
    const duplicate = await repo.findByKey(key);
    if (duplicate?.errorCode === "insufficient_credits") throw new Error("insufficient_credits");
    if (duplicate) return duplicate.id;
    throw error;
  }
  try {
    if (await credits(env.DB, env.MONTHLY_CREDITS).reserve({
      userId: input.userId, reservationId: id, amount: portraitCost, timestamp, guard: repo.uploadingCondition(id, input.userId),
    }) === "insufficient") {
      await repo.finish(id, "uploading", { status: "failed", errorCode: "insufficient_credits", updatedAt: now() });
      throw new Error("insufficient_credits");
    }
    const prepared = await prepareReferenceImage(env.IMAGES, input.image, model.inputImage);
    await portraitStorage(env.PORTRAITS).put(inputKey, prepared.image, prepared.contentType, { prompt });
    const updated = await repo.transition(id, "uploading", { status: "queued", updatedAt: now() });
    if (!updated) { await portraitStorage(env.PORTRAITS).delete(inputKey); throw new Error("upload_expired"); }
  } catch (error) {
    if (await repo.finish(id, "uploading", { status: "failed", errorCode: "input_upload_failed", updatedAt: now() })) logFailed(id, "upload", "input_upload_failed");
    throw error;
  }
  try { await portraitQueue(env.GENERATION_QUEUE).enqueue(id); }
  catch (error) { // the scheduled run queues it again
    logFailure("generation_enqueue_failed", { generationId: id, stage: "queue", ...errorFields(error) });
    throw error;
  }
  return id;
}

async function processGeneration(env: PortraitEnv, id: string, channel?: ImageChannel, watermark = watermarkPortrait): Promise<boolean> {
  const repo = portraitRepository(env.DB); const timestamp = now();
  const row = await repo.get(id);
  if (!row) return false;
  if (row.status === "completed" || row.status === "expired") {
    await repo.reconcileCredits(id, row.status);
    await portraitStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "failed") {
    await repo.reconcileCredits(id, row.status);
    await portraitStorage(env.PORTRAITS).delete(row.inputKey);
    return false;
  }
  if (row.status === "uploading" || row.status === "unknown") return false;
  if (row.status === "submitting") {
    if (knownSubmissionFailure(row.errorCode)) {
      if (await repo.finish(id, "submitting", { status: "failed", errorCode: row.errorCode, updatedAt: timestamp })) {
        logFailed(id, "submission", row.errorCode);
        await portraitStorage(env.PORTRAITS).delete(row.inputKey);
      }
      return false;
    }
    if ((row.leaseUntil ?? 0) > timestamp) return true;
    const updated = await repo.transition(id, "submitting", { status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: timestamp }, { leaseExpiredBefore: timestamp, expectedErrorCode: row.errorCode });
    if (updated) {
      logFailure("generation_unknown", { generationId: id, stage: "submission", errorCode: "submission_outcome_unknown" });
      await portraitStorage(env.PORTRAITS).delete(row.inputKey);
    }
    return false;
  }
  // Read before claiming, so a malformed limit throws while the job is still queued.
  if (row.status === "queued" && limits(env).daily === 0) {
    const changed = await repo.finish(id, "queued", { status: "failed", errorCode: "paid_generation_disabled", updatedAt: timestamp });
    if (changed) {
      logFailed(id, "submission", "paid_generation_disabled");
      await portraitStorage(env.PORTRAITS).delete(row.inputKey);
    }
    return false;
  }
  const preset = getPortraitModel(row.modelId);
  const providers = createProviders(env);
  if (!channel && !providers.isConfigured(preset.model)) throw new Error("fal_key_not_configured");
  const images = channel ?? providers.image;
  if (row.status === "queued") {
    const object = await portraitStorage(env.PORTRAITS).get(row.inputKey);
    let prompt: string | undefined;
    if (row.inputKey === portraitInputKey(id)) prompt = object?.customMetadata?.prompt;
    else if (row.inputKey === `input/${id}`) prompt = (await repo.getStyle(row.styleId))?.prompt;
    // Load the input before claiming submission so an R2 read failure can be retried safely.
    const image = object && prompt?.trim() ? await object.arrayBuffer() : undefined;
    if (!image || !prompt) {
      const changed = await repo.finish(id, "queued", { status: "failed", errorCode: "missing_input", updatedAt: now() });
      if (changed) {
        logFailed(id, "submission", "missing_input");
        await portraitStorage(env.PORTRAITS).delete(row.inputKey);
      }
      return false;
    }
    const claimed = await repo.transition(id, "queued", { status: "submitting", leaseUntil: now() + PROCESSING_LEASE_MS, updatedAt: now() });
    if (!claimed) return false;
    async function failSubmission(errorCode: string) {
      // Keep the known outcome visible to redelivery until the terminal batch commits.
      const recorded = await repo.transition(id, "submitting", { errorCode });
      return recorded && await repo.finish(id, "submitting", { status: "failed", errorCode, updatedAt: now() });
    }
    const reservation = await limits(env).reserve(now());
    if (reservation !== "reserved") {
      const errorCode = reservation === "disabled" ? "paid_generation_disabled" : "fal_daily_limit_reached";
      if (await failSubmission(errorCode)) {
        logFailed(id, "submission", errorCode);
        await portraitStorage(env.PORTRAITS).delete(row.inputKey);
      }
      return false;
    }
    let submission: Submission;
    try {
      submission = await images.submit(preset.model, {
        prompt, references: [`data:${row.inputType};base64,${new Uint8Array(image).toBase64()}`],
        size: preset.outputSize, quality: preset.quality, format: preset.outputFormat,
      });
    }
    // An unexpected error may come after the request was sent.
    catch (error) { submission = { outcome: "uncertain", code: errorFields(error).errorCode }; }
    if (submission.outcome !== "accepted") {
      const { outcome, status: httpStatus } = submission;
      const errorCode = submission.outcome === "rejected" ? `provider_rejected_${submission.status}` : submission.code;
      logFailure("generation_submission_failed", { generationId: id, stage: "submission", outcome, errorCode, httpStatus });
      const changed = outcome === "rejected"
        ? await failSubmission(errorCode)
        : await repo.transition(id, "submitting", { status: "unknown", errorCode: "submission_outcome_unknown", updatedAt: now() });
      if (changed) await portraitStorage(env.PORTRAITS).delete(row.inputKey);
      return false;
    }
    // Before the ID is saved, so a paid request can still be found when that fails.
    logMilestone("generation_submission_accepted", { generationId: id, stage: "submission", model: preset.model, requestId: submission.requestId });
    const saved = await repo.transition(id, "submitting", { status: "processing", providerRequestId: submission.requestId, leaseUntil: null, updatedAt: now() });
    if (!saved) logFailure("generation_lease_lost", { generationId: id, stage: "submission" });
    return true;
  }
  if (row.status !== "processing" || !row.providerRequestId) {
    logFailure("generation_processing_error", { generationId: id, stage: "provider_result", errorCode: "provider_request_id_missing" });
    return false;
  }
  const token = crypto.randomUUID();
  const claimed = await repo.transition(id, "processing", { leaseToken: token, leaseUntil: timestamp + PROCESSING_LEASE_MS, updatedAt: timestamp }, { leaseAvailableBefore: timestamp });
  if (!claimed) return false;
  let stage: "provider_result" | "watermark" | "output_storage" = "provider_result";
  try {
    if (timestamp - row.createdAt > PROCESSING_TIMEOUT_MS) {
      const changed = await repo.finish(id, "processing", { status: "failed", errorCode: "processing_timeout", leaseToken: null, leaseUntil: null, updatedAt: now() }, { leaseToken: token });
      if (changed) {
        logFailed(id, stage, "processing_timeout");
        await portraitStorage(env.PORTRAITS).delete(row.inputKey);
      }
      return false;
    }
    const saved = row.providerRequestId;
    // Only the request ID is saved today; a full ref comes from a later version.
    const result = await images.result(saved.startsWith("{") ? saved : providers.legacyRef(preset.model, saved));
    if (result.state === "pending") return true;
    if (result.state === "failed") throw new ProviderError(result.code); // retried until the processing timeout
    if (result.warning) logFailure("generation_provider_request_error", { generationId: id, stage, providerErrorType: result.warning });
    const { data: image, contentType } = result.value;
    stage = "watermark";
    const preview = await watermark(env.IMAGES, image);
    stage = "output_storage";
    const outputKey = `output/${id}/${token}/original`;
    const watermarkedKey = `output/${id}/${token}/watermarked`;
    await portraitStorage(env.PORTRAITS).put(outputKey, image, contentType ?? "image/webp");
    await portraitStorage(env.PORTRAITS).put(watermarkedKey, preview, "image/webp");
    const completedAt = now();
    const completed = await repo.finish(id, "processing", { status: "completed", errorCode: null, outputKey, watermarkedKey, expiresAt: null, leaseToken: null, leaseUntil: null, updatedAt: completedAt }, { leaseToken: token });
    if (!completed) {
      logFailure("generation_lease_lost", { generationId: id, stage });
      await portraitStorage(env.PORTRAITS).delete(outputKey); await portraitStorage(env.PORTRAITS).delete(watermarkedKey); return false;
    }
    logMilestone("generation_completed", { generationId: id, stage });
    await portraitStorage(env.PORTRAITS).delete(row.inputKey); return false;
  } catch (error) {
    const errorCode = error instanceof Error && /^provider_[a-z_]+$/.test(error.message) ? error.message : `${stage}_error`;
    // The warning is the provider's machine code for a request that failed.
    logFailure("generation_processing_error", { generationId: id, stage, ...errorFields(error), errorCode, providerErrorType: error instanceof ProviderError ? error.warning : undefined });
    await repo.transition(id, "processing", { errorCode }, { leaseToken: token });
    throw error;
  } finally {
    await repo.transition(id, "processing", { leaseToken: null, leaseUntil: null }, { leaseToken: token });
  }
}

async function maintainGenerations(env: PortraitEnv) {
  const repo = portraitRepository(env.DB); const retention = portraitRetention(repo, portraitStorage(env.PORTRAITS)); const timestamp = now(); let cursor = "";
  for (;;) {
    const rows = await repo.listAfter(cursor);
    if (!rows.length) break;
    for (const row of rows) {
      cursor = row.id;
      try {
        if (row.status === "uploading" && row.createdAt < timestamp - 10 * 60000
          && await repo.finish(row.id, "uploading", { status: "failed", errorCode: "input_upload_timeout", updatedAt: timestamp })) logFailed(row.id, "upload", "input_upload_timeout");
        await repo.reconcileCredits(row.id, row.status);
        if (row.status === "queued" || row.status === "processing" || (row.status === "submitting" && ((row.leaseUntil ?? 0) < timestamp || knownSubmissionFailure(row.errorCode)))) await portraitQueue(env.GENERATION_QUEUE).enqueue(row.id);
        await retention.clean(row);
      } catch (error) { logFailure("generation_maintenance_failed", { generationId: row.id, stage: "maintenance", ...errorFields(error) }); }
    }
  }
  await retention.reconcile(timestamp);
}

/** The Worker and callers share this lifecycle interface; storage and transitions stay internal. */
export function portraitLifecycle(env: PortraitEnv) {
  return {
    create: (input: Parameters<typeof createGeneration>[1]) => createGeneration(env, input),
    process: (id: string, channel?: ImageChannel, watermark?: typeof watermarkPortrait) => processGeneration(env, id, channel, watermark),
    maintain: () => maintainGenerations(env),
    async getForUser(id: string, userId: string) {
      const row = await portraitRepository(env.DB).get(id);
      if (!row || row.userId !== userId) return null;
      return { status: row.status, styleId: row.styleId, errorCode: row.errorCode, expiresAt: null };
    },
    async getPreviewForUser(id: string, userId: string) {
      const row = await portraitRepository(env.DB).get(id);
      if (!row || row.userId !== userId || row.status !== "completed" || !row.watermarkedKey) return null;
      const image = await portraitStorage(env.PORTRAITS).get(row.watermarkedKey);
      if (!image) logFailure("generation_artifact_missing", { generationId: id, stage: "read", artifact: "watermarked" });
      return image;
    },
    async handleQueue(batch: MessageBatch<{ id: string }>, channel?: ImageChannel, watermark?: typeof watermarkPortrait) {
      for (const message of batch.messages) {
        try {
          const pending = await processGeneration(env, message.body.id, channel, watermark);
          if (pending) await portraitQueue(env.GENERATION_QUEUE).enqueue(message.body.id, 10);
          message.ack();
        }
        catch (error) {
          logFailure("generation_queue_retry", { generationId: message.body.id, stage: "queue", attempt: message.attempts, ...errorFields(error) });
          message.retry({ delaySeconds: 60 });
        }
      }
    },
  };
}

export type PortraitLifecycle = ReturnType<typeof portraitLifecycle>;
