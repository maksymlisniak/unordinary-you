import type { D1Database } from "@cloudflare/workers-types";
import { monthlyCreditAllowance } from "./config";
type ReservationStatus = "reserved" | "committed" | "released";
type Reservation = { user_id: string; month: string; status: ReservationStatus };

function period(timestamp: number) {
  const date = new Date(timestamp);
  const month = date.toISOString().slice(0, 7);
  const resetsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { month, resetsAt };
}

/** Account limits and reservations are independent of generation implementation. */
export function credits(database: D1Database, monthlyCredits?: string) {
  async function ensurePeriod(userId: string, timestamp: number) {
    if (!userId) throw new Error("invalid_credit_user");
    const { month, resetsAt } = period(timestamp);
    await database.prepare("INSERT OR IGNORE INTO credit_periods (user_id, month, allowance, created_at) VALUES (?, ?, ?, ?)")
      .bind(userId, month, monthlyCreditAllowance(monthlyCredits), timestamp).run();
    return { month, resetsAt };
  }
  function reservationInsert(userId: string, generationId: string, month: string, timestamp: number, amount: number, job?: { kind: "story" | "portrait"; id: string }) {
    if (!generationId || !Number.isSafeInteger(amount) || amount < 1) throw new Error("invalid_credit_reservation");
    const jobGuard = job?.kind === "story" ? `AND NOT EXISTS (
      SELECT 1 FROM story_jobs WHERE id = ? OR (user_id = ? AND status IN ('uploading','pending','submitting','processing'))
    )` : job?.kind === "portrait" ? `AND EXISTS (
      SELECT 1 FROM portrait_generations WHERE id = ? AND user_id = ? AND status = 'uploading'
    )` : "";
    return database.prepare(`INSERT INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at, amount)
      SELECT ?, p.user_id, p.month, 'reserved', ?, ?, ? FROM credit_periods p
      WHERE p.user_id = ? AND p.month = ? AND p.allowance - COALESCE(
        (SELECT SUM(amount) FROM credit_reservations r WHERE r.user_id = p.user_id AND r.month = p.month AND r.status IN ('reserved', 'committed')), 0
      ) >= ? ${jobGuard}
      ON CONFLICT(generation_id) DO NOTHING`)
      .bind(generationId, timestamp, timestamp, amount, userId, month, amount, ...(job ? [job.id, userId] : []));
  }

  async function find(generationId: string) {
    return database.prepare("SELECT user_id, month, status FROM credit_reservations WHERE generation_id = ?")
      .bind(generationId).first<Reservation>();
  }
  async function reserve(userId: string, generationId: string, timestamp: number, amount: number, job?: "portrait"): Promise<"reserved" | "insufficient"> {
    const { month } = await ensurePeriod(userId, timestamp);
    const created = await reservationInsert(userId, generationId, month, timestamp, amount, job ? { kind: job, id: generationId } : undefined).run();
    if (created.meta.changes) return "reserved";
    const existing = await find(generationId);
    if (!existing) return "insufficient";
    if (existing.user_id !== userId) throw new Error("credit_reservation_owner_mismatch");
    if (existing.status === "released") throw new Error("credit_reservation_released");
    return "reserved";
  }
  return {
    async balance(userId: string, timestamp = Date.now()) {
      const { month, resetsAt } = await ensurePeriod(userId, timestamp);
      const row = await database.prepare(`SELECT p.allowance,
        COALESCE(SUM(CASE WHEN r.status = 'reserved' THEN r.amount END), 0) AS reserved,
        COALESCE(SUM(CASE WHEN r.status = 'committed' THEN r.amount END), 0) AS spent
        FROM credit_periods p LEFT JOIN credit_reservations r ON r.user_id = p.user_id AND r.month = p.month
        WHERE p.user_id = ? AND p.month = ? GROUP BY p.user_id, p.month`)
        .bind(userId, month).first<{ allowance: number; reserved: number; spent: number }>();
      if (!row) throw new Error("credit_period_missing");
      return { month, allowance: row.allowance, reserved: row.reserved, spent: row.spent, available: row.allowance - row.reserved - row.spent, resetsAt };
    },
    reserve(userId: string, generationId: string, timestamp = Date.now(), amount = 1) {
      return reserve(userId, generationId, timestamp, amount);
    },
    reserveForPortrait(userId: string, id: string, timestamp: number, amount: number) {
      return reserve(userId, id, timestamp, amount, "portrait");
    },
    async reserveForStory(userId: string, id: string, timestamp: number, amount: number, insertJob: (reservationId: string) => ReturnType<D1Database["prepare"]>) {
      const { month } = await ensurePeriod(userId, timestamp);
      const reservationId = `story:${id}`;
      // These inserts share a D1 transaction. The new job requires the newly inserted
      // reservation, and the reservation checks the active-job and request-ID constraints.
      const [, job] = await database.batch([
        reservationInsert(userId, reservationId, month, timestamp, amount, { kind: "story", id }),
        insertJob(reservationId),
      ]);
      return Boolean(job.meta.changes);
    },
    async commit(generationId: string, timestamp = Date.now()) {
      await database.prepare("UPDATE credit_reservations SET status = 'committed', updated_at = ? WHERE generation_id = ? AND status = 'reserved'")
        .bind(timestamp, generationId).run();
    },
    async release(generationId: string, timestamp = Date.now()) {
      await database.prepare("UPDATE credit_reservations SET status = 'released', updated_at = ? WHERE generation_id = ? AND status = 'reserved'")
        .bind(timestamp, generationId).run();
    },
  };
}

export type CreditLedger = ReturnType<typeof credits>;
