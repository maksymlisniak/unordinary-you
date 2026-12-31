import { useCallback, useEffect, useRef, useState } from "react";
import { portraitJobKey } from "./portraitJobs";
import { clearFlowDraft } from "./signInDraft";
import { readCreditBalance, type Balance } from "./useCredits";

export type GenerationPhase = "idle" | "opening" | "sending" | "waiting" | "ready" | "error" | "unknown" | "missing";
export type GenerationStage = "photo" | "result";
type Job = { identity: string; jobId: string | null; phase: GenerationPhase; message: string; preview: string | null };
type GetToken = () => Promise<string | null>;

/** The monthly balance with a refresh. It outlives a change of style, so the cost never flickers while styles are compared. */
export function useCreditBalance(getToken: GetToken, enabled = true) {
  const [balance, setBalance] = useState<Balance | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const requestId = ++latest.current;
    try {
      const token = await getToken();
      if (!token) throw new Error("not_signed_in");
      const response = await fetch("/api/credits", { headers: { Authorization: `Bearer ${token}` } });
      const result = await readCreditBalance(response);
      if (requestId === latest.current) { setBalance(result); setFailed(false); }
    } catch { if (requestId === latest.current) { setBalance(null); setFailed(true); } } // Shown as "Credits are unavailable" with a retry.
  }, [getToken, enabled]);
  return { balance, failed, refresh };
}

/**
 * One portrait job: submit, resume after a reload, poll, and load the watermarked preview.
 * The job belongs to its user, style, addressed result and `visit`; when any of them changes it starts afresh, as if mounted again,
 * and late answers for the previous one are ignored.
 *
 * `initialJobId` reopens a result addressed by the URL. `openFinished: false` is for a style picked on the page itself: a portrait
 * finished earlier in this tab stays closed, while one still in progress is resumed, so it is never hidden or submitted twice.
 */
