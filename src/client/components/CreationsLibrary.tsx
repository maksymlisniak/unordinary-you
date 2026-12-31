import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import type { StoryFormat } from "../../shared/story";
import { forgetPortraitJobs } from "../lib/portraitJobs";
import { useNow } from "../lib/relativeTime";
import { useCredits } from "../lib/useCredits";
import { appendPage, emptySource, PAGE_SIZE, refreshFirstPage, viewOf, type Kind, type Source } from "../lib/creationPages";
import { CreationCard, storyActive, type Creation, type PortraitJob, type StoryJob } from "./CreationCard";
import { PreservedSignIn } from "./PreservedSignIn";
import { SiteHeader } from "./SiteHeader";

type Filter = "all" | StoryFormat | "portrait";
const filters: ReadonlyArray<readonly [Filter, label: string]> = [["all", "All"], ["childrensBook", "Books"], ["comicBook", "Comics"], ["motionStory", "Motion stories"], ["portrait", "Portraits"]];
/** Where a filter's creations come from. The three story formats share one source and are told apart here. */
const kindsOf = (filter: Filter): Kind[] => filter === "all" ? ["story", "portrait"] : filter === "portrait" ? ["portrait"] : ["story"];

const itemKey = (item: Creation) => `${item.kind}-${item.job.id}`;
/** Leaves out what was deleted here and the stories of other formats. */
const hiddenBy = (filter: Filter, removed: ReadonlySet<string>) => (entry: { kind: Kind; job: { id: string } }) => {
  const item = entry as Creation;
  return removed.has(itemKey(item)) || (item.kind === "story" && filter !== "all" && item.job.format !== filter);
};

const empty = {
  all: <>Nothing here yet. <a className="studio-link" href="/">Visualize a story</a> or <a className="studio-link" href="/#portrait">make a portrait</a>.</>,
  childrensBook: <>No books yet. <a className="studio-link" href="/story?format=childrensBook&step=theme">Start one</a>.</>,
  comicBook: <>No comics yet. <a className="studio-link" href="/story?format=comicBook&step=theme">Start one</a>.</>,
  motionStory: <>No motion stories yet. <a className="studio-link" href="/story?format=motionStory&step=theme">Start one</a>.</>,
  portrait: <>No portraits yet. <a className="studio-link" href="/#portrait">Choose a portrait style</a>.</>,
};

const filterParam: Record<Filter, string | null> = { all: null, childrensBook: "books", comicBook: "comics", motionStory: "motion-stories", portrait: "portraits" };
function readLocation(): { filter: Filter; pages: number } {
  if (typeof window === "undefined") return { filter: "all", pages: 1 };
  const params = new URLSearchParams(window.location.search);
  const filter = (Object.keys(filterParam) as Filter[]).find(key => filterParam[key] === params.get("filter")) ?? "all";
  const pages = Number(params.get("pages"));
  return { filter, pages: Number.isInteger(pages) && pages > 1 ? Math.min(pages, 20) : 1 };
}
function writeLocation(filter: Filter, pages: number) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const value = filterParam[filter];
  if (value) url.searchParams.set("filter", value); else url.searchParams.delete("filter");
  if (pages > 1) url.searchParams.set("pages", String(pages)); else url.searchParams.delete("pages");
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

type Sources = { story: Source<StoryJob>; portrait: Source<PortraitJob> };
const endpoints = { story: ["/api/stories", "jobs"], portrait: ["/api/generations", "generations"] } as const;

/** Holds the gallery's place while the first page loads. */
const skeleton = <><p className="sr-only">Loading…</p><div className="creations-grid" aria-hidden="true">{Array.from({ length: 8 }, (_, index) =>
  <div key={index} className="creations-skeleton"><span /><span /><span /></div>)}</div></>;

