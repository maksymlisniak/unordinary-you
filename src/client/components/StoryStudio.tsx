import { readCreditBalance, type Balance } from "../lib/useCredits";
import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { ArrowDownToLine, ArrowLeft, ArrowRight, Check, ImagePlus } from "lucide-react";
import { storyFormats, storyLength, storyPhotoLimit, storyPhotoTypes, storyThemeLimit, type StoryFormat } from "../../shared/story";
import { clearFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { landingHref, readFlowLocation, useAccountRevision, useFlowUrl, useSignInDraft, type FlowLocation } from "../lib/flowState";
import { adventureArtwork, storyThemes, themeArtwork } from "../lib/story-artwork";
import { PreservedSignIn } from "./PreservedSignIn";
import { StoryViewer } from "./StoryViewer";
import { SiteHeader } from "./SiteHeader";
import { FlowProgress } from "./FlowProgress";
import { LandingCard } from "./LandingCard";
import { LandingHero } from "./LandingHero";
import { LandingSection } from "./LandingSection";
import { OpenDoor, PhotoToHero, Voyage } from "./StoryArtwork";
import { StoryDetails } from "./StoryDetails";
import { PortraitTeaser } from "./PortraitTeaser";
import { storyActive, type StoryJob } from "./CreationCard";

export type Job = StoryJob;
type Preview = { id: string; url: string; video: boolean };
const active = storyActive;
const steps = ["Theme", "Mood", "Story", "Photo", "Result"] as const;
const formats = {
  comicBook: { art: "comic-v2", crop: "55% 50%" },
  childrensBook: { art: "book-v2", crop: "50% 50%" },
  motionStory: { art: "motion-v2", crop: "46% 50%" },
};
const stepIds = [undefined, "theme", "mood", "story", "photo", "result"] as const;
type StoryValues = { format: StoryFormat; mood: string; theme: string; story: string };
const isFormat = (value: unknown): value is StoryFormat => typeof value === "string" && Object.hasOwn(storyFormats, value);

/** Where a URL (or a restored draft) puts the flow. Steps after the story need valid text; results need an id. */
function storyPosition(location: FlowLocation, storyText = "") {
  const format = isFormat(location.selection) ? location.selection : undefined;
  let step = format ? Math.max(1, stepIds.indexOf(location.step as never)) : 0;
  if (step === 5 && !location.result) step = 4;
  if (step === 4 && format) { const { min, max } = storyFormats[format]; const count = storyLength(storyText); if (count < min || count > max) step = 3; }
  return { format, step, result: step === 5 ? location.result : undefined, library: location.view === "library" };
}

function useObjectURL(photo: File | null) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!photo) { setUrl(""); return; }
    const next = URL.createObjectURL(photo);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photo]);
  return url;
}

