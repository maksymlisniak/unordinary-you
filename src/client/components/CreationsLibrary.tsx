import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { ImageIcon } from "lucide-react";
import { storyFormats, type StoryFormat } from "../../shared/story";
import { fullDate, relativeTime, useNow } from "../lib/relativeTime";
import { useCredits } from "../lib/useCredits";
import { appendPage, emptySource, PAGE_SIZE, refreshFirstPage, viewOf, type Kind, type Source } from "../lib/creationPages";
import { PreservedSignIn } from "./PreservedSignIn";
import { SiteHeader } from "./SiteHeader";

export type StoryJob = { id: string; format: StoryFormat; status: string; stage?: number; total?: number; createdAt?: number; mood?: string; theme?: string | null; storyPreview?: string | null; hasPhoto?: boolean | null };
export type PortraitJob = { id: string; style: { slug: string; name: string }; status: "processing" | "ready" | "failed" | "expired"; createdAt: number; hasResult: boolean };
type Creation = { kind: "story"; job: StoryJob } | { kind: "portrait"; job: PortraitJob };
type Filter = "all" | "story" | "portrait";

export const storyActive = (job: StoryJob) => !["ready", "failed", "unknown"].includes(job.status);

function storyStatus(job: StoryJob) {
  if (job.status === "failed" || job.status === "unknown") return "Couldn’t be completed";
  if (!storyActive(job)) return "";
  return job.total ? `In progress · stage ${Math.min(job.total, (job.stage ?? 0) + 1)} of ${job.total}` : "In progress";
}
const portraitStatus = { processing: "In progress", ready: "Ready", failed: "Couldn’t be completed", expired: "Expired" } as const;

function When({ time, now, status }: { time?: number; now: number; status: string }) {
  return <small>{time !== undefined && <time dateTime={new Date(time).toISOString()} title={fullDate(time)}>{relativeTime(time, now)}</time>}
    {status && <>{time !== undefined && " · "}{status}</>}</small>;
}

/** A story: format, mood, when, status and the summary saved at creation (older stories have only format and time). */
export function StoryItem({ job, now }: { job: StoryJob; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const mood = job.mood && (storyFormats[job.format].moods as Record<string, string>)[job.mood];
  return <div className="studio-library-item">
    <span className="studio-library-kind">Story</span>
    <p className="studio-library-title"><strong>{storyFormats[job.format].label}</strong>{mood && <span>{mood}</span>}{job.hasPhoto && <span className="studio-tag">With photo</span>}</p>
    <When time={job.createdAt} now={now} status={storyStatus(job)} />
    {job.theme && <p className="studio-library-theme">{job.theme}</p>}
    {job.storyPreview && <><p id={`story-${job.id}`} className="studio-library-story" data-expanded={expanded} title={job.storyPreview}>{job.storyPreview}</p>
      {job.storyPreview.length > 140 && <button type="button" className="studio-link studio-library-more" aria-expanded={expanded} aria-controls={`story-${job.id}`} onClick={() => setExpanded(value => !value)}>{expanded ? "Show less" : "Show more"}</button>}</>}
  </div>;
}

/** A fixed 3:4 tile on the left of every item: a private image fetched with the session token when visible, or a placeholder. */
function Thumb({ src, alt, getToken }: { src?: string; alt: string; getToken: () => Promise<string | null> }) {
  const [url, setUrl] = useState("");
  const [visible, setVisible] = useState(false);
  const tile = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!src || visible) return;
    if (typeof IntersectionObserver === "undefined" || !tile.current) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(true); }, { rootMargin: "200px" });
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [src, visible]);
  useEffect(() => {
    if (!src || !visible) return;
    const controller = new AbortController();
    let objectURL: string | undefined;
    void (async () => {
      try {
        const token = await getToken();
        if (!token || controller.signal.aborted) return;
        const response = await fetch(src, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) return;
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectURL = URL.createObjectURL(blob);
        setUrl(objectURL);
      } catch { /* The placeholder stays. */ }
    })();
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [src, visible, getToken]);
  return <span ref={tile} className="studio-library-thumb" data-placeholder={!url || undefined}>
    {url ? <img src={url} alt={alt} loading="lazy" decoding="async" /> : <ImageIcon size={18} aria-hidden="true" />}
  </span>;
}

