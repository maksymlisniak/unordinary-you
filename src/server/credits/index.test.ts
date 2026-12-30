import { describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { useTestDatabase } from "../../../test/database";
import { interceptD1 } from "../../../test/intercept-d1";
import type { AppEnv } from "../middlewares/auth";
import { credits } from "./index";
import { monthlyCreditAllowance } from "./config";
import { createCreditRoutes } from "./routes";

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
    await expect(service.reserve("bob", "failed", december)).rejects.toThrow("credit_reservation_owner_mismatch");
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

describe("credit records", () => {
  const run = (sql: string, ...values: unknown[]) => testDb.database.prepare(sql).bind(...values).run();
  const rows = async (table = "credit_reservations") => (await testDb.database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()).results;
  const addPeriod = (user: string, month: string, allowance: number) => run("INSERT INTO credit_periods (user_id,month,allowance,created_at) VALUES (?,?,?,0)", user, month, allowance);
  const addReservation = (id: string, user: string, month: string, status: string, amount: number) =>
    run("INSERT INTO credit_reservations (generation_id,user_id,month,status,amount,created_at,updated_at) VALUES (?,?,?,?,?,1,2)", id, user, month, status, amount);
  const addPortrait = (id: string, user: string, status: string) => run(`INSERT INTO portrait_generations
    (id,user_id,idempotency_key,style_id,model_id,status,input_key,input_type,created_at,updated_at) VALUES (?,?,?,1,'m',?,'k','image/jpeg',0,0)`, id, user, id, status);
  const addStyle = () => run("INSERT INTO portrait_styles (id,slug,name,description,prompt) VALUES (1,'s','n','d','p')");

  it("adds up only the user's own reserved and spent credits of the month, old unit reservations too", async () => {
    await addPeriod("alice", "2026-12", 100);
    await addPeriod("alice", "2026-11", 50);
    await addPeriod("bob", "2026-12", 70);
    await addReservation("r1", "alice", "2026-12", "reserved", 5);
    await addReservation("r2", "alice", "2026-12", "reserved", 4);
    await addReservation("c1", "alice", "2026-12", "committed", 20);
    await addReservation("x1", "alice", "2026-12", "released", 40);
    // From before weighted pricing: one row per credit, without an amount.
    for (const [unit, status] of [[1, "reserved"], [2, "committed"], [3, "committed"], [4, "released"]])
      await run("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at) VALUES (?,'alice','2026-12',?,1,1)", `story:old:${unit}`, status);
    await addReservation("a-nov", "alice", "2026-11", "reserved", 7);
    await addReservation("a-nov-spent", "alice", "2026-11", "committed", 8);
    await addReservation("b", "bob", "2026-12", "reserved", 9);
    await addReservation("b-spent", "bob", "2026-12", "committed", 11);
    const service = credits(testDb.database);
    expect(await service.balance("alice", december)).toEqual({ month: "2026-12", allowance: 100, reserved: 10, spent: 22, available: 68, resetsAt: january });
    expect(await service.balance("bob", december)).toEqual({ month: "2026-12", allowance: 70, reserved: 9, spent: 11, available: 50, resetsAt: january });
    expect(await service.balance("alice", january)).toEqual({ month: "2027-01", allowance: 10, reserved: 0, spent: 0, available: 10, resetsAt: Date.UTC(2027, 1, 1) });
    expect(await service.balance("carol", december)).toEqual({ month: "2026-12", allowance: 10, reserved: 0, spent: 0, available: 10, resetsAt: january });
  });

  it("counts reserved and spent credits against a reservation, but not released ones, other months or other users", async () => {
    await addPeriod("alice", "2026-12", 10);
    await addPeriod("alice", "2026-11", 1000);
    await addPeriod("bob", "2026-12", 1000);
    await addReservation("reserved", "alice", "2026-12", "reserved", 3);
    await addReservation("spent", "alice", "2026-12", "committed", 2);
    await addReservation("released", "alice", "2026-12", "released", 9);
    await addReservation("other-month", "alice", "2026-11", "committed", 9);
    await addReservation("other-user", "bob", "2026-12", "reserved", 9);
    const service = credits(testDb.database);
    const before = await rows();
    expect(await service.reserve("alice", "one-too-many", december, 6)).toBe("insufficient");
    expect(await rows()).toEqual(before);
    expect(await service.reserve("alice", "exact", december, 5)).toBe("reserved");
    expect(await service.reserve("alice", "after", december, 1)).toBe("insufficient");
  });

  it("records who reserved how much, when and for which month", async () => {
    const service = credits(testDb.database, "9");
    expect(await service.reserve("alice", "job", december, 4)).toBe("reserved");
    expect(await rows()).toEqual([{ generation_id: "job", user_id: "alice", month: "2026-12", status: "reserved", amount: 4, created_at: december, updated_at: december }]);
    expect(await rows("credit_periods")).toEqual([{ user_id: "alice", month: "2026-12", allowance: 9, created_at: december }]);
  });

  it("reserves an ID once when it is requested ten times at once, with credits left", async () => {
    const service = credits(testDb.database, "100");
    const results = await Promise.all(Array.from({ length: 10 }, () => service.reserve("alice", "same", december, 3)));
    expect(results).toEqual(Array(10).fill("reserved"));
    expect(await service.balance("alice", december)).toMatchObject({ available: 97, reserved: 3 });
    expect(await service.reserve("alice", "same", january, 50)).toBe("reserved"); // The first amount and month stay.
    expect(await rows()).toMatchObject([{ amount: 3, month: "2026-12" }]);
  });

  it("never spends more than the allowance when reservations of different sizes arrive at once", async () => {
    const service = credits(testDb.database, "20");
    const amounts = [7, 3, 5, 4, 1, 6, 2, 7, 5, 3, 4, 1];
    const results = await Promise.all(amounts.map((amount, index) => service.reserve("alice", `job-${index}`, december, amount)));
    const { reserved, available } = await service.balance("alice", december);
    expect(reserved).toBe(amounts.filter((_, index) => results[index] === "reserved").reduce((sum, amount) => sum + amount, 0));
    expect(reserved).toBeLessThanOrEqual(20);
    // A refused reservation really did not fit.
    for (const [index, result] of results.entries()) if (result === "insufficient") expect(amounts[index]).toBeGreaterThan(available);
    expect(results).toContain("insufficient");
  });

  it("reserves for a portrait only while that user is uploading it", async () => {
    await addStyle();
    const service = credits(testDb.database);
    await addPortrait("uploading", "alice", "uploading");
    await addPortrait("bobs", "bob", "uploading");
    for (const status of ["queued", "submitting", "processing", "completed", "failed", "unknown", "expired"]) {
      await addPortrait(status, "alice", status);
      expect([status, await service.reserveForPortrait("alice", status, december, 1)]).toEqual([status, "insufficient"]);
    }
    expect(await service.reserveForPortrait("alice", "missing", december, 1)).toBe("insufficient");
    expect(await service.reserveForPortrait("alice", "bobs", december, 1)).toBe("insufficient");
    expect(await rows()).toEqual([]);
    expect(await service.reserveForPortrait("alice", "uploading", december, 11)).toBe("insufficient");
    expect(await service.reserveForPortrait("alice", "uploading", december, 10)).toBe("reserved");
    expect(await rows()).toMatchObject([{ generation_id: "uploading", user_id: "alice", amount: 10 }]);
  });

  it("settles only the named reservation, and dates it once", async () => {
    const service = credits(testDb.database);
    for (const id of ["spent", "returned", "waiting"]) await service.reserve("alice", id, december, 2);
    await service.commit("spent", 10);
    await service.release("returned", 20);
    const settled = [["returned", "released", 20], ["spent", "committed", 10], ["waiting", "reserved", december]];
    const state = async () => (await rows()).map(row => [row.generation_id, row.status, row.updated_at]);
    expect(await state()).toEqual(settled);
    for (const id of ["spent", "returned", "missing"]) { await service.commit(id, 30); await service.release(id, 40); }
    expect(await state()).toEqual(settled);
    expect((await rows()).map(row => [row.amount, row.created_at])).toEqual(Array(3).fill([2, december]));
  });

  it("refuses to work without a user, an ID or a whole positive amount", async () => {
    const service = credits(testDb.database);
    await expect(service.balance("", december)).rejects.toThrow("invalid_credit_user");
    await expect(service.reserve("", "job", december)).rejects.toThrow("invalid_credit_user");
    await expect(service.reserve("alice", "", december)).rejects.toThrow("invalid_credit_reservation");
    for (const amount of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) await expect(service.reserve("alice", "job", december, amount)).rejects.toThrow("invalid_credit_reservation");
    expect(await rows()).toEqual([]);
  });

  it("reports every failed statement with the database's own error", async () => {
    await addStyle();
    await addPortrait("portrait_private", "user_private", "uploading");
    const failure = new Error("D1_ERROR: planted");
    /** A ledger whose statement number `failing` fails. */
    const failingAt = (failing: number) => {
      let count = 0;
      const database = interceptD1(testDb.database, () => true, async execute => { if (count++ === failing) throw failure; return execute(); });
      return { service: credits(database), get count() { return count; } };
    };
    type Ledger = ReturnType<typeof credits>;
    const calls: [string, number, (service: Ledger) => Promise<unknown>][] = [
      ["balance", 2, service => service.balance("user_private", december)],
      ["reserve", 3, service => service.reserve("user_private", "known_private", december)],
      ["reserveForPortrait", 3, service => service.reserveForPortrait("user_private", "portrait_private", december, 11)],
      ["commit", 1, service => service.commit("known_private", december)],
      ["release", 1, service => service.release("known_private", december)],
    ];
    await credits(testDb.database).reserve("user_private", "known_private", december);
    for (const [name, statements, call] of calls) for (let failing = 0; failing <= statements; failing++) {
      const ledger = failingAt(failing);
      const error = await call(ledger.service).then(() => undefined, (reason: unknown) => reason);
      expect([name, failing, error]).toEqual([name, failing, failing < statements ? failure : undefined]);
      expect(ledger.count).toBe(Math.min(failing + 1, statements));
    }
  });
});

describe("GET /api/credits", () => {
  it("keeps the user ID out of the log and the response when the database fails", async () => {
    const routes = new Hono<AppEnv>();
    routes.use("*", async (c, next) => { c.set("userId", "user_private"); await next(); });
    routes.route("/api/credits", createCreditRoutes());
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await routes.request("/api/credits", {}, { DB: testDb.database })).status).toBe(200);
      for (const table of ["credit_reservations", "credit_periods"]) {
        await testDb.database.prepare(`DROP TABLE ${table}`).run();
        const response = await routes.request("/api/credits", {}, { DB: testDb.database });
        expect(response.status).toBe(500);
        expect(await response.text()).not.toContain("user_private");
        expect(errors).toHaveBeenCalledTimes(1);
        const log = Bun.inspect(errors.mock.calls);
        expect(log).toContain(`no such table: ${table}`);
        expect(log).not.toContain("user_private");
        errors.mockClear();
      }
    } finally { errors.mockRestore(); }
  });
});
