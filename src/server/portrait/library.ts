import type { D1Database } from "@cloudflare/workers-types";
import { and, desc, eq, lt, or } from "drizzle-orm";
import { getDb, withD1Errors } from "../db/db";
import { portraitGenerations, portraitStyles } from "../db/schema";
import { DEFAULT_PAGE_SIZE, toPage, type PageQuery } from "../pagination";

export type PortraitLibraryStatus = "processing" | "ready" | "failed" | "expired";
export type PortraitLibraryItem = { id: string; style: { slug: string; name: string }; status: PortraitLibraryStatus; createdAt: number; hasResult: boolean };

const IN_PROGRESS = new Set(["uploading", "queued", "submitting", "processing"]);

/** A page of the owner's portrait generations for My creations, newest first: public fields only (no prompts, storage keys or provider ids). */
export async function listPortraits(database: D1Database, userId: string, page: PageQuery = { limit: DEFAULT_PAGE_SIZE }): Promise<{ items: PortraitLibraryItem[]; nextCursor: string | null }> {
  const { cursor } = page;
  const rows = await withD1Errors(getDb(database).select({
    id: portraitGenerations.id, status: portraitGenerations.status, createdAt: portraitGenerations.createdAt,
    watermarkedKey: portraitGenerations.watermarkedKey,
    slug: portraitStyles.slug, name: portraitStyles.name,
  }).from(portraitGenerations)
    .innerJoin(portraitStyles, eq(portraitStyles.id, portraitGenerations.styleId))
    .where(and(eq(portraitGenerations.userId, userId), cursor && or(
      lt(portraitGenerations.createdAt, cursor.createdAt),
      and(eq(portraitGenerations.createdAt, cursor.createdAt), lt(portraitGenerations.id, cursor.id)),
    )))
    .orderBy(desc(portraitGenerations.createdAt), desc(portraitGenerations.id)).limit(page.limit + 1).all());
  const { items, nextCursor } = toPage(rows, page.limit);
  return { nextCursor, items: items.map(row => {
    const status: PortraitLibraryStatus = row.status === "expired" ? "expired" : row.status === "completed" ? "ready" : IN_PROGRESS.has(row.status) ? "processing" : "failed";
    return { id: row.id, style: { slug: row.slug, name: row.name }, status, createdAt: row.createdAt, hasResult: status === "ready" && Boolean(row.watermarkedKey) };
  }) };
}