const thumbAlt = { comicBook: "Cover of comic book", childrensBook: "Cover of children’s book", motionStory: "Frame from motion story" } as const;

export function PortraitItem({ job, now }: { job: PortraitJob; now: number }) {
  return <div className="studio-library-item">
      <span className="studio-library-kind">Portrait</span>
      <p className="studio-library-title"><strong>{job.style.name}</strong></p>
      <When time={job.createdAt} now={now} status={portraitStatus[job.status]} />
  </div>;
}

function creationHref(item: Creation) {
  return item.kind === "story"
    ? `/story?format=${encodeURIComponent(item.job.format)}&step=result&result=${encodeURIComponent(item.job.id)}`
    : `/portrait?style=${encodeURIComponent(item.job.style.slug)}&step=result&result=${encodeURIComponent(item.job.id)}`;
}
function thumbnail(item: Creation) {
  if (item.kind === "story") return { src: item.job.status === "ready" ? `/api/stories/${encodeURIComponent(item.job.id)}/thumbnail` : undefined, alt: thumbAlt[item.job.format] };
  return { src: item.job.hasResult ? `/api/generations/${encodeURIComponent(item.job.id)}/preview` : undefined, alt: `${item.job.style.name} portrait` };
}
const deletable = (item: Creation) => item.kind === "story" ? !storyActive(item.job) : item.job.status !== "processing";
const itemKey = (item: Creation) => `${item.kind}-${item.job.id}`;

/** Inline confirm: Delete → “Delete this story?” Delete / Cancel. Focus moves into the confirm and back on cancel. */
function DeleteAction({ item, onDelete }: { item: Creation; onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) { opened.current = true; confirm.current?.focus(); }
    else if (opened.current) start.current?.focus();
  }, [confirming]);
  const label = item.kind === "story" ? "story" : "portrait";
  if (!confirming) return <button ref={start} type="button" className="studio-link studio-library-delete" onClick={() => setConfirming(true)}>Delete</button>;
  return <span className="studio-library-confirm" role="group" aria-label={`Delete this ${label}?`}>
    <span>Delete this {label}?</span>
    <button ref={confirm} type="button" className="studio-link" onClick={onDelete}>Delete</button>
    <button type="button" className="studio-link" onClick={() => setConfirming(false)}>Cancel</button>
  </span>;
}

function creationAction(item: Creation) {
  if (item.kind === "story") return storyActive(item.job) ? "View progress" : item.job.status === "ready" ? "Open result" : "View status";
  return item.job.status === "processing" ? "View progress" : item.job.status === "ready" ? "Open result" : "View status";
}

const empty = {
  all: <>Nothing here yet. <a className="studio-link" href="/">Visualize a story</a> or <a className="studio-link" href="/#portrait">make a portrait</a>.</>,
  story: <>No stories yet. <a className="studio-link" href="/">Choose a format to start one</a>.</>,
  portrait: <>No portraits yet. <a className="studio-link" href="/#portrait">Choose a portrait style</a>.</>,
};

const filterParam: Record<Filter, string | null> = { all: null, story: "stories", portrait: "portraits" };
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

