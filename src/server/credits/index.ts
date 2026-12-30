import type { D1Database, D1Result } from "@cloudflare/workers-types";
import { and, eq, exists, gte, inArray, notExists, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { getDb, withD1Errors } from "../db/db";
import { creditPeriods, creditReservations, portraitGenerations, storyJobs } from "../db/schema";
import { monthlyCreditAllowance } from "./config";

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
  function reservationInsert(userId: string, generationId: string, month: string, timestamp: number, amount: number, job?: { kind: "story" | "portrait"; id: string }) {
    if (!generationId || !Number.isSafeInteger(amount) || amount < 1) throw new Error("invalid_credit_reservation");
    const jobGuard = job?.kind === "story" ? notExists(db.select({ id: storyJobs.id }).from(storyJobs).where(or(
      eq(storyJobs.id, job.id),
      and(eq(storyJobs.userId, userId), inArray(storyJobs.status, ["uploading", "pending", "submitting", "processing"])),
    ))) : job?.kind === "portrait" ? exists(db.select({ id: portraitGenerations.id }).from(portraitGenerations).where(and(
      eq(portraitGenerations.id, job.id), eq(portraitGenerations.userId, userId), eq(portraitGenerations.status, "uploading"),
    ))) : undefined;
    const used = db.select({ amount: sql`sum(${creditReservations.amount})` }).from(creditReservations).where(and(
      eq(creditReservations.userId, creditPeriods.userId), eq(creditReservations.month, creditPeriods.month),
      inArray(creditReservations.status, ["reserved", "committed"]),
    ));
    // The balance is checked by the statement that reserves, so simultaneous requests cannot overspend.
    return db.insert(creditReservations).select(db.select({
      generationId: sql<string>`${generationId}`.as("generation_id"), amount: sql<number>`${amount}`.as("amount"),
      userId: creditPeriods.userId, month: creditPeriods.month, status: sql<"reserved">`${"reserved"}`.as("status"),
      createdAt: sql<number>`${timestamp}`.as("created_at"), updatedAt: sql<number>`${timestamp}`.as("updated_at"),
    }).from(creditPeriods).where(and(
      eq(creditPeriods.userId, userId), eq(creditPeriods.month, month),
      gte(sql`${creditPeriods.allowance} - coalesce(${used}, 0)`, amount), jobGuard,
    ))).onConflictDoNothing({ target: creditReservations.generationId });
  }

  async function find(generationId: string) {
    return withD1Errors(db.select({ userId: creditReservations.userId, status: creditReservations.status })
      .from(creditReservations).where(eq(creditReservations.generationId, generationId)).get());
  }
  async function reserve(userId: string, generationId: string, timestamp: number, amount: number, job?: "portrait"): Promise<"reserved" | "insufficient"> {
    const { month } = await ensurePeriod(userId, timestamp);
    const created = await withD1Errors(reservationInsert(userId, generationId, month, timestamp, amount, job ? { kind: job, id: generationId } : undefined).run());
    if (created.meta.changes) return "reserved";
    const existing = await find(generationId);
    if (!existing) return "insufficient";
    if (existing.userId !== userId) throw new Error("credit_reservation_owner_mismatch");
    if (existing.status === "released") throw new Error("credit_reservation_released");
    return "reserved";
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
    reserve(userId: string, generationId: string, timestamp = Date.now(), amount = 1) {
      return reserve(userId, generationId, timestamp, amount);
    },
    reserveForPortrait(userId: string, id: string, timestamp: number, amount: number) {
      return reserve(userId, id, timestamp, amount, "portrait");
    },
    async reserveForStory(userId: string, id: string, timestamp: number, amount: number, insertJob: (reservationId: string) => BatchItem<"sqlite">) {
      const { month } = await ensurePeriod(userId, timestamp);
      const reservationId = `story:${id}`;
      // These inserts share a D1 transaction. The new job requires the newly inserted
      // reservation, and the reservation checks the active-job and request-ID constraints.
      const [, job] = await withD1Errors(db.batch([
        reservationInsert(userId, reservationId, month, timestamp, amount, { kind: "story", id }),
        insertJob(reservationId),
      ]));
      return Boolean((job as D1Result).meta.changes);
    },
    async commit(generationId: string, timestamp = Date.now()) {
      await withD1Errors(db.update(creditReservations).set({ status: "committed", updatedAt: timestamp })
        .where(and(eq(creditReservations.generationId, generationId), eq(creditReservations.status, "reserved"))).run());
    },
    async release(generationId: string, timestamp = Date.now()) {
      await withD1Errors(db.update(creditReservations).set({ status: "released", updatedAt: timestamp })
        .where(and(eq(creditReservations.generationId, generationId), eq(creditReservations.status, "reserved"))).run());
    },
  };
}

export type CreditLedger = ReturnType<typeof credits>;
