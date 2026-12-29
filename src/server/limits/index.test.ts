import { describe, expect, it } from "bun:test";
import type { D1Database } from "@cloudflare/workers-types";
import { useTestDatabase } from "../../../test/database";
import { limits } from ".";

const testDb = useTestDatabase();
const limited = (FAL_DAILY_LIMIT?: string) => limits({ DB: testDb.database, FAL_DAILY_LIMIT });

describe("daily AI limit", () => {
  it("defaults to 20, supports zero and rejects invalid settings", () => {
    expect(limited().daily).toBe(20);
    expect(limited("0").daily).toBe(0);
    expect(limited("17").daily).toBe(17);
    for (const value of ["", "-1", "1.5", "NaN", " 20", "01"]) expect(() => limited(value).daily).toThrow("invalid_fal_daily_limit");
  });
  it("atomically limits simultaneous submissions across all callers and resets at UTC midnight", async () => {
    const today = Date.parse("2026-12-07T23:59:59Z");
    const reservations = await Promise.all(Array.from({ length: 30 }, () => limited("20").reserve(today)));
    expect(reservations.filter(result => result === "reserved")).toHaveLength(20);
    expect(reservations.filter(result => result === "exhausted")).toHaveLength(10);
    expect(await limited("20").reserve(today)).toBe("exhausted");
    expect(await limited("20").reserve(today + 1000)).toBe("reserved");
    expect(await limited("0").reserve(today + 1000)).toBe("disabled");
  });
  it("does not touch the database when the limit is zero or malformed", async () => {
    const DB = { prepare() { throw new Error("database used"); } } as unknown as D1Database;
    expect(await limits({ DB, FAL_DAILY_LIMIT: "0" }).reserve(0)).toBe("disabled");
    await expect(limits({ DB, FAL_DAILY_LIMIT: "many" }).reserve(0)).rejects.toThrow("invalid_fal_daily_limit");
  });
});
