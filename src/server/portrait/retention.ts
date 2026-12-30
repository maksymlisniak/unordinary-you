import type { portraitGenerations } from "../db/schema";
import { errorFields, logFailure, requestJobId } from "../log";
import type { PortraitRepository } from "./repository";
import type { portraitStorage } from "./storage";

/** Finished portraits are kept until the owner deletes them or their account. This bounds processing and orphan cleanup only. */
export const PROCESSING_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const PROCESSING_LEASE_MS = 2 * 60 * 1000;
const TERMINAL_STATUSES = new Set(["completed", "failed", "unknown", "expired"]);
const INPUT_STATUSES = new Set(["uploading", "queued", "submitting", "processing"]);

type Generation = typeof portraitGenerations.$inferSelect;
type Repository = Pick<PortraitRepository, "get">;
type Storage = Pick<ReturnType<typeof portraitStorage>, "delete" | "list">;

/** Owns retention policy and cleanup of objects referenced by generation records. */
export function portraitRetention(repo: Repository, storage: Storage) {
  return {
    /** Deletes the uploaded photo once processing has ended. Finished outputs never expire; legacy `expired` rows stay as they are. */
    async clean(row: Generation) {
      if (TERMINAL_STATUSES.has(row.status)) await storage.delete(row.inputKey);
    },
    async reconcile(timestamp: number) {
      for (const prefix of ["input/", "output/"]) {
        let cursor: string | undefined;
        do {
          const page = await storage.list(prefix, cursor);
          for (const object of page.objects) {
            if (object.uploaded.getTime() > timestamp - PROCESSING_TIMEOUT_MS - PROCESSING_LEASE_MS) continue;
            const id = object.key.split("/")[1];
            try {
              const row = await repo.get(id);
              const referenced = prefix === "input/"
                ? row && INPUT_STATUSES.has(row.status)
                : row?.status === "completed" && (row.outputKey === object.key || row.watermarkedKey === object.key);
              if (!referenced) await storage.delete(object.key);
            } catch (error) { logFailure("generation_orphan_cleanup_failed", { generationId: requestJobId(id), stage: "maintenance", ...errorFields(error) }); }
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
      }
    },
  };
}
