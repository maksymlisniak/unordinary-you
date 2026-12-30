import { and, desc, eq, exists, gt, isNull, lt, or } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import { credits } from "../credits";
import { getDb, withD1Errors } from "../db/db";
import { portraitGenerations, portraitStyles } from "../db/schema";
import type { PageQuery } from "../pagination";

type Generation = typeof portraitGenerations.$inferSelect;
type NewGeneration = typeof portraitGenerations.$inferInsert;
type Changes = Partial<Omit<NewGeneration, "id">>;

/** Still being made, so the photo is still needed. Every other status is final. */
export const activeStatuses = ["uploading", "queued", "submitting", "processing"];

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
    get(id: string) { return withD1Errors(db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get()); },
    findByKey(key: string) { return withD1Errors(db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get()); },
    getStyle(id: number) { return withD1Errors(db.select().from(portraitStyles).where(eq(portraitStyles.id, id)).get()); },
    activeStyle(id: number) { return withD1Errors(db.select().from(portraitStyles).where(and(eq(portraitStyles.id, id), eq(portraitStyles.isActive, true))).get()); },
    insert(row: NewGeneration) { return withD1Errors(db.insert(portraitGenerations).values(row).run()); },
    /** For the statement that reserves a portrait's credits: it is still being uploaded, by that user. */
    uploadingCondition(id: string, userId: string) {
      return exists(db.select({ id: portraitGenerations.id }).from(portraitGenerations).where(and(
        eq(portraitGenerations.id, id), eq(portraitGenerations.userId, userId), eq(portraitGenerations.status, "uploading"),
      )));
    },
    async transition(id: string, from: Generation["status"], changes: TransitionChanges, guard?: Guard) {
      return (await withD1Errors(db.update(portraitGenerations).set(changes).where(matches(id, from, guard)).returning().all())).length > 0;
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
    listAfter(cursor: string) { return withD1Errors(db.select().from(portraitGenerations).where(gt(portraitGenerations.id, cursor)).orderBy(portraitGenerations.id).limit(100).all()); },
    /** The owner's portraits, newest first. One row more than the page holds shows that another page follows. */
    listPage(userId: string, { limit, cursor }: PageQuery) {
      return withD1Errors(db.select({
        id: portraitGenerations.id, status: portraitGenerations.status, createdAt: portraitGenerations.createdAt,
        watermarkedKey: portraitGenerations.watermarkedKey,
        slug: portraitStyles.slug, name: portraitStyles.name,
      }).from(portraitGenerations)
        .innerJoin(portraitStyles, eq(portraitStyles.id, portraitGenerations.styleId))
        .where(and(eq(portraitGenerations.userId, userId), cursor && or(
          lt(portraitGenerations.createdAt, cursor.createdAt),
          and(eq(portraitGenerations.createdAt, cursor.createdAt), lt(portraitGenerations.id, cursor.id)),
        )))
        .orderBy(desc(portraitGenerations.createdAt), desc(portraitGenerations.id)).limit(limit + 1).all());
    },
    /** Up to `limit` of the user's portraits, in any state, with what a purge needs. */
    ownedBatch(userId: string, limit: number) {
      return withD1Errors(db.select({
        id: portraitGenerations.id, status: portraitGenerations.status, inputKey: portraitGenerations.inputKey,
        outputKey: portraitGenerations.outputKey, watermarkedKey: portraitGenerations.watermarkedKey,
      }).from(portraitGenerations).where(eq(portraitGenerations.userId, userId)).limit(limit).all());
    },
    /** Delete its files first: without the row nothing names them. */
    async removeOwned(id: string, userId: string) {
      const { meta } = await withD1Errors(db.delete(portraitGenerations)
        .where(and(eq(portraitGenerations.id, id), eq(portraitGenerations.userId, userId))).run());
      return meta.changes > 0;
    },
  };
}

export type PortraitRepository = ReturnType<typeof portraitRepository>;
