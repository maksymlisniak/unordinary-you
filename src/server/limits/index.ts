import type { D1Database } from "@cloudflare/workers-types";
import { lt, sql } from "drizzle-orm";
import { getDb, withD1Errors } from "../db/db";
import { falDailyUsage } from "../db/schema";

export type LimitsEnv = { DB: D1Database; FAL_DAILY_LIMIT?: string };

const DEFAULT_DAILY_LIMIT = 20;

/** Missing configuration uses the safe default; malformed values fail closed. */
function dailyLimit(value?: string): number {
  if (value === undefined) return DEFAULT_DAILY_LIMIT;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new Error("invalid_fal_daily_limit");
  const limit = Number(value);
  if (!Number.isSafeInteger(limit)) throw new Error("invalid_fal_daily_limit");
  return limit;
}

/** The daily cap on AI requests across all users, whichever provider serves them. */
export function limits(env: LimitsEnv) {
  return {
    /** Throws `invalid_fal_daily_limit` for a malformed value. */
    get daily(): number { return dailyLimit(env.FAL_DAILY_LIMIT); },
    /** Atomically reserve before submission. Uncertain submissions remain counted. */
    async reserve(timestamp: number): Promise<"reserved" | "exhausted" | "disabled"> {
      const limit = dailyLimit(env.FAL_DAILY_LIMIT);
      if (limit === 0) return "disabled";
      const day = new Date(timestamp).toISOString().slice(0, 10);
      // The count goes up in the database, and only below the limit. No row comes back when the limit is reached.
      const result = await withD1Errors(getDb(env.DB).insert(falDailyUsage).values({ day, submissions: 1 })
        .onConflictDoUpdate({
          target: falDailyUsage.day, set: { submissions: sql`${falDailyUsage.submissions} + 1` }, setWhere: lt(falDailyUsage.submissions, limit),
        })
        .returning({ submissions: falDailyUsage.submissions }).get());
      return result ? "reserved" : "exhausted";
    },
  };
}
