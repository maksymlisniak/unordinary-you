import { useAuth } from "@clerk/react";
import { PreservedSignIn } from "./PreservedSignIn";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { usePortraitStudio } from "../lib/usePortraitStudio";
import { PortraitEasel } from "./PortraitEasel";
import { clearFlowDraft } from "../lib/signInDraft";

const buttonClass = "mt-5 w-full bg-[#7a1c24] px-5 py-4 text-left font-semibold text-white hover:bg-[#5e151b] disabled:cursor-not-allowed disabled:opacity-50";
type Props = { styleId: number; styleName: string; studio: ReturnType<typeof usePortraitStudio>; authConfigured: boolean; prepareSignIn?: () => Promise<void> };

export function ReferenceIntro() {
  return <><h3 className="font-display-zine text-xl font-bold">Your reference portrait</h3><p className="mt-2 text-sm leading-relaxed text-[#62564d]">Choose a clear photo of yourself to get started.</p></>;
}

export function GenerationPanel(props: Props) {
  if (!props.authConfigured) return <><ReferenceIntro /><PortraitEasel studio={props.studio} phase="reference" /><p className="mt-5 text-sm text-[#7a1c24]">Portrait generation is unavailable until sign-in is configured.</p></>;
  return <AuthGeneration {...props} />;
}

function AuthGeneration(props: Props) {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return <><ReferenceIntro /><PortraitEasel studio={props.studio} phase="reference" /><p role="status" className="mt-5 text-sm text-[#62564d]">Loading sign-in…</p></>;
  if (!isSignedIn) return <><ReferenceIntro /><PortraitEasel studio={props.studio} phase="reference" /><PreservedSignIn prepare={props.prepareSignIn ?? (async () => {})} className={buttonClass} disabled={!props.studio.photoFile}>Sign in to create your portrait</PreservedSignIn></>;
  return <SignedInGeneration styleId={props.styleId} styleName={props.styleName} studio={props.studio} />;
}

function SignedInGeneration({ styleId, styleName, studio }: Omit<Props, "authConfigured">) {
  const { getToken, userId } = useAuth();
  return <GenerationExperience styleId={styleId} styleName={styleName} studio={studio} getToken={getToken} userId={userId ?? null} />;
}

export type GenerationStage = "photo" | "result";

