import { beforeEach, describe, expect, it } from "bun:test";
import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { creditReservations } from "../db/schema";
import { storyRepository } from "./repository";

const now = 1_800_000_000_000;
const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

describe("story job state", () => {
  const test = useTestDatabase();
  let repo: ReturnType<typeof storyRepository>;
  const run = (sql: string, ...values: unknown[]) => test.database.prepare(sql).bind(...values).run();
  const job = (name = id) => test.database.prepare("SELECT status,stage,attempts,provider_id,lease_id,due_at FROM story_jobs WHERE id=?").bind(name).first();
  const reservations = async () => (await test.database.prepare("SELECT generation_id,status,updated_at FROM credit_reservations ORDER BY generation_id").all()).results
    .map(row => [row.generation_id, row.status, row.updated_at]);
  const addJob = (name: string, user: string, values: { status?: string; lease?: string | null; dueAt?: number } = {}) =>
    run("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,lease_id,due_at,created_at) VALUES (?,?,'comicBook','newsprint-pop',?,2,1,?,?,0)",
      name, user, values.status ?? "processing", values.lease === undefined ? "lease" : values.lease, values.dueAt ?? now);
  const reserve = (reservation: string, user = "owner", status = "reserved") =>
    run("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at) VALUES (?,?,'2027-01',?,0,0)", reservation, user, status);
  const final = { status: "ready", advance: true, dueAt: now, providerId: null, attempts: 0, settledAt: now + 1 } as const;

  beforeEach(() => { repo = storyRepository(test.database); });

  it("inserts a story with every value in its own column, right after its reservation", async () => {
    const row = {
      id, userId: "owner", format: "comicBook", mood: "newsprint-pop", status: "uploading", stage: 11, attempts: 12, providerId: "provider",
      leaseId: "lease", dueAt: 13, createdAt: 14, theme: "a theme", storyPreview: "a preview", hasPhoto: true,
    };
    const db = getDb(test.database);
    const insert = (values: typeof row, reservation: string) => db.batch([
      db.insert(creditReservations).values({ generationId: reservation, userId: "owner", month: "2027-01", status: "reserved", createdAt: 0, updatedAt: 0 }),
      repo.insertStatement(values, reservation),
    ]);
    expect((await insert(row, "first"))[1].meta.changes).toBe(1);
    expect((await insert({ ...row, id: other, hasPhoto: false }, "second"))[1].meta.changes).toBe(1);
    const saved = {
      id, user_id: "owner", format: "comicBook", mood: "newsprint-pop", status: "uploading", stage: 11, attempts: 12, provider_id: "provider",
      lease_id: "lease", due_at: 13, created_at: 14, theme: "a theme", story_preview: "a preview", has_photo: 1,
    };
    expect((await test.database.prepare("SELECT * FROM story_jobs ORDER BY id").all()).results).toEqual([saved, { ...saved, id: other, has_photo: 0 }]);
  });

  it("lets one of ten simultaneous claims win, and gives it the job for three minutes", async () => {
    await addJob(id, "owner", { status: "pending", lease: null });
    await addJob(other, "owner", { status: "pending", lease: null });
    const claims = await Promise.all(Array.from({ length: 10 }, async (_, index) => ({ lease: `lease-${index}`, claimed: await repo.claim(id, `lease-${index}`, now) })));
    const won = claims.filter(({ claimed }) => claimed);
    expect(won).toHaveLength(1);
    expect(won[0].claimed).toEqual({ id, format: "comicBook", stage: 2, status: "pending", providerId: null, attempts: 1 });
    expect(await job()).toMatchObject({ lease_id: won[0].lease, due_at: now + 180_000, status: "pending" });
    expect(await job(other)).toMatchObject({ lease_id: null, due_at: now });
    expect(await repo.claim(id, "early", now + 179_999)).toBeUndefined();
    expect(await repo.claim(id, "late", now + 180_000)).toMatchObject({ id });
  });

  it("claims no finished job, whatever its lease and due time", async () => {
    for (const status of ["ready", "failed", "unknown"]) {
      await addJob(status, "owner", { status, dueAt: 0 });
      expect([status, await repo.claim(status, "new", now) !== undefined]).toEqual([status, false]);
      expect(await job(status)).toMatchObject({ status, lease_id: "lease", due_at: 0 });
    }
  });

  it("queues an uploaded story of its owner only", async () => {
    await addJob(id, "owner", { status: "uploading", lease: null, dueAt: now + 180_000 });
    await addJob(other, "owner", { status: "uploading", lease: null, dueAt: 5 });
    expect(await repo.queueUploaded(id, "stranger", now)).toBe(false);
    expect(await job()).toMatchObject({ status: "uploading", due_at: now + 180_000 });
    expect(await repo.queueUploaded(id, "owner", now)).toBe(true);
    expect(await job()).toMatchObject({ status: "pending", due_at: now });
    expect(await job(other)).toMatchObject({ status: "uploading", due_at: 5 });
    await run("UPDATE story_jobs SET status='submitting' WHERE id=?", id);
    expect(await repo.queueUploaded(id, "owner", now)).toBe(false);
    expect(await job()).toMatchObject({ status: "submitting" });
  });

  it("marks a submission only for the worker that holds a lease with time left", async () => {
    await addJob(id, "owner", { dueAt: now + 1 });
    await addJob(other, "owner", { dueAt: now + 1 });
    const before = await job();
    expect(await repo.markSubmitting(id, "stale", "plan", now)).toBe(false);
    expect(await repo.markSubmitting(id, "lease", "plan", now + 1)).toBe(false);
    expect(await job()).toEqual(before);
    expect(await repo.markSubmitting(id, "lease", "plan", now)).toBe(true);
    expect(await job()).toEqual({ ...before, status: "submitting", provider_id: "plan" });
    expect(await job(other)).toEqual(before);
  });

  it("marks a saved submission as processing only for the lease holder, and keeps the lease", async () => {
    for (const name of [id, other]) {
      await addJob(name, "owner");
      await run("UPDATE story_jobs SET status='submitting',provider_id='plan' WHERE id=?", name);
    }
    const before = await job();
    expect(await repo.markProcessing(id, "stale")).toBe(false);
    expect(await job()).toEqual(before);
    expect(await repo.markProcessing(id, "lease")).toBe(true);
    expect(await job()).toEqual({ ...before, status: "processing", provider_id: null });
    expect(await job(other)).toEqual(before);
  });

  it("moves a job on only for the lease holder, from the stage in the database, and gives up the lease", async () => {
    await addJob(id, "owner");
    await addJob(other, "owner");
    const before = await job();
    const next = { status: "pending", advance: true, dueAt: now + 5, providerId: null, attempts: 0 } as const;
    expect(await repo.transition(id, "stale", next)).toBe(false);
    expect(await job()).toEqual(before);
    await run("UPDATE story_jobs SET stage=4 WHERE id=?", id);
    expect(await repo.transition(id, "lease", next)).toBe(true);
    expect(await job()).toEqual({ status: "pending", stage: 5, attempts: 0, provider_id: null, lease_id: null, due_at: now + 5 });
    await run("UPDATE story_jobs SET lease_id='lease' WHERE id=?", id);
    expect(await repo.transition(id, "lease", { ...next, status: "processing", advance: false, attempts: 3 })).toBe(true);
    expect(await job()).toMatchObject({ status: "processing", stage: 5, attempts: 3 });
    expect(await job(other)).toEqual(before);
  });

  it("changes no job and no credits when it finishes with a lost lease", async () => {
    await addJob(id, "owner");
    await reserve(`story:${id}`);
    const before = await job();
    expect(await repo.finish(id, "stale", final)).toBe(false);
    expect(await job()).toEqual(before);
    expect(await reservations()).toEqual([[`story:${id}`, "reserved", 0]]);
  });

  it("reports the job's change when there are no credits to settle", async () => {
    await addJob(id, "owner");
    expect(await repo.finish(id, "lease", final)).toBe(true);
    expect(await job()).toMatchObject({ status: "ready" });
  });

  for (const [status, credit] of [["ready", "committed"], ["failed", "released"], ["unknown", "released"]] as const) {
    it(`finishes a job as ${status} and marks its credits as ${credit}, old unit reservations too`, async () => {
      await addJob(other, "stranger"); // the same lease, and found first by a lookup without the ID
      await addJob(id, "owner");
      const before = await job(other);
      const mine = [`story:${id}`, `story:${id}:1`, `story:${id}:12`];
      const untouched = [`story:${id}:extra`, `story:${other}`, `story:${other}:1`, id];
      for (const name of [...mine, ...untouched]) await reserve(name);
      await reserve(`story:${id}:2`, "owner", "committed");
      await reserve(`story:${id}:3`, "owner", "released");
      await reserve(`story:${id}:4`, "stranger");
      expect(await repo.finish(id, "lease", { ...final, status, advance: status === "ready" })).toBe(true);
      expect(await job()).toEqual({ status, stage: status === "ready" ? 3 : 2, attempts: 0, provider_id: null, lease_id: null, due_at: now });
      expect(await job(other)).toEqual(before);
      expect(await reservations()).toEqual([
        ...mine.map(name => [name, credit, now + 1]), ...untouched.map(name => [name, "reserved", 0]),
        [`story:${id}:2`, "committed", 0], [`story:${id}:3`, "released", 0], [`story:${id}:4`, "reserved", 0],
      ].sort(([a], [b]) => a! < b! ? -1 : 1));
    });
  }

  it("settles the credits of a job whose ID has capital letters, and not those of the same ID in small letters", async () => {
    const capital = "ABCDEF01-ABCD-4ABC-8ABC-ABCDEFABCDEF", small = capital.toLowerCase();
    await addJob(capital, "owner");
    for (const name of [`story:${capital}`, `story:${capital}:1`, `story:${small}`, `story:${small}:1`]) await reserve(name);
    expect(await repo.finish(capital, "lease", final)).toBe(true);
    expect(await job(capital)).toMatchObject({ status: "ready" });
    expect(await reservations()).toEqual([
      [`story:${capital}`, "committed", now + 1], [`story:${capital}:1`, "committed", now + 1],
      [`story:${small}`, "reserved", 0], [`story:${small}:1`, "reserved", 0],
    ]);
  });

  for (const table of ["credit_reservations", "story_jobs"]) {
    it(`changes neither the job nor its credits when the write to ${table} fails`, async () => {
      await addJob(id, "owner");
      await reserve(`story:${id}`);
      const before = await job();
      await run(`CREATE TRIGGER test_crash BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'test crash'); END`);
      await expect(repo.finish(id, "lease", final)).rejects.toThrow("test crash");
      expect(await job()).toEqual(before);
      expect(await reservations()).toEqual([[`story:${id}`, "reserved", 0]]);
      await run("DROP TRIGGER test_crash");
      expect(await repo.finish(id, "lease", final)).toBe(true);
      expect(await reservations()).toEqual([[`story:${id}`, "committed", now + 1]]);
    });
  }

  it("reports a failed write with D1's own error, without the values that were sent", async () => {
    await run("DROP TABLE story_jobs");
    const change = { ...final, status: "pending" } as const;
    for (const write of [
      () => repo.hasConflict(id, "user_private"),
      () => repo.claim(id, "private-lease", now), () => repo.queueUploaded(id, "user_private", now), () => repo.markSubmitting(id, "private-lease", "plan", now),
      () => repo.markProcessing(id, "private-lease"), () => repo.transition(id, "private-lease", change), () => repo.finish(id, "private-lease", final),
    ]) {
      const error = await write().then(() => undefined, (reason: unknown) => reason);
      expect((error as Error).message).toStartWith("D1_ERROR: no such table");
    }
  });
});
