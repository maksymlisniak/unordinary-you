import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { withD1Errors } from "../db/db";
import { deletePrefix } from "../delete-prefix";
import { portraitRepository } from "./repository";
import { portraitInputKey } from "./storage";

export type PortraitDeletionEnv = { DB: D1Database; PORTRAITS?: R2Bucket };

const PORTRAIT_ACTIVE = ["uploading", "queued", "submitting", "processing"];

async function removePortraitObjects(bucket: R2Bucket | undefined, row: { id: string; inputKey: string; outputKey: string | null; watermarkedKey: string | null }) {
  if (!bucket) throw new Error("portrait_storage_unavailable");
  const keys = [row.inputKey, row.outputKey, row.watermarkedKey].filter((key): key is string => Boolean(key));
  await bucket.delete(keys);
  await deletePrefix(bucket, `output/${row.id}/`);
}

/** Owner-only. In-progress portraits are refused (409) so a lease, fal submission or credit settlement is never cut off midway. */
export async function remove(env: PortraitDeletionEnv, userId: string, id: string): Promise<"deleted" | "not_found" | "in_progress"> {
  const repo = portraitRepository(env.DB);
  const row = await withD1Errors(repo.get(id));
  if (!row || row.userId !== userId) return "not_found";
  if (PORTRAIT_ACTIVE.includes(row.status)) return "in_progress";
  await repo.reconcileCredits(id, row.status);
  await removePortraitObjects(env.PORTRAITS, row);
  await repo.removeOwned(id, userId);
  return "deleted";
}

/** Removes up to `limit` of a deleted account's portraits, objects first. `activeIds` were still processing: sweep them later. */
export async function purgeBatch(env: PortraitDeletionEnv, userId: string, limit: number): Promise<{ count: number; activeIds: string[] }> {
  const repo = portraitRepository(env.DB), activeIds: string[] = [];
  const portraits = await repo.ownedBatch(userId, limit);
  for (const row of portraits) {
    await removePortraitObjects(env.PORTRAITS, row);
    await repo.removeOwned(row.id, userId);
    if (PORTRAIT_ACTIVE.includes(row.status)) activeIds.push(row.id);
  }
  return { count: portraits.length, activeIds };
}

/** Deletes what a late worker wrote for portraits whose rows are already gone. Without storage it stops quietly. */
export async function sweep(env: PortraitDeletionEnv, ids: string[]): Promise<void> {
  for (const id of ids) { if (!env.PORTRAITS) break; await env.PORTRAITS.delete([`input/${id}`, portraitInputKey(id)]); await deletePrefix(env.PORTRAITS, `output/${id}/`); }
}