/** My creations: stories and portraits in one list, newest first, with a type label, filter chips and “Load more” (20 at a time). */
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
  const [deleteError, setDeleteError] = useState("");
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
  const kinds: Kind[] = (filter === "all" ? ["story", "portrait"] as Kind[] : [filter]).filter(kind => sources[kind].started || !failed);
  const shown = pages * PAGE_SIZE;
  const view = viewOf(sources, kinds, shown, entry => removed.has(itemKey(entry as Creation)));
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
  const fill = (wanted: Kind[], count: number, hidden: ReadonlySet<string>, signal?: AbortSignal) => enqueue(async () => {
    for (let guard = 0; guard < 40; guard++) {
      const { need } = viewOf(latest.current, wanted, count, entry => hidden.has(itemKey(entry as Creation)));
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
          const results = await Promise.allSettled((filter === "all" ? ["story", "portrait"] as const : [filter]).map(kind => fill([kind], 1, new Set(), controller.signal)));
          if (controller.signal.aborted) return;
          await fill(filter === "all" ? ["story", "portrait"] : [filter], shown, removed, controller.signal).catch(() => undefined);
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
    void fill(kinds, shown, removed).catch(() => setFailed(true));
  }, [isSignedIn, loaded, filter, view.need, removed]);

  async function loadMore() {
    const before = items.length;
    const target = shown + PAGE_SIZE;
    setLoadingMore(true);
    setMoreError(false);
    try {
      await fill(kinds, target, removed);
      const after = viewOf(latest.current, kinds, target, entry => removed.has(itemKey(entry as Creation))).visible.length;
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
    setDeleteError("");
    setRemoved(previous => new Set(previous).add(key));
    try {
      const auth = await getToken();
      if (!auth) throw new Error("signed_out");
      const response = await fetch(`/api/${item.kind === "story" ? "stories" : "generations"}/${encodeURIComponent(item.job.id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${auth}` } });
      if (!response.ok && response.status !== 404) throw new Error(response.status === 409 ? "in_progress" : "delete_failed");
    } catch (error) {
      setRemoved(previous => { const next = new Set(previous); next.delete(key); return next; });
      setDeleteError(error instanceof Error && error.message === "in_progress" ? "This is still being made. You can delete it once it’s finished." : "Couldn’t delete that. Try again in a moment.");
    }
  }

  return <>
    <SiteHeader balance={balance} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={signIn} current="library" />
    <main>
      <section className="story-studio">
        <div className="studio-toolbar" />
        <section className="studio-narrow studio-enter">
          <h1>My creations</h1>
          {authLoading ? <p>Loading…</p> : !isSignedIn ? <><p>Sign in to see your stories and portraits.</p>{signIn}</> : <>
            <div className="studio-library-filters" role="group" aria-label="Show">
              {([["all", "All"], ["story", "Stories"], ["portrait", "Portraits"]] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => chooseFilter(value)}>{label}</button>)}
            </div>
            {!loaded || waiting ? <p>{failed ? "Your creations could not load. Try again in a moment." : "Loading…"}</p> : !items.length ? <p className="studio-library-empty">{empty[filter]}</p> :
              <ul ref={list} className="studio-library">
                {items.map(item => <li key={itemKey(item)} tabIndex={-1}>
                  <Thumb {...thumbnail(item)} getToken={getToken} />
                  {item.kind === "story" ? <StoryItem job={item.job} now={now} /> : <PortraitItem job={item.job} now={now} />}
                  <span className="studio-library-actions">
                    <a className="studio-link" href={creationHref(item)}>{creationAction(item)}</a>
                    {deletable(item) && <DeleteAction item={item} onDelete={() => void remove(item)} />}
                  </span>
                </li>)}
              </ul>}
            {loaded && items.length > 0 && view.hasMore && <div className="studio-library-pager">
              <button type="button" className="studio-back" onClick={() => void loadMore()} disabled={loadingMore} aria-busy={loadingMore || undefined}>
                {loadingMore ? "Loading…" : moreError ? "Try again" : "Load more"}</button>
              {moreError && <p role="alert" className="studio-error">More creations could not load. Try again.</p>}
            </div>}
            <p className="sr-only" aria-live="polite" role="status">{announcement}</p>
            {deleteError && <p role="alert" className="studio-error">{deleteError}</p>}
            {loaded && failed && <p role="alert" className="studio-error">Some of your creations could not load. Try again in a moment.</p>}
            <p className="studio-credits">Your creations are kept until you delete them or your account.</p>
          </>}
        </section>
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
