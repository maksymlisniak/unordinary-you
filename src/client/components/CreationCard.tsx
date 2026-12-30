import { useEffect, useId, useRef, useState } from "react";
import { CircleAlert, Clock, ImageOff, Trash2 } from "lucide-react";
import { portraitStyleBySlug } from "../../shared/portrait";
import { storyFormats, type StoryFormat } from "../../shared/story";
import { flowHref } from "../lib/flowState";
import { fullDate, relativeTime } from "../lib/relativeTime";

export type StoryJob = { id: string; format: StoryFormat; status: string; stage?: number; total?: number; createdAt?: number; mood?: string; theme?: string | null; storyPreview?: string | null; hasPhoto?: boolean | null };
export type PortraitJob = { id: string; style: { slug: string; name: string }; status: "processing" | "ready" | "failed" | "expired"; createdAt: number; hasResult: boolean };
export type Creation = { kind: "story"; job: StoryJob } | { kind: "portrait"; job: PortraitJob };

export const storyActive = (job: StoryJob) => !["ready", "failed", "unknown"].includes(job.status);

type State = PortraitJob["status"];
type GetToken = () => Promise<string | null>;

function stateOf(item: Creation): State {
  if (item.kind === "portrait") return item.job.status;
  return storyActive(item.job) ? "processing" : item.job.status === "ready" ? "ready" : "failed";
}

/** The word beside the date. A ready creation shows its picture instead. */
const stateLabel: Record<State, string> = { processing: "In progress", ready: "", failed: "Failed", expired: "Expired" };

/** What stands in for the picture. */
function placeholderText(item: Creation, state: State) {
  if (state === "failed") return "Couldn’t be completed";
  if (state === "expired") return "Image expired";
  if (state === "ready") return "Preview unavailable";
  if (item.kind === "story" && item.job.total) return `Stage ${Math.min(item.job.total, (item.job.stage ?? 0) + 1)} of ${item.job.total}`;
  return item.kind === "story" ? "Being made" : "Being drawn";
}

const thumbAlt = { comicBook: "Cover of comic book", childrensBook: "Cover of children’s book", motionStory: "Frame from motion story" } as const;
function thumbnail(item: Creation) {
  if (item.kind === "story") return { src: item.job.status === "ready" ? `/api/stories/${encodeURIComponent(item.job.id)}/thumbnail` : undefined, alt: thumbAlt[item.job.format] };
  return { src: item.job.hasResult ? `/api/generations/${encodeURIComponent(item.job.id)}/preview` : undefined, alt: `${item.job.style.name} portrait` };
}

/** A 3:4 tile: a private image fetched with the session token when it comes near the screen, or a placeholder that says why there is none. */
function Thumb({ item, state, getToken }: { item: Creation; state: State; getToken: GetToken }) {
  const { src, alt } = thumbnail(item);
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const tile = useRef<HTMLDivElement>(null);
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
    setFailed(false);
    void (async () => {
      try {
        const token = await getToken();
        if (controller.signal.aborted) return;
        if (!token) throw new Error("signed_out");
        const response = await fetch(src, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error("preview_unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectURL = URL.createObjectURL(blob);
        setUrl(objectURL);
      } catch { if (!controller.signal.aborted) setFailed(true); /* The placeholder says so. */ }
    })();
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [src, visible, getToken]);
  if (url) return <div ref={tile} className="creation-thumb"><img src={url} alt={alt} decoding="async" /></div>;
  if (src && !failed) return <div ref={tile} className="creation-thumb" data-placeholder="loading" />;
  const Icon = state === "processing" ? Clock : state === "failed" ? CircleAlert : ImageOff;
  return <div ref={tile} className="creation-thumb" data-placeholder={state}><Icon size={22} aria-hidden="true" /><span>{placeholderText(item, state)}</span></div>;
}

/** The theme and the summary saved at creation, clamped. The button appears only when the clamp hides something. */
function StoryDetails({ job }: { job: StoryJob }) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState((job.storyPreview?.length ?? 0) > 140);
  const text = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (expanded || !text.current) return;
    const observer = new ResizeObserver(() => setClipped([...text.current?.children ?? []].some(line => line.scrollHeight > line.clientHeight + 1)));
    observer.observe(text.current);
    return () => observer.disconnect();
  }, [expanded, job.theme, job.storyPreview]);
  if (!job.theme && !job.storyPreview) return null;
  return <div className="creation-details">
    <div ref={text} id={id} data-expanded={expanded}>
      {job.theme && <p className="creation-theme">{job.theme}</p>}
      {job.storyPreview && <p>{job.storyPreview}</p>}
    </div>
    {(clipped || expanded) && <button type="button" className="studio-link" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>{expanded ? "Show less" : "Show more"}</button>}
  </div>;
}