/** `initialJobId` reopens a result addressed by the URL; `onJobChange` reports the job shown so the page can address it. */
export function GenerationExperience({ styleId, styleName, studio, getToken, userId, onStageChange, initialJobId, onJobChange }: Omit<Props, "authConfigured"> & { getToken: () => Promise<string | null>; userId: string | null; onStageChange?: (stage: GenerationStage) => void; initialJobId?: string; onJobChange?: (jobId: string | null) => void }) {
  const photo = studio.photoFile;
  // A result link opens straight into the result layout: never the upload step while its job is fetched.
  const [jobId, setJobId] = useState<string | null>(initialJobId ?? null);
  const [phase, setPhase] = useState<"idle" | "opening" | "sending" | "waiting" | "ready" | "error" | "unknown" | "missing">(initialJobId ? "opening" : "idle");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [balance, setBalance] = useState<{ available: number; allowance: number; reserved: number; resetsAt: number } | null>(null);
  const [balanceError, setBalanceError] = useState(false);
  const key = useRef<string | null>(null);
  const sending = useRef(false);
  const submittedJob = useRef<string | null>(null);
  const balanceRequest = useRef(0);
  const legacyKey = userId ? `portrait-job:${userId}` : null;
  const storageKey = legacyKey ? `${legacyKey}:style:${styleId}` : null;
  const refreshBalance = useCallback(async () => {
    const requestId = ++balanceRequest.current;
    try {
      const token = await getToken();
      if (!token) throw new Error("not_signed_in");
      const response = await fetch("/api/credits", { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("credits_unavailable");
      const result = await response.json() as { available: number; allowance: number; reserved: number; resetsAt: number };
      if (![result.available, result.allowance, result.reserved, result.resetsAt].every(Number.isFinite)) throw new Error("invalid_credits");
      if (requestId === balanceRequest.current) { setBalance(result); setBalanceError(false); }
    } catch { if (requestId === balanceRequest.current) { setBalance(null); setBalanceError(true); } }
  }, [getToken]);

  useEffect(() => { void refreshBalance(); }, [refreshBalance, phase, jobId]);

  useEffect(() => {
    if (!storageKey) return;
    if (initialJobId) return;
    const stored = window.sessionStorage.getItem(storageKey) ?? (legacyKey ? window.sessionStorage.getItem(legacyKey) : null);
    if (stored) { setJobId(stored); setPhase("waiting"); }
  }, [storageKey, legacyKey, initialJobId]);

  useEffect(() => {
    if (!jobId || !storageKey) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let objectUrl: string | null = null;
    async function check() {
      try {
        const token = await getToken();
        if (!token) throw new Error("Please sign in again to view your portrait.");
        const headers = { Authorization: `Bearer ${token}` };
        const response = await fetch(`/api/generations/${jobId}`, { headers, signal: controller.signal });
        if (response.status === 404 && jobId === initialJobId) { setPhase("missing"); setMessage(""); return; }
        if (!response.ok) throw new Error("We couldn't check your portrait. Please try again.");
        const result = await response.json() as { status: string; styleId: number; errorCode: string | null };
        if (controller.signal.aborted) return;
        if (result.styleId !== styleId) {
          if (jobId === initialJobId) { setPhase("missing"); setMessage(""); return; }
          if (window.sessionStorage.getItem(storageKey!) === jobId) window.sessionStorage.removeItem(storageKey!);
          setJobId(null); setPhase("idle"); setMessage("");
          return;
        }
        // A newly selected reference takes priority over an older finished portrait.
        // Pending and uncertain jobs still resume to avoid hiding in-flight work.
        if (result.status === "completed" && photo && submittedJob.current !== jobId) {
          setJobId(null); setPhase("idle"); setMessage("");
          return;
        }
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
          setPreview(objectUrl); setPhase("ready");
        } else if (result.status === "failed" || result.status === "expired" || result.status === "unknown") {
          setPhase(result.status === "unknown" ? "unknown" : "error");
          setMessage(result.status === "unknown" ? "We couldn't confirm the request outcome. It won't be submitted again automatically." : result.status === "expired" ? "This portrait has expired." : result.errorCode === "fal_daily_limit_reached" || result.errorCode === "paid_generation_disabled" ? "Portrait generation is unavailable right now. Please try again later." : "We couldn't create your portrait. Please try again.");
          if (result.status !== "unknown" && storageKey) window.sessionStorage.removeItem(storageKey);
        } else {
          setPhase("waiting"); timer = setTimeout(check, 5000);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setMessage(error instanceof Error ? error.message : "Connection interrupted. Reconnecting…");
          timer = setTimeout(check, 10000);
        }
      }
    }
    void check();
    return () => { controller.abort(); if (timer) clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [jobId, getToken, storageKey, legacyKey, styleId, styleName, photo, initialJobId]);

  async function submit() {
    if (!photo || sending.current) return;
    sending.current = true; setPhase("sending"); setMessage("");
    key.current ??= crypto.randomUUID();
    try {
      const token = await getToken();
      if (!token) throw new Error("Please sign in again.");
      const form = new FormData(); form.set("styleId", String(styleId)); form.set("image", photo);
      const response = await fetch("/api/generations", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": key.current }, body: form });
      if (!response.ok) {
        if (response.status === 402) { key.current = null; void refreshBalance(); throw new Error("No credits available. Your credits refresh next month."); }
        throw new Error(response.status === 413 ? "Your photo is too large." : "We couldn't start your portrait. Please try again.");
      }
      const { id } = await response.json() as { id: string };
      if (storageKey) window.sessionStorage.setItem(storageKey, id);
      void clearFlowDraft("portrait").catch(() => {});
      submittedJob.current = id;
      setJobId(id); setPhase("waiting");
    } catch (error) { setPhase("error"); setMessage(error instanceof Error ? error.message : "Something went wrong."); }
    finally { sending.current = false; }
  }
  function startAgain() {
    if (storageKey) window.sessionStorage.removeItem(storageKey);
    if (legacyKey && window.sessionStorage.getItem(legacyKey) === jobId) { window.sessionStorage.removeItem(legacyKey); window.sessionStorage.removeItem(`${legacyKey}:style`); }
    submittedJob.current = null; setJobId(null); setPreview(null); key.current = null; setPhase("idle"); setMessage("");
  }
  /** Leaves the result for the landing page, forgetting this flow's remembered job and sign-in draft first. */
  function startOver(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    startAgain();
    void clearFlowDraft("portrait").catch(() => {}).finally(() => window.location.assign("/"));
  }
  const opening = phase === "opening";
  const developing = phase === "sending" || phase === "waiting";
  const ready = phase === "ready" && Boolean(preview);
  const stage: GenerationStage = opening || phase === "missing" || developing || phase === "ready" || phase === "unknown" || (phase === "error" && jobId) ? "result" : "photo";
  useEffect(() => { onStageChange?.(stage); }, [stage, onStageChange]);
  useEffect(() => { onJobChange?.(jobId); }, [jobId, onJobChange]);
  if (phase === "missing") return <div>
    <h3 className="font-display-zine text-xl font-bold">We couldn’t find this portrait</h3>
    <p className="mt-2 text-sm leading-relaxed text-[#62564d]">It may have been deleted, or it belongs to another account.</p>
    <p className="mt-5 text-sm"><a href="/library" className="font-semibold underline underline-offset-4">Go to My creations</a></p>
  </div>;
  return <div>
    {ready ? <><h3 className="font-display-zine text-xl font-bold">Your portrait is ready</h3><p className="mt-2 text-sm leading-relaxed text-[#62564d]">A little more you, in a whole new light.</p></>
      : opening ? <h3 className="font-display-zine text-xl font-bold">Opening your portrait…</h3>
      : developing ? <h3 className="font-display-zine text-xl font-bold">Your portrait is being drawn</h3>
      : <ReferenceIntro />}
    <PortraitEasel studio={studio} phase={ready ? "ready" : opening ? "loading" : developing ? "developing" : "reference"} preview={preview} />
    {developing && <p role="status" className="mt-5 text-center text-sm leading-relaxed text-[#62564d]">Good things take a moment. You can return to this page in this browser.</p>}
    {balance ? <p className="mt-5 text-sm leading-relaxed text-[#62564d]">{balance.available} of {balance.allowance} credits available{balance.reserved > 0 ? ` · ${balance.reserved} reserved` : ""}. Refreshes {new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(balance.resetsAt))} UTC.</p>
      : balanceError ? <p role="alert" className="mt-5 text-sm text-[#7a1c24]">Credits are unavailable. <button type="button" onClick={() => void refreshBalance()} className="underline">Try again</button></p>
      : <p role="status" className="mt-5 text-sm text-[#62564d]">Checking credits…</p>}
    {(phase === "idle" || (phase === "error" && !jobId)) && <><p className="mt-2 text-xs text-[#62564d]">1 credit per completed portrait.</p><button type="button" className={buttonClass} disabled={!photo || !balance || balance.available < 1} onClick={submit}>Create my portrait →</button></>}
    {ready && preview && <><p className="mt-5 text-sm leading-relaxed text-[#62564d]">Your watermarked portrait is saved in My creations until you delete it.</p><a href={preview} download="unordinary-you-portrait.webp" className={`${buttonClass} block`}>Download portrait ↓</a><a href="/" onClick={startOver} className="mt-4 inline-block text-sm font-semibold underline underline-offset-4">Start over</a></>}
    {message && <p role={phase === "error" || phase === "unknown" ? "alert" : "status"} className="mt-3 text-sm text-[#7a1c24]">{message}</p>}
    {(phase === "error" && jobId) && <button type="button" onClick={startAgain} className="mt-3 text-sm font-semibold underline">Start a new portrait</button>}
    {phase === "unknown" && <p className="mt-2 text-sm text-[#62564d]">Please contact support before trying again.</p>}
  </div>;
}
