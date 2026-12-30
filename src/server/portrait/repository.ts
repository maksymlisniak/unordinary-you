import { and, eq, exists, gt, isNull, lt, or } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import { credits } from "../credits";
import { getDb, withD1Errors } from "../db/db";
import { portraitGenerations, portraitStyles } from "../db/schema";

type Generation = typeof portraitGenerations.$inferSelect;
type NewGeneration = typeof portraitGenerations.$inferInsert;
type Changes = Partial<Omit<NewGeneration, "id">>;

type Guard = { leaseToken?: string; leaseExpiredBefore?: number; leaseAvailableBefore?: number; expectedErrorCode?: string | null };
type TransitionChanges = Omit<Changes, "status"> & { status?: "uploading" | "queued" | "submitting" | "processing" | "unknown" };
type FinalState = "completed" | "failed" | "expired";
type FinalChanges = Omit<Changes, "status"> & { status: FinalState };

function matches(id: string, from: Generation["status"], guard?: Guard) {
  const conditions = [eq(portraitGenerations.id, id), eq(portraitGenerations.status, from)];
  if (guard?.expectedErrorCode !== undefined) conditions.push(guard.expectedErrorCode === null ? isNull(portraitGenerations.errorCode) : eq(portraitGenerations.errorCode, guard.expectedErrorCode));
  if (guard?.leaseToken !== undefined) conditions.push(eq(portraitGenerations.leaseToken, guard.leaseToken));
  if (guard?.leaseExpiredBefore !== undefined) conditions.push(lt(portraitGenerations.leaseUntil, guard.leaseExpiredBefore));
  if (guard?.leaseAvailableBefore !== undefined) conditions.push(or(isNull(portraitGenerations.leaseUntil), lt(portraitGenerations.leaseUntil, guard.leaseAvailableBefore))!);
  return and(...conditions);
}

/** Atomic transitions are conditional on the observed state and, for leased work, ownership. */
export function portraitRepository(database: D1Database) {
  const db = getDb(database);
  function settlement(id: string, status: FinalState, condition: ReturnType<typeof matches>) {
    return credits(database).settlement({
      reservationId: id,
      outcome: status === "failed" ? "released" : "committed",
      timestamp: Date.now(),
      owner: db.select({ userId: portraitGenerations.userId }).from(portraitGenerations).where(condition),
    });
  }
  return {
    get(id: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get(); },
    findByKey(key: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get(); },
    getStyle(id: number) { return db.select().from(portraitStyles).where(eq(portraitStyles.id, id)).get(); },
    activeStyle(id: number) { return db.select().from(portraitStyles).where(and(eq(portraitStyles.id, id), eq(portraitStyles.isActive, true))).get(); },
    insert(row: NewGeneration) { return db.insert(portraitGenerations).values(row); },
    /** For the statement that reserves a portrait's credits: it is still being uploaded, by that user. */
    uploadingCondition(id: string, userId: string) {
      return exists(db.select({ id: portraitGenerations.id }).from(portraitGenerations).where(and(
        eq(portraitGenerations.id, id), eq(portraitGenerations.userId, userId), eq(portraitGenerations.status, "uploading"),
      )));
    },
    async transition(id: string, from: Generation["status"], changes: TransitionChanges, guard?: Guard) {
      return (await db.update(portraitGenerations).set(changes).where(matches(id, from, guard)).returning()).length > 0;
    },
    /** Publish the final state and settle its Credits under the same ownership guard. */
    async finish(id: string, from: Generation["status"], changes: FinalChanges, guard?: Guard) {
      const condition = matches(id, from, guard);
      const [, rows] = await withD1Errors(db.batch([
        settlement(id, changes.status, condition),
        db.update(portraitGenerations).set(changes).where(condition).returning({ id: portraitGenerations.id }),
      ]));
      return rows.length > 0;
    },
    /** Settle rows finalized before the transactional path was introduced. */
    async reconcileCredits(id: string, status: string) {
      if (status === "completed" || status === "expired" || status === "failed") {
        await withD1Errors(settlement(id, status, matches(id, status)).run());
      }
    },
    listAfter(cursor: string) { return db.select().from(portraitGenerations).where(gt(portraitGenerations.id, cursor)).orderBy(portraitGenerations.id).limit(100); },
  };
}

export type PortraitRepository = ReturnType<typeof portraitRepository>;