export function usePortraitGeneration({ enabled = true, styleId, photo, getToken, userId, initialJobId, openFinished = true, visit = 0, credits }: {
  enabled?: boolean; styleId: number | undefined; photo: File | null; getToken: GetToken; userId: string | null;
  initialJobId?: string; openFinished?: boolean; visit?: number; credits: ReturnType<typeof useCreditBalance>;
}) {
  const active = enabled && styleId !== undefined;
  const identity = active ? JSON.stringify([userId, styleId, initialJobId, visit]) : "";
  const fresh = (): Job => ({ identity, jobId: active ? initialJobId ?? null : null, phase: active && initialJobId ? "opening" : "idle", message: "", preview: null });
  const [saved, setSaved] = useState(fresh);
  const { jobId, phase, message, preview } = saved.identity === identity ? saved : fresh();
  const newSession = () => ({ identity, key: null as string | null, sending: false, submitted: null as string | null });
  const session = useRef(newSession());
  if (session.current.identity !== identity) session.current = newSession();
  const sentPhotos = useRef(new Map<string, File>());
  const update = (patch: Partial<Job>) => {
    if (session.current.identity !== identity) return;
    setSaved(previous => ({ ...(previous.identity === identity ? previous : fresh()), ...patch }));
  };
  const { balance, refresh } = credits;
  const legacyKey = userId ? portraitJobKey(userId) : null;
  const storageKey = active && legacyKey ? `${legacyKey}:style:${styleId}` : null;

  useEffect(() => { if (active) void refresh(); }, [active, refresh, identity, phase, jobId]);

  useEffect(() => {
    if (!storageKey || initialJobId) return;
    const stored = window.sessionStorage.getItem(storageKey) ?? (legacyKey ? window.sessionStorage.getItem(legacyKey) : null);
    if (stored) update({ jobId: stored, phase: openFinished ? "opening" : "idle" });
  }, [identity, storageKey]);

  useEffect(() => {
    if (!jobId || !storageKey) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let objectUrl: string | null = null;
    const close = () => update({ jobId: null, phase: "idle", message: "" });
    async function check() {
      try {
        const token = await getToken();
        if (!token) throw new Error("Please sign in again to view your portrait.");
        const headers = { Authorization: `Bearer ${token}` };
        const response = await fetch(`/api/generations/${jobId}`, { headers, signal: controller.signal });
        if (response.status === 404 && jobId === initialJobId) { update({ phase: "missing", message: "" }); return; }
        if (!response.ok) throw new Error("We couldn't check your portrait. Please try again.");
        const result = await response.json() as { status: string; styleId: number; errorCode: string | null };
        if (controller.signal.aborted) return;
        if (result.styleId !== styleId) {
          if (jobId === initialJobId) { update({ phase: "missing", message: "" }); return; }
          if (window.sessionStorage.getItem(storageKey!) === jobId) window.sessionStorage.removeItem(storageKey!);
          close();
          return;
        }
        // A newly selected reference takes priority over an older finished portrait, unless the URL asks for that portrait.
        // Pending and uncertain jobs still resume to avoid hiding in-flight work.
        const remembered = session.current.submitted !== jobId && jobId !== initialJobId;
        if (result.status === "completed" && remembered && (photo || !openFinished)) { close(); return; }
        if (legacyKey && window.sessionStorage.getItem(legacyKey) === jobId) {
          window.sessionStorage.setItem(storageKey!, jobId!);
          window.sessionStorage.removeItem(legacyKey);
          window.sessionStorage.removeItem(`${legacyKey}:style`);
        }
        if (result.status === "completed") {
          const image = await fetch(`/api/generations/${jobId}/preview`, { headers, signal: controller.signal });
          if (!image.ok) throw new Error("Your portrait is no longer available.");
          objectUrl = URL.createObjectURL(await image.blob());
          if (controller.signal.aborted) { URL.revokeObjectURL(objectUrl); return; }
          update({ preview: objectUrl, phase: "ready", message: "" });
        } else if (result.status === "failed" || result.status === "expired" || result.status === "unknown") {
          if (result.status !== "unknown") window.sessionStorage.removeItem(storageKey!);
          if (result.status !== "unknown" && remembered && !openFinished) { close(); return; }
          update({
            phase: result.status === "unknown" ? "unknown" : "error",
            message: result.status === "unknown" ? "We couldn't confirm the request outcome. It won't be submitted again automatically." : result.status === "expired" ? "This portrait has expired." : result.errorCode === "fal_daily_limit_reached" || result.errorCode === "paid_generation_disabled" ? "Portrait generation is unavailable right now. Please try again later." : "We couldn't create your portrait. Please try again.",
          });
        } else {
          update({ phase: "waiting", message: "" }); timer = setTimeout(check, 5000);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          update({ message: error instanceof Error ? error.message : "Connection interrupted. Reconnecting…" });
          timer = setTimeout(check, 10000);
        }
      }
    }
    void check();
    return () => { controller.abort(); if (timer) clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [jobId, getToken, storageKey, legacyKey, identity, photo]);

  // A remembered job is being checked: nothing new may be submitted until it is known to be finished.
  const checking = phase === "idle" && jobId !== null;
  const canSubmit = active && Boolean(photo && balance && balance.available >= balance.costs.portrait) && !checking;

  async function submit() {
    const mine = session.current;
    if (!canSubmit || !photo || mine.sending) return;
    mine.sending = true; update({ phase: "sending", message: "" });
    mine.key ??= crypto.randomUUID();
    try {
      const token = await getToken();
      if (!token) throw new Error("Please sign in again.");
      const form = new FormData(); form.set("styleId", String(styleId)); form.set("image", photo);
      const response = await fetch("/api/generations", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": mine.key }, body: form });
      if (!response.ok) {
        if (response.status === 402) { mine.key = null; void refresh(); throw new Error("You don’t have enough credits for this portrait."); }
        throw new Error(response.status === 413 ? "Your photo is too large." : "We couldn't start your portrait. Please try again.");
      }
      const { id } = await response.json() as { id: string };
      if (storageKey) window.sessionStorage.setItem(storageKey, id);
      void clearFlowDraft("portrait").catch(() => {}); // The draft also expires by itself.
      mine.submitted = id;
      sentPhotos.current.set(id, photo);
      update({ jobId: id, phase: "waiting" });
    } catch (error) { update({ phase: "error", message: error instanceof Error ? error.message : "Something went wrong." }); }
    finally { mine.sending = false; }
  }

  /** Forgets the shown job, so the next portrait is a new request. The finished one stays in My creations. */
  function startAgain() {
    if (storageKey) window.sessionStorage.removeItem(storageKey);
    if (legacyKey && window.sessionStorage.getItem(legacyKey) === jobId) { window.sessionStorage.removeItem(legacyKey); window.sessionStorage.removeItem(`${legacyKey}:style`); }
    session.current.submitted = null; session.current.key = null;
    update({ jobId: null, preview: null, phase: "idle", message: "" });
  }

  const stage: GenerationStage = phase !== "idle" && !(phase === "error" && !jobId) ? "result" : "photo";
  /** Whether the photo in memory is the one this job draws. After a reload, or for a resumed job, it is not. */
  const drawsPhoto = photo !== null && (jobId === null || sentPhotos.current.get(jobId) === photo);
  return { jobId, phase, message, preview, stage, checking, canSubmit, drawsPhoto, submit, startAgain };
}
