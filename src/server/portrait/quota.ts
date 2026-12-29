import type { D1Database } from "@cloudflare/workers-types";

export const DEFAULT_FAL_DAILY_LIMIT = 20;

/** Missing configuration uses the safe default; malformed values fail closed. */
export function falDailyLimit(value?: string): number {
  if (value === undefined) return DEFAULT_FAL_DAILY_LIMIT;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new Error("invalid_fal_daily_limit");
  const limit = Number(value);
  if (!Number.isSafeInteger(limit)) throw new Error("invalid_fal_daily_limit");
  return limit;
}

/** Atomically reserve before submission. Uncertain submissions remain counted. */
export async function reserveFalSubmission(db: D1Database, limit: number, timestamp: number): Promise<boolean> {
  if (limit === 0) return false;
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const result = await db.prepare(`INSERT INTO fal_daily_usage (day, submissions) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET submissions = submissions + 1
    WHERE submissions < ? RETURNING submissions`).bind(day, limit).first<{ submissions: number }>();
  return result !== null;
}
