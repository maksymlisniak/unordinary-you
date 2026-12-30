import { and, asc, desc, eq, getTableColumns, gt, inArray, lt, lte, notExists, notInArray, or, sql } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import type { StoryFormat } from "../../shared/story";
import { credits } from "../credits";
import { getDb, withD1Errors } from "../db/db";
import { storyJobs } from "../db/schema";
import type { PageQuery } from "../pagination";

/** What a worker leaves behind when it gives up its lease. */
type Change = { advance: boolean; dueAt: number; providerId: string | null; attempts: number };
export type StepStatus = "pending" | "processing";
export type FinalStatus = "ready" | "failed" | "unknown";
export const finalStatuses: string[] = ["ready", "failed", "unknown"] satisfies FinalStatus[];
const activeStatuses = ["uploading", "pending", "submitting", "processing"];
export const storyReservationId = (id: string) => `story:${id}`;

/** What the owner sees of a story in a list or when it is opened. */
const summary = {
  id: storyJobs.id, format: storyJobs.format, mood: storyJobs.mood, status: storyJobs.status, stage: storyJobs.stage,
  createdAt: storyJobs.createdAt, theme: storyJobs.theme, storyPreview: storyJobs.storyPreview, hasPhoto: storyJobs.hasPhoto,
};

/** Every change of a leased job names its lease, so a worker that lost it changes nothing. Changes return whether they happened. */
export function storyRepository(database: D1Database) {
  const db = getDb(database);
  const ledger = credits(database);
  /** The ID is taken, or the user already has a story in the making. */
  const conflicting = (id: string, userId: string) =>
    or(eq(storyJobs.id, id), and(eq(storyJobs.userId, userId), inArray(storyJobs.status, activeStatuses)));
  const leased = (id: string, lease: string) => and(eq(storyJobs.id, id), eq(storyJobs.leaseId, lease));
  const move = (id: string, lease: string, status: StepStatus | FinalStatus, { advance, dueAt, providerId, attempts }: Change) =>
    // The stage counts up in the database, never from a value read earlier.
    db.update(storyJobs).set({ status, stage: sql`${storyJobs.stage} + ${Number(advance)}`, dueAt, providerId, attempts, leaseId: null })
      .where(leased(id, lease));
  return {
    findRequest(id: string, userId: string) {
      return withD1Errors(db.select({ id: storyJobs.id, status: storyJobs.status, format: storyJobs.format, mood: storyJobs.mood })
        .from(storyJobs).where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId))).get());
    },
    async hasConflict(id: string, userId: string) {
      return Boolean(await withD1Errors(db.select({ id: storyJobs.id }).from(storyJobs).where(conflicting(id, userId)).limit(1).get()));
    },
    /** The same check for the statement that reserves a new story's credits. */
    noConflictCondition(id: string, userId: string) {
      return notExists(db.select({ id: storyJobs.id }).from(storyJobs).where(conflicting(id, userId)));
    },
    /**
     * Built, not run: it belongs right after the reservation in one batch. It inserts only when the statement before it
     * changed one row and the owner's reservation is there.
     */
    insertStatement(row: typeof storyJobs.$inferSelect, reservationId: string) {
      // Drizzle inserts into every column in the order of the schema, so the values are listed in that order too.
      const values = Object.entries(getTableColumns(storyJobs)).map(([name, column]) => sql.param(row[name as keyof typeof row], column));
      return db.insert(storyJobs).select(sql`select ${sql.join(values, sql`, `)} where changes() = 1 and ${ledger.reservedCondition(reservationId, row.userId)}`);
    },
    /** The owner's stories, newest first. One row more than the page holds shows that another page follows. */
    async listPage(userId: string, { limit, cursor }: PageQuery) {
      const rows = await withD1Errors(db.select(summary).from(storyJobs)
        .where(and(eq(storyJobs.userId, userId), cursor && or(
          lt(storyJobs.createdAt, cursor.createdAt),
          and(eq(storyJobs.createdAt, cursor.createdAt), lt(storyJobs.id, cursor.id)),
        )))
        .orderBy(desc(storyJobs.createdAt), desc(storyJobs.id)).limit(limit + 1).all());
      return rows.map(row => ({ ...row, format: row.format as StoryFormat }));
    },
    /** One story of its owner, in the shape of the list; undefined when it is missing or someone else's. */
    async owned(id: string, userId: string) {
      const row = await withD1Errors(db.select(summary).from(storyJobs).where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId))).get());
      return row && { ...row, format: row.format as StoryFormat };
    },
    /** The format of the owner's finished story, or undefined when there is none. */
    async readyFormat(id: string, userId: string) {
      const job = await withD1Errors(db.select({ format: storyJobs.format }).from(storyJobs)
        .where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId), eq(storyJobs.status, "ready"))).get());
      return job?.format as StoryFormat | undefined;
    },
    /** Unfinished stories whose next step is due, longest wait first. */
    async dueIds(timestamp: number) {
      const rows = await withD1Errors(db.select({ id: storyJobs.id }).from(storyJobs)
        .where(and(notInArray(storyJobs.status, finalStatuses), lte(storyJobs.dueAt, timestamp)))
        .orderBy(asc(storyJobs.dueAt)).limit(30).all());
      return rows.map(row => row.id);
    },
    /** Gives a due, unfinished job to one worker for three minutes. Undefined when another worker has it or nothing is due. */
    async claim(id: string, lease: string, timestamp: number) {
      const job = await withD1Errors(db.update(storyJobs).set({ leaseId: lease, dueAt: timestamp + 180_000 })
        .where(and(eq(storyJobs.id, id), lte(storyJobs.dueAt, timestamp), notInArray(storyJobs.status, finalStatuses)))
        .returning({
          id: storyJobs.id, format: storyJobs.format, stage: storyJobs.stage, status: storyJobs.status,
          providerId: storyJobs.providerId, attempts: storyJobs.attempts,
        }).get());
      return job && { ...job, format: job.format as StoryFormat };
    },
    async queueUploaded(id: string, userId: string, timestamp: number) {
      const { meta } = await withD1Errors(db.update(storyJobs).set({ status: "pending", dueAt: timestamp })
        .where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId), eq(storyJobs.status, "uploading"))).run());
      return meta.changes > 0;
    },
    /** Must succeed right before a paid request, with the time at that moment: a worker whose lease ran out may not send one. */
    async markSubmitting(id: string, lease: string, task: string, timestamp: number) {
      const { meta } = await withD1Errors(db.update(storyJobs).set({ status: "submitting", providerId: task })
        .where(and(leased(id, lease), gt(storyJobs.dueAt, timestamp))).run());
      return meta.changes > 0;
    },
    async markProcessing(id: string, lease: string) {
      const { meta } = await withD1Errors(db.update(storyJobs).set({ status: "processing", providerId: null }).where(leased(id, lease)).run());
      return meta.changes > 0;
    },
    async transition(id: string, lease: string, { status, ...change }: Change & { status: StepStatus }) {
      const { meta } = await withD1Errors(move(id, lease, status, change).run());
      return meta.changes > 0;
    },
    /** Ends the job and settles its credits together. Credits go first: ending the job clears the lease that both check. */
    async finish(id: string, lease: string, { status, settledAt, ...change }: Change & { status: FinalStatus; settledAt: number }) {
      const [, { meta }] = await withD1Errors(db.batch([
        ledger.settlement({
          reservationId: storyReservationId(id),
          legacyPattern: `${storyReservationId(id)}:[0-9]*`,
          outcome: status === "ready" ? "committed" : "released",
          timestamp: settledAt,
          owner: db.select({ userId: storyJobs.userId }).from(storyJobs).where(leased(id, lease)),
        }),
        move(id, lease, status, change),
      ]));
      return meta.changes > 0;
    },
    async ownedStatus(id: string, userId: string) {
      const job = await withD1Errors(db.select({ status: storyJobs.status }).from(storyJobs)
        .where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId))).get());
      return job?.status;
    },
    /** Up to `limit` of the user's stories, in any state, with what a purge needs. */
    ownedBatch(userId: string, limit: number) {
      return withD1Errors(db.select({ id: storyJobs.id, status: storyJobs.status }).from(storyJobs)
        .where(eq(storyJobs.userId, userId)).limit(limit).all());
    },
    /** Delete its files first: without the row nothing leads to them. */
    async removeOwned(id: string, userId: string) {
      const { meta } = await withD1Errors(db.delete(storyJobs).where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId))).run());
      return meta.changes > 0;
    },
  };
}
