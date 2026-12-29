import { describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { credits } from "./index";
import { monthlyCreditAllowance } from "./config";

const testDb = useTestDatabase();
const december = Date.UTC(2026, 11, 31, 23, 59, 59);
const january = Date.UTC(2027, 0, 1);

describe("monthly credit configuration", () => {
  it("defaults to ten, supports zero and rejects invalid values", () => {
    expect(monthlyCreditAllowance()).toBe(10);
    expect(monthlyCreditAllowance("0")).toBe(0);
    expect(monthlyCreditAllowance("12")).toBe(12);
    for (const invalid of ["", "-1", "+1", "1.5", "01", " 5", "Infinity", "9007199254740992"]) {
      expect(() => monthlyCreditAllowance(invalid)).toThrow("invalid_monthly_credits");
    }
  });
});

describe("monthly credits", () => {
  it("grants ten credits and atomically limits simultaneous reservations", async () => {
    const service = credits(testDb.database);
    expect(await service.balance("alice", december)).toMatchObject({ allowance: 10, available: 10, reserved: 0, spent: 0, resetsAt: january });
    const outcomes = await Promise.all(Array.from({ length: 12 }, (_, n) => service.reserve("alice", `job-${n}`, december)));
    expect(outcomes.filter((result) => result === "reserved")).toHaveLength(10);
    expect(outcomes.filter((result) => result === "insufficient")).toHaveLength(2);
    expect(await service.balance("alice", december)).toMatchObject({ available: 0, reserved: 10, spent: 0 });
    expect(await service.balance("bob", december)).toMatchObject({ available: 10 });
  });
  it("uses the configured allowance for new periods and preserves existing ones", async () => {
    const first = credits(testDb.database, "5");
    await first.reserve("alice", "old-job", december);
    const updated = credits(testDb.database, "2");
    expect(await updated.balance("alice", december)).toMatchObject({ allowance: 5, available: 4 });
    expect(await updated.balance("bob", december)).toMatchObject({ allowance: 2, available: 2 });
    expect(await updated.balance("alice", january)).toMatchObject({ allowance: 2, available: 2 });
    const disabled = credits(testDb.database, "0");
    expect(await disabled.balance("carol", january)).toMatchObject({ allowance: 0, available: 0 });
    expect(await disabled.reserve("carol", "blocked", january)).toBe("insufficient");
    await credits(testDb.database, "invalid").release("old-job", january);
    expect(await updated.balance("alice", december)).toMatchObject({ allowance: 5, available: 5, reserved: 0 });
    await expect(credits(testDb.database, "invalid").balance("dave", january)).rejects.toThrow("invalid_monthly_credits");
  });
  it("settles and releases a reservation only once", async () => {
    const service = credits(testDb.database);
    await service.reserve("alice", "success", december);
    await service.reserve("alice", "failed", december);
    expect(await service.reserve("alice", "success", december)).toBe("reserved");
    await Promise.all([service.commit("success", december), service.commit("success", december), service.release("failed", december), service.release("failed", december)]);
    await service.release("success", december);
    await service.commit("failed", december);
    expect(await service.balance("alice", december)).toMatchObject({ available: 9, reserved: 0, spent: 1 });
    await expect(service.reserve("alice", "failed", december)).rejects.toThrow("credit_reservation_released");
    await expect(service.reserve("bob", "success", december)).rejects.toThrow("credit_reservation_owner_mismatch");
  });
  it("keeps an in-flight reservation in its original UTC month", async () => {
    const service = credits(testDb.database);
    await service.reserve("alice", "december-job", december);
    expect(await service.balance("alice", january)).toMatchObject({ month: "2027-01", available: 10, reserved: 0, spent: 0 });
    await service.commit("december-job", january);
    expect(await service.balance("alice", december)).toMatchObject({ available: 9, spent: 1 });
    expect(await service.balance("alice", january)).toMatchObject({ available: 10, spent: 0 });
    expect(await service.reserve("alice", "december-job", january)).toBe("reserved");
  });
  it("starts a month with the full allowance after everything was spent the month before", async () => {
    const service = credits(testDb.database);
    expect(await service.reserve("alice", "december-job", december, 10)).toBe("reserved");
    await service.commit("december-job", december);
    expect(await service.reserve("alice", "too-much", december)).toBe("insufficient");
    expect(await service.reserve("alice", "january-job", january, 10)).toBe("reserved");
  });
  it("lets released credits be reserved again", async () => {
    const service = credits(testDb.database);
    expect(await service.reserve("alice", "failed-job", december, 10)).toBe("reserved");
    await service.release("failed-job", december);
    expect(await service.reserve("alice", "next-job", december, 10)).toBe("reserved");
  });
});
