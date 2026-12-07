import type { portraitGenerations } from "../db/schema";
import type { generationRepository } from "./repository";
import type { generationStorage } from "./storage";

export const OUTPUT_RETENTION_MS = 24 * 60 * 60 * 1000;
export const PROCESSING_LEASE_MS = 2 * 60 * 1000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "unknown", "expired"]);
const INPUT_STATUSES = new Set(["uploading", "queued", "submitting", "processing"]);

type Generation = typeof portraitGenerations.$inferSelect;
type Repository = ReturnType<typeof generationRepository>;
type Storage = ReturnType<typeof generationStorage>;

/** Owns retention policy and cleanup of objects referenced by generation records. */
export function generationRetention(repo: Repository, storage: Storage) {
  return {
    expiresAt(completedAt: number) { return completedAt + OUTPUT_RETENTION_MS; },
    async clean(row: Generation, timestamp: number) {
      if (TERMINAL_STATUSES.has(row.status)) await storage.delete(row.inputKey);
      if (row.status !== "completed" || row.expiresAt === null || row.expiresAt > timestamp) return;
      if (row.outputKey) await storage.delete(row.outputKey);
      if (row.watermarkedKey) await storage.delete(row.watermarkedKey);
      await repo.transition(row.id, "completed", { status: "expired", outputKey: null, watermarkedKey: null, updatedAt: timestamp });
    },
    async reconcile(timestamp: number) {
      for (const prefix of ["input/", "output/"]) {
        let cursor: string | undefined;
        do {
          const page = await storage.list(prefix, cursor);
          for (const object of page.objects) {
            if (object.uploaded.getTime() > timestamp - OUTPUT_RETENTION_MS - PROCESSING_LEASE_MS) continue;
            try {
              const id = object.key.split("/")[1];
              const row = await repo.get(id);
              const referenced = prefix === "input/"
                ? row && INPUT_STATUSES.has(row.status)
                : row?.status === "completed" && (row.outputKey === object.key || row.watermarkedKey === object.key);
              if (!referenced) await storage.delete(object.key);
            } catch { console.error({ event: "generation_orphan_cleanup_failed" }); }
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
      }
    },
  };
}