/** Inline confirm: Delete → “Delete this story?” Delete / Cancel. Focus moves into the confirm and back on cancel. */
function DeleteAction({ kind, name, describedBy, onDelete }: { kind: Creation["kind"]; name: string; describedBy: string; onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) { opened.current = true; confirm.current?.focus(); }
    else if (opened.current) start.current?.focus();
  }, [confirming]);
  if (!confirming) return <button ref={start} type="button" className="creation-delete" aria-label={kind === "story" ? `Delete ${name}` : `Delete ${name} portrait`} aria-describedby={describedBy} title="Delete" onClick={() => setConfirming(true)}><Trash2 size={17} aria-hidden="true" /></button>;
  return <div className="creation-confirm" role="group" aria-label={`Delete this ${kind}?`}>
    <p>Delete this {kind}?</p>
    <button ref={confirm} type="button" onClick={onDelete}>Delete</button>
    <button type="button" onClick={() => setConfirming(false)}>Cancel</button>
  </div>;
}

/**
 * One creation in the gallery. The title is the card's link to its result or status page, and its hit area covers the picture.
 * An expired portrait has nothing to open, so its only link is “Make again”: the portrait flow at the photo step, with nothing started or paid for.
 */
export function CreationCard({ item, now, getToken, onDelete, onMakeAgain, error }: {
  item: Creation; now: number; getToken: GetToken; onDelete: () => void; onMakeAgain: () => void; error?: string;
}) {
  const metaId = useId();
  const { kind, job } = item;
  const state = stateOf(item);
  const story = item.kind === "story" ? item.job : undefined;
  const mood = story?.mood && (storyFormats[story.format].moods as Record<string, string>)[story.mood];
  const selection = item.kind === "story" ? item.job.format : item.job.style.slug;
  const name = item.kind === "story" ? storyFormats[item.job.format].label : item.job.style.name;
  // Only catalogue styles can be made; the flow sends any other style back to the landing page.
  const again = item.kind === "portrait" && (state === "failed" || state === "expired") && portraitStyleBySlug(selection);
  return <>
    <Thumb item={item} state={state} getToken={getToken} />
    <span className="creation-kind">{kind === "story" ? "Story" : "Portrait"}</span>
    <strong className="creation-title">{state === "expired" ? name
      : <a href={flowHref(kind, { selection, step: "result", result: job.id })} aria-describedby={metaId}>{name}</a>}</strong>
    <small id={metaId} className="creation-meta">
      {job.createdAt !== undefined && <time dateTime={new Date(job.createdAt).toISOString()} title={fullDate(job.createdAt)}>{relativeTime(job.createdAt, now)}</time>}
      {stateLabel[state] && <>{job.createdAt !== undefined && " · "}<span data-state={state}>{stateLabel[state]}</span></>}
    </small>
    {state !== "processing" && <DeleteAction kind={kind} name={name} describedBy={metaId} onDelete={onDelete} />}
    {(mood || story?.hasPhoto) && <p className="creation-tags">{mood && <span>{mood}</span>}{story?.hasPhoto && <span className="creation-tag">With photo</span>}</p>}
    {story && <StoryDetails job={story} />}
    {again && <a className="creation-again" href={flowHref("portrait", { selection, step: "photo" })} onClick={onMakeAgain}>Make again<span className="sr-only"> with {name}</span></a>}
    {error && <p role="alert" className="studio-error creation-error">{error}</p>}
  </>;
}
