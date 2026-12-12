/** Keyset pagination for owner lists: newest first by (created_at DESC, id DESC), so pages stay stable when new rows arrive. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export type PageCursor = { createdAt: number; id: string };
export type PageQuery = { limit: number; cursor?: PageCursor };

const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0)));

/** An opaque cursor: base64url of `createdAt:id`. */
export const encodeCursor = ({ createdAt, id }: PageCursor) => toBase64Url(`${createdAt}:${id}`);

export function decodeCursor(value: string): PageCursor | undefined {
  if (!value || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return;
  try {
    const text = fromBase64Url(value);
    const split = text.indexOf(":");
    const createdAt = Number(text.slice(0, split));
    const id = text.slice(split + 1);
    if (split < 1 || !Number.isSafeInteger(createdAt) || !id) return;
    return { createdAt, id };
  } catch { return; }
}

/** Reads `?limit=` (default 20, capped at 50) and `?cursor=`; undefined means the request is invalid. */
export function parsePageQuery(limit: string | undefined, cursor: string | undefined): PageQuery | undefined {
  let size = DEFAULT_PAGE_SIZE;
  if (limit !== undefined) {
    if (!/^\d{1,4}$/.test(limit) || Number(limit) < 1) return;
    size = Math.min(Number(limit), MAX_PAGE_SIZE);
  }
  if (cursor === undefined || cursor === "") return { limit: size };
  const decoded = decodeCursor(cursor);
  return decoded && { limit: size, cursor: decoded };
}

/** Rows fetched with LIMIT limit+1: keep `limit`, and point the next cursor at the last row kept. */
export function toPage<T extends PageCursor>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}