/** My creations: stories and portraits in one gallery, newest first, with a type label, filter chips and “Load more” (20 at a time). */
export function CreationsWorkspace({ getToken, isSignedIn, authLoading = false, account, signIn }: {
  getToken: () => Promise<string | null>; isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode; signIn?: ReactNode;
}) {
  const [initial] = useState(readLocation);
  const [sources, setSources] = useState<Sources>({ story: emptySource(), portrait: emptySource() });
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>(initial.filter);
  const [pages, setPages] = useState(initial.pages);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [deleteError, setDeleteError] = useState<{ key: string; message: string } | null>(null);
  const now = useNow();
  const pending = [...sources.story.items.filter(storyActive), ...sources.portrait.items.filter(job => job.status === "processing")].map(job => job.id).join();
  const balance = useCredits(getToken, isSignedIn, pending);
  const token = useRef(getToken);
  token.current = getToken;
  const latest = useRef(sources);
  latest.current = sources;
  /** Fetches are serialized so polling and “Load more” never interleave their updates. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const focusFrom = useRef<number | undefined>(undefined);
  const list = useRef<HTMLUListElement>(null);

  // A source that failed before its first page is left out (with an alert) so the other one stays usable; polling retries it.
  const kinds: Kind[] = kindsOf(filter).filter(kind => sources[kind].started || !failed);
  const shown = pages * PAGE_SIZE;
  const hidden = hiddenBy(filter, removed);
  const view = viewOf(sources, kinds, shown, hidden);
  const items = view.visible as Creation[];
  const loaded = sources.story.started || sources.portrait.started;
  // Nothing is certain to be newest until the other source answers too: that is still loading, not an empty library.
  const waiting = !failed && !items.length && Boolean(view.need);

  useEffect(() => { writeLocation(filter, pages); }, [filter, pages]);

  async function fetchPage(kind: Kind, cursor: string | null, signal?: AbortSignal) {
    const auth = await token.current();
    if (!auth) throw new Error("signed_out");
    const [url, field] = endpoints[kind];
    const response = await fetch(cursor ? `${url}?cursor=${encodeURIComponent(cursor)}` : url, { signal, headers: { Authorization: `Bearer ${auth}` } });
    if (!response.ok) throw new Error("library_unavailable");
    const body = await response.json() as Record<string, unknown>;
    const value = body[field];
    if (!Array.isArray(value)) throw new Error("invalid_library");
    return { items: value as never[], nextCursor: typeof body.nextCursor === "string" ? body.nextCursor : null };
  }

  function enqueue<T>(task: () => Promise<T>) {
    const next = queue.current.then(task, task);
    queue.current = next.catch(() => undefined);
    return next;
  }

  /** Pulls pages from whichever source bounds the merged order until `shown` entries are certain (or nothing is left). */
  const fill = (wanted: Kind[], count: number, hidden: ReturnType<typeof hiddenBy>, signal?: AbortSignal) => enqueue(async () => {
    for (let guard = 0; guard < 40; guard++) {
      const { need } = viewOf(latest.current, wanted, count, hidden);
      if (!need || signal?.aborted) return;
      const source = latest.current[need];
      const page = await fetchPage(need, source.started ? source.cursor : null, signal);
      if (signal?.aborted) return;
      const next = { ...latest.current, [need]: appendPage(latest.current[need] as Source<never>, page) };
      latest.current = next;
      setSources(next);
    }
  });

  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let first = true;
    async function refresh() {
      try {
        if (first) {
          first = false;
          // Open with the pages in the URL; a failed source leaves the other one usable.
          const results = await Promise.allSettled(kindsOf(filter).map(kind => fill([kind], 1, () => false, controller.signal)));
          if (controller.signal.aborted) return;
          await fill(kindsOf(filter), shown, hidden, controller.signal).catch(() => undefined);
          setFailed(results.some(result => result.status === "rejected"));
          return;
        }
        // Polling: the newest page of each loaded source is re-read for status changes, new and deleted items.
        const results = await enqueue(() => Promise.allSettled((["story", "portrait"] as const).map(async kind => {
          const page = await fetchPage(kind, null, controller.signal);
          if (controller.signal.aborted) return;
          const next = { ...latest.current, [kind]: refreshFirstPage(latest.current[kind] as Source<never>, page, kind) };
          latest.current = next;
          setSources(next);
        })));
        if (!controller.signal.aborted) setFailed(results.some(result => result.status === "rejected"));
      } catch { if (!controller.signal.aborted) setFailed(true); }
      finally { if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 10_000); }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
    // Only signing in starts the loader; filter and pages are read once here and then handled by their own actions.
  }, [isSignedIn]);

  // A filter switch or a delete can leave fewer certain entries than the shown count: top up quietly.
  useEffect(() => {
    if (!isSignedIn || !loaded || loadingMore || !view.need) return;
    void fill(kinds, shown, hidden).catch(() => setFailed(true));
  }, [isSignedIn, loaded, filter, view.need, removed]);

  async function loadMore() {
    const before = items.length;
    const target = shown + PAGE_SIZE;
    setLoadingMore(true);
    setMoreError(false);
    try {
      await fill(kinds, target, hidden);
      const after = viewOf(latest.current, kinds, target, hidden).visible.length;
      focusFrom.current = after > before ? before : undefined;
      setPages(value => value + 1);
      setAnnouncement(after > before ? `Loaded ${after - before} more. Showing ${after}.` : "No more creations.");
    } catch {
      setMoreError(true);
      setAnnouncement("");
    } finally { setLoadingMore(false); }
  }

  useEffect(() => {
    if (focusFrom.current === undefined) return;
    const item = list.current?.children[focusFrom.current] as HTMLElement | undefined;
    focusFrom.current = undefined;
    item?.focus();
  }, [pages]);

  function chooseFilter(value: Filter) {
    if (value === filter) return;
    setFilter(value);
    setPages(1);
    setMoreError(false);
    setAnnouncement("");
  }

  /** Optimistic: hide at once, then restore with a message if the server refuses. 404 means it is already gone. */
  async function remove(item: Creation) {
    const key = itemKey(item);
    setDeleteError(null);
    setRemoved(previous => new Set(previous).add(key));
    try {
      const auth = await getToken();
      if (!auth) throw new Error("signed_out");
      const response = await fetch(`/api/${item.kind === "story" ? "stories" : "generations"}/${encodeURIComponent(item.job.id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${auth}` } });
      if (!response.ok && response.status !== 404) throw new Error(response.status === 409 ? "in_progress" : "delete_failed");
    } catch (error) {
      setRemoved(previous => { const next = new Set(previous); next.delete(key); return next; });
      setDeleteError({ key, message: error instanceof Error && error.message === "in_progress" ? "This is still being made. You can delete it once it’s finished." : "Couldn’t delete that. Try again in a moment." });
    }
  }

  /** The portrait flow would reopen this tab's last finished portrait of the style; a failed one stays, because its page may say not to retry. */
  function makeAgain(item: Creation) {
    if (item.kind !== "portrait") return;
    forgetPortraitJobs(sources.portrait.items.filter(job => job.style.slug === item.job.style.slug && (job.status === "ready" || job.status === "expired")).map(job => job.id));
  }

  return <>
    <SiteHeader balance={balance} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={signIn} current="library" />
    <main>
      <section className="story-studio creations studio-enter">
        <div className="creations-header">
          <h1>My creations<span aria-hidden="true">.</span></h1>
          {(authLoading || isSignedIn) && <div className="creations-filters" role="group" aria-label="Show">
            {filters.map(([value, label]) =>
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => chooseFilter(value)}>{label}</button>)}
          </div>}
        </div>
        {authLoading ? skeleton : !isSignedIn ? <div className="creations-empty"><p>Sign in to see your stories and portraits.</p>{signIn}</div> : <>
          {loaded && failed && <p role="alert" className="studio-error">Some of your creations could not load. Try again in a moment.</p>}
          {!loaded || waiting ? failed ? <p role="alert" className="studio-error">Your creations could not load. Try again in a moment.</p> : skeleton
            : !items.length ? <p className="creations-empty">{empty[filter]}</p>
            : <ul ref={list} className="creations-grid">
              {items.map(item => <li key={itemKey(item)} className="creation" tabIndex={-1}>
                <CreationCard item={item} now={now} getToken={getToken} onDelete={() => void remove(item)} onMakeAgain={() => makeAgain(item)}
                  error={deleteError?.key === itemKey(item) ? deleteError.message : undefined} />
              </li>)}
            </ul>}
          {loaded && items.length > 0 && view.hasMore && <div className="creations-pager">
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore} aria-busy={loadingMore || undefined}>
              {loadingMore ? "Loading…" : moreError ? "Try again" : "Load more"}</button>
            {moreError && <p role="alert" className="studio-error">More creations could not load. Try again.</p>}
          </div>}
          <p className="sr-only" aria-live="polite" role="status">{announcement}</p>
          <p className="studio-credits">Your creations are kept until you delete them or your account.</p>
        </>}
      </section>
    </main>
  </>;
}

function AccountLibrary() {
  const { getToken, isSignedIn, isLoaded } = useAuth();
  return <CreationsWorkspace getToken={getToken} isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    signIn={<PreservedSignIn prepare={async () => undefined} className="studio-link" disabled={!isLoaded}>Sign in</PreservedSignIn>} />;
}

export default function CreationsLibrary() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <CreationsWorkspace getToken={async () => null}
    signIn={<button type="button" className="studio-link" disabled title="Sign-in is currently unavailable">Sign in</button>} />;
  return <ClerkProvider publishableKey={key}><AccountLibrary /></ClerkProvider>;
}
