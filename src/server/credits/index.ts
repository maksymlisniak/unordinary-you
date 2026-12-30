import type { D1Database, D1Result } from "@cloudflare/workers-types";
import { and, eq, exists, gte, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { RunnableQuery } from "drizzle-orm/runnable-query";
import { getDb, withD1Errors } from "../db/db";
import { creditPeriods, creditReservations } from "../db/schema";
import { monthlyCreditAllowance } from "./config";

/** Built, not yet run. */
type Statement = BatchItem<"sqlite">;
/** Without `returning()`, so its result in a batch says whether it changed a row. */
type Change = RunnableQuery<D1Result, "sqlite">;
/** `guard` is the caller's own condition. The statement that reserves checks it, together with the balance. */
type Reservation = { userId: string; reservationId: string; amount: number; timestamp: number; guard?: SQL };
type Settlement = {
  reservationId: string;
  /** GLOB for the unit reservations made before weighted pricing. D1 allows 50 bytes. */
  legacyPattern?: string;
  outcome: "committed" | "released";
  timestamp: number;
  /** A select of the user ID of the job that may settle, or of no row. */
  owner: SQLWrapper;
};

function period(timestamp: number) {
  const date = new Date(timestamp);
  const month = date.toISOString().slice(0, 7);
  const resetsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { month, resetsAt };
}

/** Account limits and reservations are independent of generation implementation. */
export function credits(database: D1Database, monthlyCredits?: string) {
  const db = getDb(database);
  async function ensurePeriod(userId: string, timestamp: number) {
    if (!userId) throw new Error("invalid_credit_user");
    const { month, resetsAt } = period(timestamp);
    await withD1Errors(db.insert(creditPeriods).values({ userId, month, allowance: monthlyCreditAllowance(monthlyCredits), createdAt: timestamp })
      .onConflictDoNothing().run());
    return { month, resetsAt };
  }
  function reservationInsert({ userId, reservationId, amount, timestamp, guard }: Reservation, month: string) {
    if (!reservationId || !Number.isSafeInteger(amount) || amount < 1) throw new Error("invalid_credit_reservation");
    const used = db.select({ amount: sql`sum(${creditReservations.amount})` }).from(creditReservations).where(and(
      eq(creditReservations.userId, creditPeriods.userId), eq(creditReservations.month, creditPeriods.month),
      inArray(creditReservations.status, ["reserved", "committed"]),
    ));
    // The balance is checked by the statement that reserves, so simultaneous requests cannot overspend.
    return db.insert(creditReservations).select(db.select({
      generationId: sql<string>`${reservationId}`.as("generation_id"), amount: sql<number>`${amount}`.as("amount"),
      userId: creditPeriods.userId, month: creditPeriods.month, status: sql<"reserved">`${"reserved"}`.as("status"),
      createdAt: sql<number>`${timestamp}`.as("created_at"), updatedAt: sql<number>`${timestamp}`.as("updated_at"),
    }).from(creditPeriods).where(and(
      eq(creditPeriods.userId, userId), eq(creditPeriods.month, month),
      gte(sql`${creditPeriods.allowance} - coalesce(${used}, 0)`, amount), guard,
    ))).onConflictDoNothing({ target: creditReservations.generationId });
  }

  async function find(reservationId: string) {
    return withD1Errors(db.select({ userId: creditReservations.userId, status: creditReservations.status })
      .from(creditReservations).where(eq(creditReservations.generationId, reservationId)).get());
  }
  return {
    async balance(userId: string, timestamp = Date.now()) {
      const { month, resetsAt } = await ensurePeriod(userId, timestamp);
      const total = (status: "reserved" | "committed") =>
        sql<number>`coalesce(sum(case when ${creditReservations.status} = ${status} then ${creditReservations.amount} end), 0)`;
      const row = await withD1Errors(db.select({ allowance: creditPeriods.allowance, reserved: total("reserved"), spent: total("committed") })
        .from(creditPeriods)
        .leftJoin(creditReservations, and(eq(creditReservations.userId, creditPeriods.userId), eq(creditReservations.month, creditPeriods.month)))
        .where(and(eq(creditPeriods.userId, userId), eq(creditPeriods.month, month)))
        .groupBy(creditPeriods.userId, creditPeriods.month).get());
      if (!row) throw new Error("credit_period_missing");
      return { month, allowance: row.allowance, reserved: row.reserved, spent: row.spent, available: row.allowance - row.reserved - row.spent, resetsAt };
    },
    async reserve(reservation: Reservation): Promise<"reserved" | "insufficient"> {
      const { userId, reservationId, timestamp } = reservation;
      const { month } = await ensurePeriod(userId, timestamp);
      const created = await withD1Errors(reservationInsert(reservation, month).run());
      if (created.meta.changes) return "reserved";
      const existing = await find(reservationId);
      if (!existing) return "insufficient";
      if (existing.userId !== userId) throw new Error("credit_reservation_owner_mismatch");
      if (existing.status === "released") throw new Error("credit_reservation_released");
      return "reserved";
    },
    /**
     * Reserves and runs `statement` right after it in one D1 transaction. Returns whether `statement` changed a row.
     * It must check the reservation itself: with `changes() = 1` that it was made now, and with `reservedCondition`.
     */
    async reserveWith({ statement, ...reservation }: Reservation & { statement: Change }) {
      const { month } = await ensurePeriod(reservation.userId, reservation.timestamp);
      const [, result] = await withD1Errors(db.batch([reservationInsert(reservation, month), statement]));
      return Boolean(result.meta.changes);
    },
    /** Whether the ID was ever reserved, by anyone and in any state. */
    async hasReservation(reservationId: string) {
      return Boolean(await find(reservationId));
    },
    /** True while the user's reservation is held. */
    reservedCondition(reservationId: string, userId: string): SQL {
      return exists(db.select({ id: creditReservations.generationId }).from(creditReservations).where(and(
        eq(creditReservations.generationId, reservationId), eq(creditReservations.userId, userId), eq(creditReservations.status, "reserved"),
      )));
    },
    /** Spends or returns what is still reserved. It belongs in the batch that ends the job, before `owner` stops matching. */
    settlement({ reservationId, legacyPattern, outcome, timestamp, owner }: Settlement) {
      const named = eq(creditReservations.generationId, reservationId);
      return db.update(creditReservations).set({ status: outcome, updatedAt: timestamp }).where(and(
        eq(creditReservations.status, "reserved"),
        legacyPattern === undefined ? named : or(named, sql`${creditReservations.generationId} glob ${legacyPattern}`),
        eq(creditReservations.userId, owner),
      ));
    },
    /** Removes everything recorded about the user's credits. */
    purgeStatements(userId: string): [Statement, Statement] {
      return [
        db.delete(creditReservations).where(eq(creditReservations.userId, userId)),
        db.delete(creditPeriods).where(eq(creditPeriods.userId, userId)),
      ];
    },
  };
}

export type CreditLedger = ReturnType<typeof credits>;
