import { beforeEach, describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { portraitRepository } from "./repository";

const now = 1_800_000_000_000;
const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const outcomes = [["completed", "committed"], ["expired", "committed"], ["failed", "released"]] as const;

describe("ending a portrait", () => {
  const test = useTestDatabase();
  let repo: ReturnType<typeof portraitRepository>;
  const run = (sql: string, ...values: unknown[]) => test.database.prepare(sql).bind(...values).run();
  const portrait = (name = id) => test.database.prepare("SELECT * FROM portrait_generations WHERE id=?").bind(name).first();
  const reservations = async () => (await test.database.prepare("SELECT generation_id,status,amount FROM credit_reservations ORDER BY generation_id").all()).results
    .map(row => [row.generation_id, row.status, row.amount]);
  const settledAt = (name = id) => test.database.prepare("SELECT updated_at FROM credit_reservations WHERE generation_id=?").bind(name).first("updated_at");
  const add = (name: string, user: string, values: { status?: string; token?: string | null; until?: number | null; error?: string | null } = {}) =>
    run(`INSERT INTO portrait_generations (id,user_id,idempotency_key,style_id,model_id,status,input_key,input_type,lease_token,lease_until,error_code,created_at,updated_at)
      VALUES (?,?,?,1,'m',?,'k','image/jpeg',?,?,?,1,2)`, name, user, name, values.status ?? "processing", values.token === undefined ? "lease" : values.token, values.until ?? null, values.error ?? null);
  const reserve = (reservation: string, user = "owner", status = "reserved", amount = 3) =>
    run("INSERT INTO credit_reservations (generation_id,user_id,month,status,amount,created_at,updated_at) VALUES (?,?,'2027-01',?,?,0,0)", reservation, user, status, amount);

  beforeEach(async () => {
    repo = portraitRepository(test.database);
    await run("INSERT INTO portrait_styles (id,slug,name,description,prompt) VALUES (1,'s','n','d','p')");
  });

  for (const [status, credit] of outcomes) {
    it(`ends a portrait as ${status} and marks only its own credits as ${credit}`, async () => {
      await add(other, "owner"); // the same owner and lease
      await add(id, "owner");
      const before = await portrait(other);
      for (const name of [id, other, `${id}:1`, `story:${id}`]) await reserve(name);
      const start = Date.now();
      expect(await repo.finish(id, "processing", { status, errorCode: "code", leaseToken: null, updatedAt: now }, { leaseToken: "lease" })).toBe(true);
      expect(await portrait()).toMatchObject({ status, error_code: "code", lease_token: null, updated_at: now });
      expect(await portrait(other)).toEqual(before);
      expect(await reservations()).toEqual([[id, credit, 3], [`${id}:1`, "reserved", 3], [other, "reserved", 3], [`story:${id}`, "reserved", 3]]);
      expect(await settledAt()).toBeGreaterThanOrEqual(start);
      expect(await settledAt()).toBeLessThanOrEqual(Date.now());
    });

    it(`settles a reservation left behind by a portrait that is ${status}, once and as ${credit}`, async () => {
      await add(id, "owner", { status });
      await add(other, "owner", { status });
      await reserve(id);
      await reserve(other);
      const before = await portrait();
      for (const wrong of outcomes.filter(([name]) => name !== status)) await repo.reconcileCredits(id, wrong[0]); // no longer its state
      expect(await reservations()).toEqual([[id, "reserved", 3], [other, "reserved", 3]]);
      await repo.reconcileCredits(id, status);
      expect(await reservations()).toEqual([[id, credit, 3], [other, "reserved", 3]]);
      expect(await settledAt()).toBeGreaterThan(0);
      await run("UPDATE credit_reservations SET updated_at=5");
      await repo.reconcileCredits(id, status);
      expect(await settledAt()).toBe(5);
      expect(await portrait()).toEqual(before);
    });
  }

  it("leaves the credits of an unfinished portrait reserved", async () => {
    for (const status of ["uploading", "queued", "submitting", "processing", "unknown"]) {
      await add(status, "owner", { status });
      await reserve(status);
      await repo.reconcileCredits(status, status);
    }
    expect((await reservations()).map(([, status]) => status)).toEqual(Array(5).fill("reserved"));
  });

  for (const settled of ["committed", "released"]) it(`never changes a reservation that is already ${settled}`, async () => {
    for (const [status] of outcomes) {
      await add(status, "owner");
      await reserve(status, "owner", settled);
      expect(await repo.finish(status, "processing", { status, updatedAt: now })).toBe(true);
      await repo.reconcileCredits(status, status);
      expect([(await portrait(status))?.status, await settledAt(status)]).toEqual([status, 0]);
    }
    expect((await reservations()).map(([, status]) => status)).toEqual(Array(3).fill(settled));
  });

  it("never settles another user's reservation under the portrait's ID", async () => {
    await add(id, "owner");
    await reserve(id, "stranger");
    expect(await repo.finish(id, "processing", { status: "completed", updatedAt: now })).toBe(true);
    await repo.reconcileCredits(id, "completed");
    expect(await reservations()).toEqual([[id, "reserved", 3]]);
  });

  const refused: [string, Parameters<typeof add>[2], Parameters<ReturnType<typeof portraitRepository>["finish"]>[3]][] = [
    ["another worker has the lease", {}, { leaseToken: "stale" }],
    ["the lease was given up", { token: null }, { leaseToken: "lease" }],
    ["the state has moved on", { status: "queued" }, { leaseToken: "lease" }],
    ["the portrait has already ended", { status: "failed" }, { leaseToken: "lease" }],
    ["the lease has not expired yet", { until: now }, { leaseExpiredBefore: now }],
    ["the lease is still running", { until: now }, { leaseAvailableBefore: now }],
    ["another error was recorded", { error: "second" }, { expectedErrorCode: "first" }],
    ["an error was recorded", { error: "second" }, { expectedErrorCode: null }],
  ];
  for (const [name, values, guard] of refused) it(`changes neither the portrait nor its credits when ${name}`, async () => {
    await add(id, "owner", values);
    await reserve(id);
    const before = await portrait();
    expect(await repo.finish(id, "processing", { status: "completed", updatedAt: now }, guard)).toBe(false);
    expect(await portrait()).toEqual(before);
    expect(await reservations()).toEqual([[id, "reserved", 3]]);
    expect(await settledAt()).toBe(0);
  });

  it("lets one of ten simultaneous endings win, and settles the credits its way", async () => {
    await add(id, "owner");
    await reserve(id);
    const results = await Promise.all(Array.from({ length: 10 }, async (_, index) => {
      const status = index % 2 ? "completed" as const : "failed" as const;
      return { status, won: await repo.finish(id, "processing", { status, updatedAt: now + index }, { leaseToken: "lease" }) };
    }));
    const winners = results.filter(({ won }) => won);
    expect(winners).toHaveLength(1);
    expect((await portrait())?.status).toBe(winners[0].status);
    expect(await reservations()).toEqual([[id, winners[0].status === "completed" ? "committed" : "released", 3]]);
  });

  it("reports the portrait's change when there are no credits to settle", async () => {
    await add(id, "owner");
    expect(await repo.finish(id, "processing", { status: "failed", updatedAt: now })).toBe(true);
    expect((await portrait())?.status).toBe("failed");
  });

  for (const table of ["credit_reservations", "portrait_generations"]) it(`changes neither the portrait nor its credits when the write to ${table} fails`, async () => {
    await add(id, "owner");
    await reserve(id);
    const before = await portrait();
    await run(`CREATE TRIGGER test_crash BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'test crash'); END`);
    await expect(repo.finish(id, "processing", { status: "completed", updatedAt: now })).rejects.toThrow("test crash");
    expect(await portrait()).toEqual(before);
    expect(await reservations()).toEqual([[id, "reserved", 3]]);
    await run("DROP TRIGGER test_crash");
    expect(await repo.finish(id, "processing", { status: "completed", updatedAt: now })).toBe(true);
    expect(await reservations()).toEqual([[id, "committed", 3]]);
  });

  it("reports a failed settlement with D1's own error, without the values that were sent", async () => {
    await run("DROP TABLE credit_reservations");
    for (const write of [() => repo.finish(id, "processing", { status: "failed", updatedAt: now }), () => repo.reconcileCredits(id, "failed")]) {
      const error = await write().then(() => undefined, (reason: unknown) => reason);
      expect((error as Error).message).toStartWith("D1_ERROR: no such table");
    }
  });
});

describe("reading a portrait", () => {
  const test = useTestDatabase();

  it("reports a failure with D1's own error, without the values that were sent", async () => {
    await test.database.prepare("DROP TABLE portrait_generations").run();
    const error = await portraitRepository(test.database).get(id).then(() => undefined, (reason: unknown) => reason);
    expect((error as Error).message).toStartWith("D1_ERROR: no such table");
  });
});

describe("a failing database", () => {
  const test = useTestDatabase();
  const secret = "user_private";
  const row = { id, userId: secret, idempotencyKey: `${secret}:key`, styleId: 1, modelId: "m", status: "queued", inputKey: secret, inputType: "image/jpeg", createdAt: 1, updatedAt: 1 };
  const failure = (query: PromiseLike<unknown>) => Promise.resolve(query).then(() => undefined, (reason: unknown) => reason as Error);

  it("is reported by every query with D1's own error, without the values that were sent", async () => {
    const repo = portraitRepository(test.database);
    for (const table of ["portrait_generations", "portrait_styles"]) await test.database.prepare(`DROP TABLE ${table}`).run();
    const queries: [string, () => PromiseLike<unknown>][] = [
      ["findByKey", () => repo.findByKey(`${secret}:key`)], ["getStyle", () => repo.getStyle(7_654_321)], ["activeStyle", () => repo.activeStyle(7_654_321)],
      ["insert", () => repo.insert(row)], ["transition", () => repo.transition(id, "queued", { inputKey: secret }, { leaseToken: secret })], ["listAfter", () => repo.listAfter(secret)],
    ];
    for (const [name, query] of queries) {
      const error = await failure(query());
      expect([name, error?.message]).toEqual([name, expect.stringMatching(/^D1_ERROR: no such table/)]);
      for (const sent of [secret, "7654321", id]) expect(Bun.inspect(error)).not.toContain(sent);
    }
  });

  it("names only the column when a second portrait has the same key", async () => {
    const repo = portraitRepository(test.database);
    await test.database.prepare("INSERT INTO portrait_styles (id,slug,name,description,prompt) VALUES (1,'s','n','d','p')").run();
    await repo.insert(row);
    const error = await failure(repo.insert({ ...row, id: other }));
    expect(error?.message).toStartWith("D1_ERROR: UNIQUE constraint failed: portrait_generations.idempotency_key");
    expect(Bun.inspect(error)).not.toContain(secret);
  });
});

describe("removing a portrait", () => {
  const test = useTestDatabase();

  it("removes it only for its owner, and says whether it did", async () => {
    const repo = portraitRepository(test.database);
    await test.database.prepare("INSERT INTO portrait_styles (id,slug,name,description,prompt) VALUES (1,'s','n','d','p')").run();
    for (const name of [id, other]) await repo.insert({ id: name, userId: "owner", idempotencyKey: name, styleId: 1, modelId: "m", status: "completed", inputKey: "k", inputType: "image/jpeg", createdAt: 1, updatedAt: 1 });
    const left = async () => (await test.database.prepare("SELECT id FROM portrait_generations ORDER BY id").all()).results.map(row => row.id);
    expect(await repo.removeOwned(id, "stranger")).toBe(false);
    expect(await left()).toEqual([id, other]);
    expect(await repo.removeOwned(id, "owner")).toBe(true);
    expect(await left()).toEqual([other]);
    expect(await repo.removeOwned(id, "owner")).toBe(false);
  });
});
