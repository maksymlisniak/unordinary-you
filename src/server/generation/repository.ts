import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "../db/db";
import { portraitGenerations, portraitStyles } from "../db/schema";

type Generation = typeof portraitGenerations.$inferSelect;
type NewGeneration = typeof portraitGenerations.$inferInsert;
type Changes = Partial<Omit<NewGeneration, "id">>;

/** Atomic transitions are conditional on the observed state and, for leased work, ownership. */
export function generationRepository(database: D1Database) {
  const db = getDb(database);
  return {
    get(id: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.id, id)).get(); },
    findByKey(key: string) { return db.select().from(portraitGenerations).where(eq(portraitGenerations.idempotencyKey, key)).get(); },
    getStyle(id: number) { return db.select().from(portraitStyles).where(eq(portraitStyles.id, id)).get(); },
    activeStyle(id: number) { return db.select().from(portraitStyles).where(and(eq(portraitStyles.id, id), eq(portraitStyles.isActive, true))).get(); },
    insert(row: NewGeneration) { return db.insert(portraitGenerations).values(row); },
    async transition(id: string, from: Generation["status"], changes: Changes, guard?: { leaseToken?: string; leaseExpiredBefore?: number; leaseAvailableBefore?: number }) {
      const conditions = [eq(portraitGenerations.id, id), eq(portraitGenerations.status, from)];
      if (guard?.leaseToken !== undefined) conditions.push(eq(portraitGenerations.leaseToken, guard.leaseToken));
      if (guard?.leaseExpiredBefore !== undefined) conditions.push(lt(portraitGenerations.leaseUntil, guard.leaseExpiredBefore));
      if (guard?.leaseAvailableBefore !== undefined) conditions.push(or(isNull(portraitGenerations.leaseUntil), lt(portraitGenerations.leaseUntil, guard.leaseAvailableBefore))!);
      return (await db.update(portraitGenerations).set(changes).where(and(...conditions)).returning()).length > 0;
    },
    listAfter(cursor: string) { return db.select().from(portraitGenerations).where(gt(portraitGenerations.id, cursor)).orderBy(portraitGenerations.id).limit(100); },
  };
}
