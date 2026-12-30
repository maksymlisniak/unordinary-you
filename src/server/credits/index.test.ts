import { describe, expect, it, spyOn } from "bun:test";
import type { D1Database } from "@cloudflare/workers-types";
import { Hono } from "hono";
import { useTestDatabase } from "../../../test/database";
import { interceptD1 } from "../../../test/intercept-d1";
import { eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db/db";
import { creditPeriods, portraitGenerations } from "../db/schema";
import type { AppEnv } from "../middlewares/auth";
import { portraitRepository } from "../portrait/repository";
import { credits, type CreditLedger } from "./index";
import { monthlyCreditAllowance } from "./config";
import { createCreditRoutes } from "./routes";

const testDb = useTestDatabase();
const december = Date.UTC(2026, 11, 31, 23, 59, 59);
const january = Date.UTC(2027, 0, 1);

type Ledger = CreditLedger;
const reserve = (service: Ledger, userId: string, reservationId: string, timestamp: number, amount = 1, guard?: SQL) =>
  service.reserve({ userId, reservationId, amount, timestamp, guard });
const reserveForPortrait = (service: Ledger, userId: string, id: string, amount: number) =>
  reserve(service, userId, id, december, amount, portraitRepository(testDb.database).uploadingCondition(id, userId));
/** Settles as `user`, who has a period in these tests. */
const settle = (service: Ledger, reservationId: string, outcome: "committed" | "released", timestamp: number, user = "alice") => service.settlement({
  reservationId, outcome, timestamp,
  owner: getDb(testDb.database).select({ userId: creditPeriods.userId }).from(creditPeriods).where(eq(creditPeriods.userId, user)).limit(1),
}).run();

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
    const outcomes = await Promise.all(Array.from({ length: 12 }, (_, n) => reserve(service, "alice", `job-${n}`, december)));
    expect(outcomes.filter((result) => result === "reserved")).toHaveLength(10);
    expect(outcomes.filter((result) => result === "insufficient")).toHaveLength(2);
    expect(await service.balance("alice", december)).toMatchObject({ available: 0, reserved: 10, spent: 0 });
    expect(await service.balance("bob", december)).toMatchObject({ available: 10 });
  });
  it("uses the configured allowance for new periods and preserves existing ones", async () => {
    const first = credits(testDb.database, "5");
    await reserve(first, "alice", "old-job", december);
    const updated = credits(testDb.database, "2");
    expect(await updated.balance("alice", december)).toMatchObject({ allowance: 5, available: 4 });
    expect(await updated.balance("bob", december)).toMatchObject({ allowance: 2, available: 2 });
    expect(await updated.balance("alice", january)).toMatchObject({ allowance: 2, available: 2 });
    const disabled = credits(testDb.database, "0");
    expect(await disabled.balance("carol", january)).toMatchObject({ allowance: 0, available: 0 });
    expect(await reserve(disabled, "carol", "blocked", january)).toBe("insufficient");
    await settle(credits(testDb.database, "invalid"), "old-job", "released", january);
    expect(await updated.balance("alice", december)).toMatchObject({ allowance: 5, available: 5, reserved: 0 });
    await expect(credits(testDb.database, "invalid").balance("dave", january)).rejects.toThrow("invalid_monthly_credits");
  });
  it("settles and releases a reservation only once", async () => {
    const service = credits(testDb.database);
    await reserve(service, "alice", "success", december);
    await reserve(service, "alice", "failed", december);
    expect(await reserve(service, "alice", "success", december)).toBe("reserved");
    await Promise.all([settle(service, "success", "committed", december), settle(service, "success", "committed", december), settle(service, "failed", "released", december), settle(service, "failed", "released", december)]);
    await settle(service, "success", "released", december);
    await settle(service, "failed", "committed", december);
    expect(await service.balance("alice", december)).toMatchObject({ available: 9, reserved: 0, spent: 1 });
    await expect(reserve(service, "alice", "failed", december)).rejects.toThrow("credit_reservation_released");
    await expect(reserve(service, "bob", "success", december)).rejects.toThrow("credit_reservation_owner_mismatch");
    await expect(reserve(service, "bob", "failed", december)).rejects.toThrow("credit_reservation_owner_mismatch");
  });
  it("keeps an in-flight reservation in its original UTC month", async () => {
    const service = credits(testDb.database);
    await reserve(service, "alice", "december-job", december);
    expect(await service.balance("alice", january)).toMatchObject({ month: "2027-01", available: 10, reserved: 0, spent: 0 });
    await settle(service, "december-job", "committed", january);
    expect(await service.balance("alice", december)).toMatchObject({ available: 9, spent: 1 });
    expect(await service.balance("alice", january)).toMatchObject({ available: 10, spent: 0 });
    expect(await reserve(service, "alice", "december-job", january)).toBe("reserved");
  });
  it("starts a month with the full allowance after everything was spent the month before", async () => {
    const service = credits(testDb.database);
    expect(await reserve(service, "alice", "december-job", december, 10)).toBe("reserved");
    await settle(service, "december-job", "committed", december);
    expect(await reserve(service, "alice", "too-much", december)).toBe("insufficient");
    expect(await reserve(service, "alice", "january-job", january, 10)).toBe("reserved");
  });
  it("lets released credits be reserved again", async () => {
    const service = credits(testDb.database);
    expect(await reserve(service, "alice", "failed-job", december, 10)).toBe("reserved");
    await settle(service, "failed-job", "released", december);
    expect(await reserve(service, "alice", "next-job", december, 10)).toBe("reserved");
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
    expect(await reserve(service, "alice", "one-too-many", december, 6)).toBe("insufficient");
    expect(await rows()).toEqual(before);
    expect(await reserve(service, "alice", "exact", december, 5)).toBe("reserved");
    expect(await reserve(service, "alice", "after", december, 1)).toBe("insufficient");
  });

  it("records who reserved how much, when and for which month", async () => {
    const service = credits(testDb.database, "9");
    expect(await reserve(service, "alice", "job", december, 4)).toBe("reserved");
    expect(await rows()).toEqual([{ generation_id: "job", user_id: "alice", month: "2026-12", status: "reserved", amount: 4, created_at: december, updated_at: december }]);
    expect(await rows("credit_periods")).toEqual([{ user_id: "alice", month: "2026-12", allowance: 9, created_at: december }]);
  });

  it("reserves an ID once when it is requested ten times at once, with credits left", async () => {
    const service = credits(testDb.database, "100");
    const results = await Promise.all(Array.from({ length: 10 }, () => reserve(service, "alice", "same", december, 3)));
    expect(results).toEqual(Array(10).fill("reserved"));
    expect(await service.balance("alice", december)).toMatchObject({ available: 97, reserved: 3 });
    expect(await reserve(service, "alice", "same", january, 50)).toBe("reserved"); // The first amount and month stay.
    expect(await rows()).toMatchObject([{ amount: 3, month: "2026-12" }]);
  });

  it("never spends more than the allowance when reservations of different sizes arrive at once", async () => {
    const service = credits(testDb.database, "20");
    const amounts = [7, 3, 5, 4, 1, 6, 2, 7, 5, 3, 4, 1];
    const results = await Promise.all(amounts.map((amount, index) => reserve(service, "alice", `job-${index}`, december, amount)));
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
      expect([status, await reserveForPortrait(service, "alice", status, 1)]).toEqual([status, "insufficient"]);
    }
    expect(await reserveForPortrait(service, "alice", "missing", 1)).toBe("insufficient");
    expect(await reserveForPortrait(service, "alice", "bobs", 1)).toBe("insufficient");
    expect(await rows()).toEqual([]);
    expect(await reserveForPortrait(service, "alice", "uploading", 11)).toBe("insufficient");
    expect(await reserveForPortrait(service, "alice", "uploading", 10)).toBe("reserved");
    expect(await rows()).toMatchObject([{ generation_id: "uploading", user_id: "alice", amount: 10 }]);
  });

  it("settles only the named reservation, and dates it once", async () => {
    const service = credits(testDb.database);
    for (const id of ["spent", "returned", "waiting"]) await reserve(service, "alice", id, december, 2);
    await settle(service, "spent", "committed", 10);
    await settle(service, "returned", "released", 20);
    const settled = [["returned", "released", 20], ["spent", "committed", 10], ["waiting", "reserved", december]];
    const state = async () => (await rows()).map(row => [row.generation_id, row.status, row.updated_at]);
    expect(await state()).toEqual(settled);
    for (const id of ["spent", "returned", "missing"]) { await settle(service, id, "committed", 30); await settle(service, id, "released", 40); }
    expect(await state()).toEqual(settled);
    expect((await rows()).map(row => [row.amount, row.created_at])).toEqual(Array(3).fill([2, december]));
  });

  it("settles for the user of the job only, and not at all without a job", async () => {
    await addStyle();
    await addPortrait("job", "alice", "processing");
    const service = credits(testDb.database), db = getDb(testDb.database);
    await addReservation("job", "alice", "2026-12", "reserved", 3);
    await addReservation("bobs", "bob", "2026-12", "reserved", 3);
    const before = await rows();
    const settlement = (reservationId: string, job: string) => service.settlement({
      reservationId, outcome: "committed", timestamp: 9,
      owner: db.select({ userId: portraitGenerations.userId }).from(portraitGenerations).where(eq(portraitGenerations.id, job)),
    }).run();
    expect((await settlement("job", "missing")).meta.changes).toBe(0);
    expect((await settlement("bobs", "job")).meta.changes).toBe(0);
    expect(await rows()).toEqual(before);
    expect((await settlement("job", "job")).meta.changes).toBe(1);
    expect((await settlement("job", "job")).meta.changes).toBe(0);
    expect(await rows()).toEqual([before[0], { ...before[1], status: "committed", updated_at: 9 }]);
  });

  it("settles old unit reservations only by the pattern it is given", async () => {
    const service = credits(testDb.database), db = getDb(testDb.database);
    await addPeriod("alice", "2026-12", 10);
    for (const id of ["a", "a:1", "a:12", "a:x", "b:1"]) await addReservation(id, "alice", "2026-12", "reserved", 1);
    const owner = db.select({ userId: creditPeriods.userId }).from(creditPeriods);
    const left = async () => (await rows()).filter(row => row.status === "reserved").map(row => row.generation_id);
    await service.settlement({ reservationId: "a", outcome: "released", timestamp: 9, owner }).run();
    expect(await left()).toEqual(["a:1", "a:12", "a:x", "b:1"]);
    await service.settlement({ reservationId: "a", legacyPattern: "a:[0-9]*", outcome: "released", timestamp: 9, owner }).run();
    expect(await left()).toEqual(["a:x", "b:1"]);
  });

  it("knows an ID that was ever reserved, and who holds it now", async () => {
    const service = credits(testDb.database), db = getDb(testDb.database);
    await addPeriod("alice", "2026-12", 10);
    const held = async (id: string, user: string) => (await db.select({ month: creditPeriods.month }).from(creditPeriods).where(service.reservedCondition(id, user)).all()).length === 1;
    expect([await service.hasReservation("reserved"), await held("reserved", "alice")]).toEqual([false, false]);
    for (const status of ["reserved", "committed", "released"]) {
      await addReservation(status, "alice", "2026-12", status, 1);
      expect([status, await service.hasReservation(status), await held(status, "alice"), await held(status, "bob")]).toEqual([status, true, status === "reserved", false]);
    }
    expect(await service.hasReservation("reserve")).toBe(false);
  });

  it("runs the caller's statement right after the reservation, and keeps both or neither", async () => {
    await addStyle();
    const service = credits(testDb.database), db = getDb(testDb.database);
    const portrait = (id: string) => db.insert(portraitGenerations).select(sql`select ${id}, 'alice', ${id}, 1, 'm', 'uploading', 'k', 't', null, null, null, null, null, 0, 0, null, null where changes() = 1`);
    const reserveWith = (reservationId: string, amount: number, statement = portrait(reservationId), guard?: SQL) =>
      service.reserveWith({ userId: "alice", reservationId, amount, timestamp: december, statement, guard });
    const saved = async () => [(await rows()).map(row => [row.generation_id, row.amount]), (await rows("portrait_generations")).map(row => row.id)];
    expect(await reserveWith("first", 4)).toBe(true);
    const first = [[["first", 4]], ["first"]];
    expect(await saved()).toEqual(first);
    expect(await reserveWith("first", 1)).toBe(false); // the ID is taken
    expect(await reserveWith("too-much", 7)).toBe(false);
    expect(await reserveWith("guarded", 1, portrait("guarded"), sql`1 = 0`)).toBe(false);
    expect(await saved()).toEqual(first);
    await expect(reserveWith("second", 1, portrait("first"))).rejects.toThrow("UNIQUE");
    expect(await saved()).toEqual(first);
    // It reports the statement's change, not the reservation's.
    expect(await reserveWith("alone", 1, db.insert(portraitGenerations).select(sql`select * from portrait_generations where 0`))).toBe(false);
    expect(await saved()).toEqual([[["alone", 1], ["first", 4]], ["first"]]);
  });

  it("reserves for the month and time it is given, not for the current ones", async () => {
    const past = Date.UTC(2026, 5, 30, 23, 59, 59), db = getDb(testDb.database);
    const statement = db.insert(creditPeriods).values({ userId: "bob", month: "2026-01", allowance: 1, createdAt: 0 });
    expect(await credits(testDb.database).reserveWith({ userId: "alice", reservationId: "job", amount: 2, timestamp: past, statement })).toBe(true);
    expect(await rows()).toMatchObject([{ generation_id: "job", month: "2026-06", created_at: past, updated_at: past }]);
    expect(await rows("credit_periods")).toMatchObject([{ user_id: "alice", month: "2026-06", created_at: past }, { user_id: "bob" }]);
  });

  it("removes one user's credit records", async () => {
    const service = credits(testDb.database);
    for (const user of ["alice", "bob"]) for (const month of ["2026-11", "2026-12"]) {
      await addPeriod(user, month, 10);
      await addReservation(`${user}-${month}`, user, month, "committed", 1);
    }
    await service.purge("alice");
    for (const table of ["credit_reservations", "credit_periods"]) expect((await rows(table)).map(row => row.user_id)).toEqual(["bob", "bob"]);
  });

  it("removes a user's credits whatever became of them, and leaves another user's", async () => {
    const service = credits(testDb.database);
    for (const user of ["alice", "bob"]) {
      await addPeriod(user, "2026-12", 10);
      for (const status of ["reserved", "committed", "released"]) await addReservation(`${user}-${status}`, user, "2026-12", status, 1);
    }
    await service.purge("alice");
    expect((await rows()).map(row => row.generation_id)).toEqual(["bob-committed", "bob-released", "bob-reserved"]);
    expect((await rows("credit_periods")).map(row => row.user_id)).toEqual(["bob"]);
  });

  it("removes both kinds of records or neither, and reports the database's own error", async () => {
    await addPeriod("user_private", "2026-12", 10);
    await addReservation("job", "user_private", "2026-12", "committed", 1);
    await testDb.database.prepare("CREATE TRIGGER test_fail BEFORE DELETE ON credit_periods BEGIN SELECT RAISE(ABORT, 'planted'); END").run();
    const error = await credits(testDb.database).purge("user_private").then(() => undefined, (reason: unknown) => reason);
    expect((error as Error).message).toStartWith("D1_ERROR: planted");
    expect([(await rows()).length, (await rows("credit_periods")).length]).toEqual([1, 1]);
  });

  it("refuses to work without a user, an ID or a whole positive amount", async () => {
    const service = credits(testDb.database);
    await expect(service.balance("", december)).rejects.toThrow("invalid_credit_user");
    await expect(reserve(service, "", "job", december)).rejects.toThrow("invalid_credit_user");
    await expect(reserve(service, "alice", "", december)).rejects.toThrow("invalid_credit_reservation");
    for (const amount of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) await expect(reserve(service, "alice", "job", december, amount)).rejects.toThrow("invalid_credit_reservation");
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
    const calls: [string, number, (service: Ledger) => Promise<unknown>][] = [
      ["balance", 2, service => service.balance("user_private", december)],
      ["reserve", 3, service => reserve(service, "user_private", "known_private", december)],
      ["reserveForPortrait", 3, service => reserveForPortrait(service, "user_private", "portrait_private", 11)],
      ["hasReservation", 1, service => service.hasReservation("known_private")],
    ];
    await reserve(credits(testDb.database), "user_private", "known_private", december);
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

/** Checked by `tsc`, never run. The batch result of these statements cannot say whether they changed a row. */
export function refusedStatements(database: D1Database) {
  const db = getDb(database), service = credits(database);
  const reservation = { userId: "alice", reservationId: "job", amount: 1, timestamp: december };
  const period = { userId: "bob", month: "2026-12", allowance: 1, createdAt: 0 };
  // @ts-expect-error a select
  void service.reserveWith({ ...reservation, statement: db.select().from(creditPeriods) });
  // @ts-expect-error an insert that returns rows
  void service.reserveWith({ ...reservation, statement: db.insert(creditPeriods).values(period).returning() });
  // @ts-expect-error an update that returns columns
  void service.reserveWith({ ...reservation, statement: db.update(creditPeriods).set(period).returning({ month: creditPeriods.month }) });
  // @ts-expect-error a delete that returns rows
  void service.reserveWith({ ...reservation, statement: db.delete(creditPeriods).returning() });
}
