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

/** What stands in for the picture. It is the card's only mention of the state, so it also describes the link. */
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
function Thumb({ item, state, statusId, getToken }: { item: Creation; state: State; statusId: string; getToken: GetToken }) {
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
  return <div ref={tile} className="creation-thumb" data-placeholder={state}><Icon size={18} strokeWidth={1.5} aria-hidden="true" />
    <span id={statusId}>{state === "processing" && <span className="sr-only">In progress: </span>}{placeholderText(item, state)}</span></div>;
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
  if (!confirming) return <button ref={start} type="button" className="creation-delete" aria-label={kind === "story" ? `Delete ${name}` : `Delete ${name} portrait`} aria-describedby={describedBy} title="Delete" onClick={() => setConfirming(true)}><Trash2 size={16} strokeWidth={1.5} aria-hidden="true" /></button>;
  return <div className="creation-confirm" role="group" aria-label={`Delete this ${kind}?`}>
    <p>Delete this {kind}?</p>
    <button ref={confirm} type="button" onClick={onDelete}>Delete</button>
    <button type="button" onClick={() => setConfirming(false)}>Cancel</button>
  </div>;
}

/**
 * One creation in the gallery: picture, title, and a quiet line or two. The title is the card's link to its result or status page, and its hit area covers the picture.
 * An expired portrait has nothing to open, so its only link is “Make again”: the portrait flow at the photo step, with nothing started or paid for.
 */
export function CreationCard({ item, now, getToken, onDelete, onMakeAgain, error }: {
  item: Creation; now: number; getToken: GetToken; onDelete: () => void; onMakeAgain: () => void; error?: string;
}) {
  const statusId = useId();
  const dateId = useId();
  const { kind, job } = item;
  const state = stateOf(item);
  // Older stories have neither a theme nor a summary.
  const about = item.kind === "story" && (item.job.theme || item.job.storyPreview);
  const selection = item.kind === "story" ? item.job.format : item.job.style.slug;
  const name = item.kind === "story" ? storyFormats[item.job.format].label : item.job.style.name;
  // Only catalogue styles can be made; the flow sends any other style back to the landing page.
  const again = item.kind === "portrait" && (state === "failed" || state === "expired") && portraitStyleBySlug(selection);
  return <>
    <Thumb item={item} state={state} statusId={statusId} getToken={getToken} />
    <strong className="creation-title">{state === "expired" ? name
      : <a href={flowHref(kind, { selection, step: "result", result: job.id })} aria-describedby={`${statusId} ${dateId}`}>{name}<span className="sr-only"> {kind}</span></a>}</strong>
    {state !== "processing" && <DeleteAction kind={kind} name={name} describedBy={dateId} onDelete={onDelete} />}
    {about && <p className="creation-about">{about}</p>}
    <p className="creation-meta">
      {job.createdAt !== undefined && <time id={dateId} dateTime={new Date(job.createdAt).toISOString()} title={fullDate(job.createdAt)}>{relativeTime(job.createdAt, now)}</time>}
      {again && <a className="creation-again" href={flowHref("portrait", { selection, step: "photo" })} onClick={onMakeAgain}>Make again<span className="sr-only"> with {name}</span></a>}
    </p>
    {error && <p role="alert" className="studio-error creation-error">{error}</p>}
  </>;
}
