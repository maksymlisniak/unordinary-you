import type { D1Database, Queue, R2Bucket } from "@cloudflare/workers-types";
import { credits } from "./credits";
import { getDb, withD1Errors } from "./db/db";
import * as portrait from "./portrait/deletion";
import * as story from "./story/deletion";

/**
 * Deleting everything after an account is deleted. `portrait/` and `story/` delete their own items, also one at a time by the owner.
 * Credits already committed for a deleted item stay spent (the ledger row is kept); account purge removes the ledger.
 */
export type DeletionEnv = { DB: D1Database; PORTRAITS?: R2Bucket; STORIES?: R2Bucket; GENERATION_QUEUE?: Queue<PurgeMessage> };
export type PurgeMessage = { id: string; kind: "purge"; sweep?: { portraits: string[]; stories: string[] } };

/** Items per purge run; more are handled by a queued follow-up so one request stays within Worker limits. */
export const PURGE_BATCH = 25;
/** Delay before re-sweeping storage of items that were still processing when the account was purged. */
const SWEEP_DELAY_SECONDS = 15 * 60;

/**
 * Removes up to PURGE_BATCH of a deleted account's portraits and stories (objects first, then rows), and its credit ledger once
 * nothing is left. Returns whether more remain. Items still processing are deleted too; their ids are swept again later in
 * case a worker that already held them writes another object. Safe to repeat.
 */
export async function purgeUserBatch(env: DeletionEnv, userId: string) {
  const portraits = await portrait.purgeBatch(env, userId, PURGE_BATCH);
  const stories = await story.purgeBatch(env, userId, PURGE_BATCH);
  const sweep = { portraits: portraits.activeIds, stories: stories.activeIds };
  const more = portraits.count === PURGE_BATCH || stories.count === PURGE_BATCH;
  if (!more) {
    await withD1Errors(getDb(env.DB).batch(credits(env.DB).purgeStatements(userId)));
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
    await portrait.sweep(env, message.sweep.portraits);
    await story.sweep(env, message.sweep.stories);
    // Rows a racing request may have re-created are removed by a regular batch.
  }
  await purgeUser(env, message.id);
}
