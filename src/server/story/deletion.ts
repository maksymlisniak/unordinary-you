import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { deletePrefix } from "../delete-prefix";
import { storyRepository } from "./repository";

export type StoryDeletionEnv = { DB: D1Database; STORIES?: R2Bucket };

const STORY_DONE = ["ready", "failed", "unknown"];

async function removeStoryObjects(bucket: R2Bucket | undefined, id: string) {
  if (!bucket) throw new Error("story_storage_unavailable");
  await deletePrefix(bucket, `stories/${id}/`);
}

/** Owner-only. Stories still being made are refused (409) so a lease, submission or credit settlement is never cut off midway. */
export async function remove(env: StoryDeletionEnv, userId: string, id: string): Promise<"deleted" | "not_found" | "in_progress"> {
  const repo = storyRepository(env.DB);
  const status = await repo.ownedStatus(id, userId);
  if (status === undefined) return "not_found";
  if (!STORY_DONE.includes(status)) return "in_progress";
  await removeStoryObjects(env.STORIES, id);
  await repo.removeOwned(id, userId);
  return "deleted";
}

/** Removes up to `limit` of a deleted account's stories, objects first. `activeIds` were still being made: sweep them later. */
export async function purgeBatch(env: StoryDeletionEnv, userId: string, limit: number): Promise<{ count: number; activeIds: string[] }> {
  const repo = storyRepository(env.DB), activeIds: string[] = [];
  const stories = await repo.ownedBatch(userId, limit);
  for (const row of stories) {
    await removeStoryObjects(env.STORIES, row.id);
    await repo.removeOwned(row.id, userId);
    if (!STORY_DONE.includes(row.status)) activeIds.push(row.id);
  }
  return { count: stories.length, activeIds };
}

/** Deletes what a late worker wrote for stories whose rows are already gone. */
export async function sweep(env: StoryDeletionEnv, ids: string[]): Promise<void> {
  for (const id of ids) await removeStoryObjects(env.STORIES, id);
}
