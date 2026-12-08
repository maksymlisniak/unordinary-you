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
  async function find(generationId: string) {
    return database.prepare("SELECT user_id, month, status FROM credit_reservations WHERE generation_id = ?")
      .bind(generationId).first<Reservation>();
  }
  return {
    async balance(userId: string, timestamp = Date.now()) {
      const { month, resetsAt } = await ensurePeriod(userId, timestamp);
      const row = await database.prepare(`SELECT p.allowance,
        COUNT(CASE WHEN r.status = 'reserved' THEN 1 END) AS reserved,
        COUNT(CASE WHEN r.status = 'committed' THEN 1 END) AS spent
        FROM credit_periods p LEFT JOIN credit_reservations r ON r.user_id = p.user_id AND r.month = p.month
        WHERE p.user_id = ? AND p.month = ? GROUP BY p.user_id, p.month`)
        .bind(userId, month).first<{ allowance: number; reserved: number; spent: number }>();
      if (!row) throw new Error("credit_period_missing");
      return { month, allowance: row.allowance, reserved: row.reserved, spent: row.spent, available: row.allowance - row.reserved - row.spent, resetsAt };
    },
    async reserve(userId: string, generationId: string, timestamp = Date.now()): Promise<"reserved" | "insufficient"> {
      if (!generationId) throw new Error("invalid_credit_generation");
      const { month } = await ensurePeriod(userId, timestamp);
      // The capacity check and insert are one D1 statement, so concurrent requests cannot overspend.
      const created = await database.prepare(`INSERT OR IGNORE INTO credit_reservations (generation_id, user_id, month, status, created_at, updated_at)
        SELECT ?, p.user_id, p.month, 'reserved', ?, ? FROM credit_periods p
        WHERE p.user_id = ? AND p.month = ? AND
          (SELECT COUNT(*) FROM credit_reservations r WHERE r.user_id = p.user_id AND r.month = p.month AND r.status IN ('reserved', 'committed')) < p.allowance
        RETURNING generation_id`).bind(generationId, timestamp, timestamp, userId, month).first();
      if (created) return "reserved";
      const existing = await find(generationId);
      if (!existing) return "insufficient";
      if (existing.user_id !== userId) throw new Error("credit_reservation_owner_mismatch");
      if (existing.status === "released") throw new Error("credit_reservation_released");
      return "reserved";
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
