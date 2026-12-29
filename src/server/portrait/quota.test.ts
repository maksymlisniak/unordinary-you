import { describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { falDailyLimit, reserveFalSubmission } from "./quota";

const testDb = useTestDatabase();

describe("fal daily quota", () => {
  it("defaults to 20, supports zero and rejects invalid settings", () => {
    expect(falDailyLimit()).toBe(20);
    expect(falDailyLimit("0")).toBe(0);
    expect(falDailyLimit("17")).toBe(17);
    for (const value of ["", "-1", "1.5", "NaN", " 20", "01"]) expect(() => falDailyLimit(value)).toThrow("invalid_fal_daily_limit");
  });
  it("atomically limits simultaneous submissions across all callers and resets at UTC midnight", async () => {
    const today = Date.parse("2026-12-07T23:59:59Z");
    const reservations = await Promise.all(Array.from({ length: 30 }, () => reserveFalSubmission(testDb.database, 20, today)));
    expect(reservations.filter(Boolean)).toHaveLength(20);
    expect(await reserveFalSubmission(testDb.database, 20, today)).toBe(false);
    expect(await reserveFalSubmission(testDb.database, 20, today + 1000)).toBe(true);
    expect(await reserveFalSubmission(testDb.database, 0, today + 1000)).toBe(false);
  });
});
