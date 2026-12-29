import { and, asc, desc, DrizzleQueryError, eq, lt, lte, notInArray, or } from "drizzle-orm";
import type { D1Database } from "@cloudflare/workers-types";
import type { StoryFormat } from "../../shared/story";
import { getDb } from "../db/db";
import { storyJobs } from "../db/schema";
import type { PageQuery } from "../pagination";

/** Drizzle's error quotes the bound values, so an uncaught one would log the user ID. D1's own error does not. */
const read = <T>(query: Promise<T>) => query.catch((error: unknown) => {
  throw error instanceof DrizzleQueryError && error.cause ? error.cause : error;
});

export function storyRepository(database: D1Database) {
  const db = getDb(database);
  return {
    findRequest(id: string, userId: string) {
      return read(db.select({ id: storyJobs.id, status: storyJobs.status, format: storyJobs.format, mood: storyJobs.mood })
        .from(storyJobs).where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId))).get());
    },
    /** The owner's stories, newest first. One row more than the page holds shows that another page follows. */
    async listPage(userId: string, { limit, cursor }: PageQuery) {
      const rows = await read(db.select({
        id: storyJobs.id, format: storyJobs.format, mood: storyJobs.mood, status: storyJobs.status, stage: storyJobs.stage,
        createdAt: storyJobs.createdAt, theme: storyJobs.theme, storyPreview: storyJobs.storyPreview, hasPhoto: storyJobs.hasPhoto,
      }).from(storyJobs)
        .where(and(eq(storyJobs.userId, userId), cursor && or(
          lt(storyJobs.createdAt, cursor.createdAt),
          and(eq(storyJobs.createdAt, cursor.createdAt), lt(storyJobs.id, cursor.id)),
        )))
        .orderBy(desc(storyJobs.createdAt), desc(storyJobs.id)).limit(limit + 1).all());
      return rows.map(row => ({ ...row, format: row.format as StoryFormat }));
    },
    /** The format of the owner's finished story, or undefined when there is none. */
    async readyFormat(id: string, userId: string) {
      const job = await read(db.select({ format: storyJobs.format }).from(storyJobs)
        .where(and(eq(storyJobs.id, id), eq(storyJobs.userId, userId), eq(storyJobs.status, "ready"))).get());
      return job?.format as StoryFormat | undefined;
    },
    /** Unfinished stories whose next step is due, longest wait first. */
    async dueIds(timestamp: number) {
      const rows = await read(db.select({ id: storyJobs.id }).from(storyJobs)
        .where(and(notInArray(storyJobs.status, ["ready", "failed", "unknown"]), lte(storyJobs.dueAt, timestamp)))
        .orderBy(asc(storyJobs.dueAt)).limit(30).all());
      return rows.map(row => row.id);
    },
  };
}
