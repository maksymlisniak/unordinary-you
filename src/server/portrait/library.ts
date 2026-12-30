import type { D1Database } from "@cloudflare/workers-types";
import { DEFAULT_PAGE_SIZE, toPage, type PageQuery } from "../pagination";
import { portraitRepository } from "./repository";

export type PortraitLibraryStatus = "processing" | "ready" | "failed" | "expired";
export type PortraitLibraryItem = { id: string; style: { slug: string; name: string }; status: PortraitLibraryStatus; createdAt: number; hasResult: boolean };

const IN_PROGRESS = new Set(["uploading", "queued", "submitting", "processing"]);

/** A page of the owner's portrait generations for My creations, newest first: public fields only (no prompts, storage keys or provider ids). */
export async function listPortraits(database: D1Database, userId: string, page: PageQuery = { limit: DEFAULT_PAGE_SIZE }): Promise<{ items: PortraitLibraryItem[]; nextCursor: string | null }> {
  const rows = await portraitRepository(database).listPage(userId, page);
  const { items, nextCursor } = toPage(rows, page.limit);
  return { nextCursor, items: items.map(row => {
    const status: PortraitLibraryStatus = row.status === "expired" ? "expired" : row.status === "completed" ? "ready" : IN_PROGRESS.has(row.status) ? "processing" : "failed";
    return { id: row.id, style: { slug: row.slug, name: row.name }, status, createdAt: row.createdAt, hasResult: status === "ready" && Boolean(row.watermarkedKey) };
  }) };
}
