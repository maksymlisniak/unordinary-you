import { and, eq, exists, gt, isNull, lt, or } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { creditReservations, portraitGenerations, portraitStyles } from "../db/schema";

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
export function generationRepository(database: D1Database) {
  const db = getDb(database);
  function settlement(id: string, status: FinalState, condition: ReturnType<typeof matches>) {
    return db.update(creditReservations)
      .set({ status: status === "failed" ? "released" : "committed", updatedAt: Date.now() })
      .where(and(eq(creditReservations.generationId, id), eq(creditReservations.status, "reserved"),
        exists(db.select({ id: portraitGenerations.id }).from(portraitGenerations)
          .where(and(condition, eq(portraitGenerations.userId, creditReservations.userId))))));
  }
  return {
    get(id: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get(); },
    findByKey(key: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get(); },
    getStyle(id: number) { return db.select().from(portraitStyles).where(eq(portraitStyles.id, id)).get(); },
    activeStyle(id: number) { return db.select().from(portraitStyles).where(and(eq(portraitStyles.id, id), eq(portraitStyles.isActive, true))).get(); },
    insert(row: NewGeneration) { return db.insert(portraitGenerations).values(row); },
    async transition(id: string, from: Generation["status"], changes: TransitionChanges, guard?: Guard) {
      return (await db.update(portraitGenerations).set(changes).where(matches(id, from, guard)).returning()).length > 0;
    },
    /** Publish the final state and settle its Credits under the same ownership guard. */
    async finish(id: string, from: Generation["status"], changes: FinalChanges, guard?: Guard) {
      const condition = matches(id, from, guard);
      const [, rows] = await db.batch([
        settlement(id, changes.status, condition),
        db.update(portraitGenerations).set(changes).where(condition).returning({ id: portraitGenerations.id }),
      ]);
      return rows.length > 0;
    },
    /** Settle rows finalized before the transactional path was introduced. */
    async reconcileCredits(id: string, status: string) {
      if (status === "completed" || status === "expired" || status === "failed") {
        await settlement(id, status, matches(id, status));
      }
    },
    listAfter(cursor: string) { return db.select().from(portraitGenerations).where(gt(portraitGenerations.id, cursor)).orderBy(portraitGenerations.id).limit(100); },
  };
}

export type PortraitRepository = ReturnType<typeof generationRepository>;
