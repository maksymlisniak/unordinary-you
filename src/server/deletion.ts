import { generationRepository } from "./generation/repository";
import type { D1Database, Queue, R2Bucket } from "@cloudflare/workers-types";
import { portraitInputKey } from "./generation/storage";

/**
 * Deleting creations: one item at a time by its owner, or everything after the account is deleted.
 * Credits already committed for a deleted item stay spent (the ledger row is kept); account purge removes the ledger.
 */
export type DeletionEnv = { DB: D1Database; PORTRAITS?: R2Bucket; STORIES?: R2Bucket; GENERATION_QUEUE?: Queue<PurgeMessage> };
export type PurgeMessage = { id: string; kind: "purge"; sweep?: { portraits: string[]; stories: string[] } };
export type DeleteResult = "deleted" | "not_found" | "in_progress";

const PORTRAIT_ACTIVE = ["uploading", "queued", "submitting", "processing"];
const STORY_DONE = ["ready", "failed", "unknown"];
/** Items per purge run; more are handled by a queued follow-up so one request stays within Worker limits. */
export const PURGE_BATCH = 25;
/** Delay before re-sweeping storage of items that were still processing when the account was purged. */
const SWEEP_DELAY_SECONDS = 15 * 60;

/** Deletes every object under `prefix`, a page (≤1000 keys) at a time. */
export async function deletePrefix(bucket: R2Bucket, prefix: string) {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length) await bucket.delete(page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function removePortraitObjects(bucket: R2Bucket | undefined, row: { id: string; inputKey: string; outputKey: string | null; watermarkedKey: string | null }) {
  if (!bucket) throw new Error("portrait_storage_unavailable");
  const keys = [row.inputKey, row.outputKey, row.watermarkedKey].filter((key): key is string => Boolean(key));
  await bucket.delete(keys);
  await deletePrefix(bucket, `output/${row.id}/`);
}
async function removeStoryObjects(bucket: R2Bucket | undefined, id: string) {
  if (!bucket) throw new Error("story_storage_unavailable");
  await deletePrefix(bucket, `stories/${id}/`);
}

type PortraitRow = { id: string; userId: string; status: string; inputKey: string; outputKey: string | null; watermarkedKey: string | null };
const portraitColumns = "id, user_id AS userId, status, input_key AS inputKey, output_key AS outputKey, watermarked_key AS watermarkedKey";

/** Owner-only. In-progress portraits are refused (409) so a lease, fal submission or credit settlement is never cut off midway. */
export async function deletePortrait(env: DeletionEnv, userId: string, id: string): Promise<DeleteResult> {
  const row = await env.DB.prepare(`SELECT ${portraitColumns} FROM portrait_generations WHERE id = ?`).bind(id).first<PortraitRow>();
  if (!row || row.userId !== userId) return "not_found";
  if (PORTRAIT_ACTIVE.includes(row.status)) return "in_progress";
  await generationRepository(env.DB).reconcileCredits(id, row.status);
  await removePortraitObjects(env.PORTRAITS, row);
  await env.DB.prepare("DELETE FROM portrait_generations WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return "deleted";
}

/** Owner-only. Stories still being made are refused (409) for the same reason as portraits. */
export async function deleteStory(env: DeletionEnv, userId: string, id: string): Promise<DeleteResult> {
  const row = await env.DB.prepare("SELECT status FROM story_jobs WHERE id = ? AND user_id = ?").bind(id, userId).first<{ status: string }>();
  if (!row) return "not_found";
  if (!STORY_DONE.includes(row.status)) return "in_progress";
  await removeStoryObjects(env.STORIES, id);
  await env.DB.prepare("DELETE FROM story_jobs WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return "deleted";
}

/**
 * Removes up to PURGE_BATCH of a deleted account's portraits and stories (objects first, then rows), and its credit ledger once
 * nothing is left. Returns whether more remain. Items still processing are deleted too; their ids are swept again later in
 * case a worker that already held them writes another object. Safe to repeat.
 */
export async function purgeUserBatch(env: DeletionEnv, userId: string) {
  const sweep = { portraits: [] as string[], stories: [] as string[] };
  const portraits = (await env.DB.prepare(`SELECT ${portraitColumns} FROM portrait_generations WHERE user_id = ? LIMIT ?`).bind(userId, PURGE_BATCH).all<PortraitRow>()).results;
  for (const row of portraits) {
    await removePortraitObjects(env.PORTRAITS, row);
    await env.DB.prepare("DELETE FROM portrait_generations WHERE id = ? AND user_id = ?").bind(row.id, userId).run();
    if (PORTRAIT_ACTIVE.includes(row.status)) sweep.portraits.push(row.id);
  }
  const stories = (await env.DB.prepare("SELECT id, status FROM story_jobs WHERE user_id = ? LIMIT ?").bind(userId, PURGE_BATCH).all<{ id: string; status: string }>()).results;
  for (const row of stories) {
    await removeStoryObjects(env.STORIES, row.id);
    await env.DB.prepare("DELETE FROM story_jobs WHERE id = ? AND user_id = ?").bind(row.id, userId).run();
    if (!STORY_DONE.includes(row.status)) sweep.stories.push(row.id);
  }
  const more = portraits.length === PURGE_BATCH || stories.length === PURGE_BATCH;
  if (!more) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM credit_reservations WHERE user_id = ?").bind(userId),
      env.DB.prepare("DELETE FROM credit_periods WHERE user_id = ?").bind(userId),
    ]);
  }
  return { more, sweep };
}

/** Runs one purge batch and queues a follow-up for the rest and a delayed storage sweep for items that were in progress. */
export async function purgeUser(env: DeletionEnv, userId: string) {
  const { more, sweep } = await purgeUserBatch(env, userId);
  if ((more || sweep.portraits.length || sweep.stories.length) && !env.GENERATION_QUEUE) throw new Error("purge_queue_unavailable");
  if (sweep.portraits.length || sweep.stories.length) await env.GENERATION_QUEUE!.send({ id: userId, kind: "purge", sweep }, { delaySeconds: SWEEP_DELAY_SECONDS });
  if (more) await env.GENERATION_QUEUE!.send({ id: userId, kind: "purge" });
  return { more };
}

/** Queue handler for purge messages: a follow-up batch, or a storage sweep of ids already removed from D1. */
export async function handlePurgeMessage(env: DeletionEnv, message: PurgeMessage) {
  if (message.sweep) {
    for (const id of message.sweep.portraits) { if (!env.PORTRAITS) break; await env.PORTRAITS.delete([`input/${id}`, portraitInputKey(id)]); await deletePrefix(env.PORTRAITS, `output/${id}/`); }
    for (const id of message.sweep.stories) await removeStoryObjects(env.STORIES, id);
    // Rows a racing request may have re-created are removed by a regular batch.
  }
  await purgeUser(env, message.id);
}