export function StoryWorkspace({ getToken, isSignedIn, authLoading = false, requestSignIn, account, restoreDraft = true }: {
  authLoading?: boolean;
  getToken: () => Promise<string | null>;
  isSignedIn?: boolean;
  requestSignIn?: (prepare: () => Promise<void>, label: "Sign in" | "Sign in to create") => ReactNode;
  account?: ReactNode;
  restoreDraft?: boolean;
}) {
  const [initial] = useState(() => storyPosition(readFlowLocation("story")));
  const [step, setStep] = useState(initial.step);
  const [format, setFormat] = useState<StoryFormat | undefined>(initial.format);
  const [theme, setTheme] = useState("");
  const [mood, setMood] = useState(() => initial.format ? Object.keys(storyFormats[initial.format].moods)[0] : "");
  const [story, setStory] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const [target, setTarget] = useState<Job | undefined>(() => initial.result && initial.format ? { id: initial.result, format: initial.format, status: "pending" } : undefined);
  // My creations lives at /library; `?view=library` is kept as a redirect for old links.
  useEffect(() => { if (initial.library) window.location.replace("/library"); }, []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [balance, setBalance] = useState<Balance | null>();
  const requestId = useRef<string>(undefined);
  const navigation = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const photoUrl = useObjectURL(photo);
  const config = format && storyFormats[format];
  const storyCreditCost = format && balance ? balance.costs[format] : 0;
  const count = storyLength(story);
  const storyValid = Boolean(config && count >= config.min && count <= config.max);
  const themeValid = storyLength(theme) <= storyThemeLimit;
  const known = target && jobs.find(job => job.id === target.id);
  // A result link waits for the account's jobs before claiming any status; a job missing from them is not this account's.
  const result = target && (known ?? (jobsLoaded ? undefined : target));
  const opening = Boolean(target && !known && !jobsLoaded);

  async function request(url: string, init?: RequestInit) {
    const token = await getToken();
    if (!token) throw new Error("Please sign in again.");
    return fetch(url, { ...init, headers: { Authorization: `Bearer ${token}` } });
  }

  const jobStatuses = jobs.map(job => job.status).join();
  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await request("/api/credits", { signal: controller.signal });
        const value = await readCreditBalance(response);
        if (!controller.signal.aborted) setBalance(value);
      } catch { if (!controller.signal.aborted) setBalance(null); }
    })();
    return () => controller.abort();
  }, [isSignedIn, jobStatuses, busy]);

  const replaceUrl = useFlowUrl("story", { selection: format, step: stepIds[step], result: step === 5 ? target?.id : undefined, view: undefined }, location => {
    const next = storyPosition(location, story);
    if (next.library) { window.location.replace("/library"); return; }
    setMessage(""); setFormat(next.format); setStep(next.step);
    if (next.format) setMood(previous => Object.hasOwn(storyFormats[next.format!].moods, previous) ? previous : Object.keys(storyFormats[next.format!].moods)[0]);
    if (next.result) setTarget(previous => previous?.id === next.result ? previous : { id: next.result!, format: next.format!, status: "pending" });
  });

  useSignInDraft<StoryValues>("story", { restore: restoreDraft, isSignedIn, apply: ({ step: savedStep, values, photo: savedPhoto }) => {
    if (navigation.current || !isFormat(values.format)) return;
    const moods = storyFormats[values.format].moods;
    const text = typeof values.story === "string" ? values.story : "";
    replaceUrl();
    setFormat(values.format); setMood(typeof values.mood === "string" && Object.hasOwn(moods, values.mood) ? values.mood : Object.keys(moods)[0]);
    setTheme(typeof values.theme === "string" ? values.theme : ""); setStory(text); setPhoto(savedPhoto);
    setStep(Math.min(4, storyPosition({ selection: values.format, step: savedStep }, text).step));
  } });

  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const token = await getToken();
        if (!token || controller.signal.aborted) return;
        const response = await fetch("/api/stories", { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        if (response.ok) {
          const value = await response.json() as { jobs: Job[] };
          if (!controller.signal.aborted) { setJobs(value.jobs); setJobsLoaded(true); }
        }
      } catch { /* The next poll can recover. */ }
      finally { if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 5000); }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [getToken, isSignedIn]);

  const resultId = result?.status === "ready" && step === 5 ? result.id : undefined;
  const resultFormat = result?.format;
  useEffect(() => {
    if (!resultId || !isSignedIn) return;
    const controller = new AbortController();
    let objectURL: string | undefined;
    async function open() {
      try {
        const token = await getToken();
        if (!token || controller.signal.aborted) return;
        const response = await fetch(`/api/stories/${resultId}/file`, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error("The result is unavailable.");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectURL = URL.createObjectURL(blob);
        setPreview({ id: resultId!, url: objectURL, video: resultFormat === "motionStory" });
      } catch { if (!controller.signal.aborted) setMessage("The preview could not load. Reopen it from My creations to try again."); }
    }
    void open();
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [getToken, isSignedIn, resultId, resultFormat, target]);

  useEffect(() => {
    if (!navigation.current) return;
    heading.current?.focus({ preventScroll: true });
    if (heading.current && heading.current.getBoundingClientRect().top < 0) heading.current.scrollIntoView({ block: "start" });
  }, [step]);

  function go(next: number) {
    navigation.current = true;
    setMessage("");
    setStep(next);
  }

  function change() { requestId.current = undefined; }

  function selectFormat(next: StoryFormat) {
    if (next !== format) {
      change();
      setFormat(next);
      setMood(Object.keys(storyFormats[next].moods)[0]);
    }
    go(1);
  }

  function selectPhoto(next: File | undefined) {
    if (!next) return;
    if (!storyPhotoTypes.includes(next.type) || !next.size || next.size > storyPhotoLimit) {
      setPhotoError("Choose a JPG, PNG or WebP under 8 MB.");
      return;
    }
    change(); setPhoto(next); setPhotoError("");
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!format || !storyValid || !themeValid || busy || !isSignedIn || !balance || balance.available < storyCreditCost) return;
    setBusy(true); setMessage("");
    requestId.current ??= crypto.randomUUID();
    try {
      const body = new FormData();
      for (const [key, value] of Object.entries({ id: requestId.current, format, mood, theme, story })) body.set(key, value);
      if (photo) body.set("photo", photo);
      const response = await request("/api/stories", { method: "POST", body });
      if (!response.ok && response.status === 413) throw new Error("That photo is too large.");
      if (response.status === 402) { requestId.current = undefined; throw new Error("You don’t have enough credits for this story."); }
      if (response.status === 409) requestId.current = undefined;
      const value = await response.json().catch(() => ({})) as { id?: string; error?: string };
      if (!response.ok || !value.id) throw new Error(value.error || "Could not start your story.");
      const job = { id: value.id, format, mood, status: "pending" };
      setTarget(job);
      setJobs(previous => previous.some(item => item.id === job.id) ? previous : [job, ...previous]);
      requestId.current = undefined;
      void clearFlowDraft("story").catch(() => undefined);
      replaceUrl(); go(5);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start your story."); }
    finally { setBusy(false); }
  }

  /** Leaves the result for the landing page, discarding the story draft first. */
  function startOver(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    void clearFlowDraft("story").catch(() => undefined).finally(() => window.location.assign("/"));
  }

  async function prepareSignIn() {
    // Same rule in every flow: save the choices of an input step; a landing or result URL needs no draft.
    if (format && step >= 1 && step <= 4) await saveFlowDraft<StoryValues>("story", { step: stepIds[step]!, values: { format, mood, theme, story }, photo });
    else await clearFlowDraft("story");
  }

  return <>
    <SiteHeader balance={balance} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={requestSignIn?.(prepareSignIn, "Sign in")} />
    <main>
    <section className="story-studio">
    {format && step > 0 ? <FlowProgress label="Story progress" choice={storyFormats[format].label} changeHref={landingHref("story")} changeLabel="Change format" steps={steps} current={step - 1} />
      : <div className="studio-toolbar" />}

    {initial.library ? null : <>
      {step === 0 && <div className="landing studio-enter">
        <LandingHero />
        <LandingSection id="story" title="Visualize your story" intro="Choose a format and tell us what happened, or what you imagined. Add a photo of yourself and the main character will look like you." link={{ href: "/examples", text: "See finished examples" }} headingRef={heading}>
          {(Object.keys(formats) as StoryFormat[]).map(key => <li key={key}><LandingCard title={storyFormats[key].label} detail={storyFormats[key].detail} onSelect={() => selectFormat(key)}
            picture={<img src={`/images/story/${formats[key].art}.webp`} alt="" style={{ objectPosition: formats[key].crop }} />} /></li>)}
        </LandingSection>
        <PortraitTeaser />
      </div>}

      {step === 1 && format && <form className="studio-narrow studio-wide studio-enter" onSubmit={event => { event.preventDefault(); if (themeValid) go(2); }}>
        <h2 tabIndex={-1} ref={heading}>What’s the theme?</h2>
        <label className="studio-label" htmlFor="story-theme">Start with a short idea <span className="studio-optional">(optional)</span></label>
        <input id="story-theme" className="studio-input" placeholder="A secret door in the city" value={theme}
          onInput={event => { change(); setTheme(event.currentTarget.value); }} />
        <div className="studio-theme-grid" aria-label="Theme ideas">
          {storyThemes.map(({ id, label }) => <button type="button" key={id} aria-pressed={theme === label} onClick={() => { change(); setTheme(label); }}>
            <img {...themeArtwork(format, id)} alt="" /><span>{label}</span>
          </button>)}
        </div>
        {storyLength(theme) > storyThemeLimit && <p className="studio-error" role="alert">Keep the theme under 120 characters.</p>}
        <div className="studio-actions">
          <button type="button" className="studio-back" onClick={() => go(0)}><ArrowLeft size={17} /> Back</button>
          <button className="studio-primary" disabled={!themeValid}>{theme.trim() ? "Continue" : "Skip"} <ArrowRight size={18} /></button>
        </div>
      </form>}

      {step === 2 && format && config && <section className="studio-narrow studio-wide studio-enter">
        <h2 tabIndex={-1} ref={heading}>Choose a visual mood</h2>
        <div className="studio-mood-grid">
          {Object.entries(config.moods).map(([id, label]) => <button type="button" key={id}
            className="studio-format" onClick={() => { change(); setMood(id); go(3); }}>
            <img {...adventureArtwork(id, "door")} alt="" />
            <span className="studio-format-copy"><strong>{label}</strong>
              <span className="studio-format-arrow"><ArrowRight size={20} aria-hidden="true" /></span>
            </span>
          </button>)}
        </div>
        <div className="studio-actions">
          <button type="button" className="studio-back" onClick={() => go(1)}><ArrowLeft size={17} /> Back</button>
        </div>
      </section>}

      {step === 3 && format && config && <div className="studio-beside studio-enter"><form className="studio-narrow" onSubmit={event => { event.preventDefault(); if (storyValid) go(4); }}>
        <h2 tabIndex={-1} ref={heading}>Tell your story</h2>
        <p>Who’s there, what happens, and what should we remember?</p>
        <label className="sr-only" htmlFor="story-text">Your story</label>
        <textarea id="story-text" className="studio-input studio-text" rows={6} placeholder="It began when…" value={story}
          aria-describedby="story-length" onInput={event => { change(); setStory(event.currentTarget.value); }} />
        <p id="story-length" className={`studio-count ${count > config.max ? "studio-error" : ""}`}>
          <span>{config.min}–{config.max} characters</span><span>{count} / {config.max}</span>
        </p>
        <div className="studio-actions">
          <button type="button" className="studio-back" onClick={() => go(2)}><ArrowLeft size={17} /> Back</button>
          <button className="studio-primary" disabled={!storyValid}>Continue <ArrowRight size={18} /></button>
        </div>
      </form><OpenDoor format={format} mood={mood} /></div>}

      {step === 4 && format && <div className="studio-beside studio-enter"><form className="studio-narrow" onSubmit={create}>
        <h2 tabIndex={-1} ref={heading}>Add a reference photo</h2>
        <p>Use a photo to make the main character look like you or someone in the story.</p>
        <input type="file" ref={fileInput} hidden aria-label="Upload a reference photo" accept={storyPhotoTypes.join(",")} disabled={busy}
          onChange={event => { selectPhoto(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
        <div className="studio-upload" data-dragging={dragging}
          onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => { event.preventDefault(); setDragging(false); if (!busy) selectPhoto(event.dataTransfer.files[0]); }}>
          {photo && photoUrl ? <div className="studio-photo">
            <img src={photoUrl} alt="Your reference photo" />
            <div><p>{photo.name}</p><button type="button" className="studio-link" disabled={busy} onClick={() => fileInput.current?.click()}>Replace photo</button>
              <button type="button" className="studio-link" disabled={busy} onClick={() => { change(); setPhoto(null); setPhotoError(""); }}>Remove</button></div>
          </div> : <button type="button" className="studio-upload-button" disabled={busy} onClick={() => fileInput.current?.click()}>
            <ImagePlus size={27} aria-hidden="true" /><strong>Choose a photo</strong><span>or drop a JPG, PNG or WebP here · up to 8 MB</span>
          </button>}
        </div>
        {photoError && <p className="studio-error" role="alert">{photoError}</p>}
        {isSignedIn && <p className="studio-credits" role="status">
          {balance ? <>This story uses <strong>{storyCreditCost} credits</strong>. {balance.available} of {balance.allowance} available{balance.reserved > 0 ? ` · ${balance.reserved} reserved` : ""}. Refreshes {new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(balance.resetsAt))} UTC.
            <span>Credits are reserved when you start and returned if the story can’t be completed.</span></>
            : balance === null ? "Credits are temporarily unavailable." : "Checking credits…"}
        </p>}
        <div className="studio-actions">
          <button type="button" className="studio-back" disabled={busy} onClick={() => go(3)}><ArrowLeft size={17} /> Back</button>
          {isSignedIn ? <button className="studio-primary" disabled={busy || jobs.some(active) || !balance || balance.available < storyCreditCost}>
            {busy ? "Starting…" : photo ? "Create story" : "Create without a photo"} <ArrowRight size={18} />
          </button> : requestSignIn?.(prepareSignIn, "Sign in to create")}
        </div>
        {isSignedIn && balance && balance.available < storyCreditCost && <p className="studio-error" role="alert">You need {storyCreditCost} credits for a story. Your credits refresh next month.</p>}
        {isSignedIn && jobs.some(active) && <p className="studio-count" role="status">One story is already in progress. You can follow it in My creations.</p>}
      </form><PhotoToHero mood={mood} /></div>}

      {step === 5 && !isSignedIn && <section className="studio-narrow studio-enter">
        <h2 tabIndex={-1} ref={heading}>{authLoading ? "Opening your story…" : "Sign in to see your story"}</h2>
        <div className="studio-actions">{authLoading ? <span role="status">Loading sign-in…</span> : requestSignIn?.(prepareSignIn, "Sign in")}</div>
        {format && !authLoading && <Voyage format={format} />}
      </section>}

      {step === 5 && isSignedIn && opening && <section className="studio-narrow studio-enter studio-result" aria-live="polite">
        <h2 tabIndex={-1} ref={heading}>Opening your story…</h2>
        <div className="studio-progress" aria-label="Loading your story" role="progressbar" />
      </section>}

      {step === 5 && isSignedIn && target && !result && <section className="studio-narrow studio-enter studio-result">
        <h2 tabIndex={-1} ref={heading}>We couldn’t find this story</h2>
        <p>It may have been deleted, or it belongs to another account.</p>
        <a className="studio-back" href="/library">Go to My creations</a>
      </section>}

      {step === 5 && isSignedIn && result && !opening && <section className="studio-narrow studio-enter studio-result" aria-live="polite">
        <h2 tabIndex={-1} ref={heading}>{active(result) ? "Your story is taking shape" : result.status === "ready" ? "Your story is ready" : "Your story couldn’t be completed"}</h2>
        {active(result) && <><div className="studio-progress" aria-label="Creating your story" role="progressbar" />
          <p>You can close this page and find your story in My creations when it’s ready.</p>
          <p className="studio-credits">Credits are reserved for this story. They’re spent when the story is ready and returned if it can’t be completed.</p>
          <Voyage format={result.format} mood={result.mood} /></>}
        {(result.status === "failed" || result.status === "unknown") && <p className="studio-credits">Your reserved credits were returned.</p>}
        {result.status === "ready" && preview?.id === result.id && <div className="studio-preview">
          {preview.video ? <video src={preview.url} controls playsInline /> : <StoryViewer id={result.id} getToken={getToken} />}
          <a className="studio-primary" href={preview.url} download={preview.video ? "story.mp4" : "story.pdf"}><ArrowDownToLine size={18} /> Download {preview.video ? "MP4" : "PDF"}</a>
        </div>}
        {result.status === "ready" && preview?.id !== result.id && !message && <p>Loading preview…</p>}
        {result.status === "failed" && config && <button className="studio-back" type="button" onClick={() => go(4)}><ArrowLeft size={17} /> Back to your draft</button>}
        {!active(result) && <a className="studio-back" href="/" onClick={startOver}><Check size={17} /> Start over</a>}
        {!active(result) && <StoryDetails key={result.id} job={result} />}
      </section>}
    </>}
    {message && <p role="alert" className="studio-error">{message}</p>}
    </section>
    </main>
  </>;
}

function AccountWorkspace() {
  const { userId, getToken, isSignedIn, isLoaded } = useAuth();
  const revision = useAccountRevision(userId, isLoaded);
  return <StoryWorkspace key={revision} restoreDraft={revision === 0} getToken={getToken} isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    requestSignIn={(prepare, label) => <PreservedSignIn prepare={prepare} className={label === "Sign in" ? "studio-link" : "studio-primary"} disabled={!isLoaded}>{label}</PreservedSignIn>} />;
}

export default function StoryStudio() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <StoryWorkspace getToken={async () => null}
    requestSignIn={(_prepare, label) => <button type="button" className="studio-link" disabled title="Sign-in is currently unavailable">{label}</button>} />;
  return <ClerkProvider publishableKey={key}><AccountWorkspace /></ClerkProvider>;
}
