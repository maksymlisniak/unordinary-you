/**
 * My creations pagination: two keyset-paged sources (stories, portraits) merged newest first.
 * Each source keeps its own cursor; an item is shown only once no unloaded item from another source could sort before it,
 * so the merged order is exact across pages. Loaded items past the shown count stay buffered for the next "Load more".
 */
export const PAGE_SIZE = 20;

export type Kind = "story" | "portrait";
export type Entry<T> = { kind: Kind; job: T & { id: string; createdAt?: number } };
export type Source<T> = { items: T[]; cursor: string | null; done: boolean; started: boolean };
export type Page<T> = { items: T[]; nextCursor: string | null };

export const emptySource = <T>(): Source<T> => ({ items: [], cursor: null, done: false, started: false });

type Keyed = { kind: Kind; job: { id: string; createdAt?: number } };
/** Newest first: created_at DESC, id DESC (as the server orders), then kind for cross-source ties. */
export function compareEntries(a: Keyed, b: Keyed) {
  const time = (b.job.createdAt ?? 0) - (a.job.createdAt ?? 0);
  if (time) return time;
  if (a.job.id !== b.job.id) return a.job.id < b.job.id ? 1 : -1;
  return a.kind === b.kind ? 0 : a.kind === "story" ? -1 : 1;
}

/** Adds a fetched page to a source. */
export const appendPage = <T>(source: Source<T>, page: Page<T>): Source<T> =>
  ({ items: [...source.items, ...page.items.filter(item => !source.items.some(old => (old as { id: string }).id === (item as { id: string }).id))], cursor: page.nextCursor, done: page.nextCursor === null, started: true });

/**
 * Merges a fresh first page (from polling) into a source: rows in the fresh range are replaced (updates, new and deleted rows),
 * older loaded rows and their cursor are kept.
 */
export function refreshFirstPage<T extends { id: string; createdAt?: number }>(source: Source<T>, page: Page<T>, kind: Kind): Source<T> {
  if (!source.started) return appendPage(source, page);
  const boundary = page.nextCursor === null ? undefined : page.items.at(-1);
  const older = boundary ? source.items.filter(item => compareEntries({ kind, job: item }, { kind, job: boundary }) > 0) : [];
  if (!older.length) return { items: page.items, cursor: page.nextCursor, done: page.nextCursor === null, started: true };
  return { ...source, items: [...page.items, ...older] };
}

export type ViewState<T> = { visible: Entry<T>[]; hasMore: boolean; need?: Kind };

/**
 * What the view shows: the first `shown` entries that are certain to be in final order, whether more exist,
 * and which source to fetch next when the shown count is not yet satisfied.
 */
export function viewOf<S extends { id: string; createdAt?: number }, P extends { id: string; createdAt?: number }>(
  sources: { story: Source<S>; portrait: Source<P> }, kinds: Kind[], shown: number, hidden: (entry: Keyed) => boolean,
): ViewState<S | P> {
  const merged: Entry<S | P>[] = kinds.flatMap(kind => (sources[kind].items as (S | P)[]).map(job => ({ kind, job })))
    .filter(entry => !hidden(entry)).sort(compareEntries);
  // The most restrictive edge: the newest "last loaded" item among sources that still have older rows on the server.
  let frontier: Keyed | undefined;
  let need: Kind | undefined;
  for (const kind of kinds) {
    const source = sources[kind];
    if (source.done) continue;
    const last = source.items.at(-1) as S | P | undefined;
    const edge: Keyed = last ? { kind, job: last } : { kind, job: { id: "\uffff", createdAt: Number.POSITIVE_INFINITY } };
    if (!frontier || compareEntries(edge, frontier) < 0) { frontier = edge; need = kind; }
  }
  const safe = frontier ? merged.filter(entry => compareEntries(entry, frontier!) <= 0) : merged;
  return {
    visible: safe.slice(0, shown),
    hasMore: merged.length > shown || kinds.some(kind => !sources[kind].done),
    need: safe.length < shown ? need : undefined,
  };
}
