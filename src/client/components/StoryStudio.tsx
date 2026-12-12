import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { ArrowDownToLine, ArrowLeft, ArrowRight, Check, ImagePlus } from "lucide-react";
import { storyFormats, storyLength, storyPhotoLimit, storyPhotoTypes, storyThemeLimit, storyCreditCost, type StoryFormat } from "../../shared/story";
import { clearStorySignInDraft, readStorySignInDraft, saveStorySignInDraft } from "../lib/signInDraft";
import { PreservedSignIn } from "./PreservedSignIn";
import { StoryViewer } from "./StoryViewer";

type Job = { id: string; format: StoryFormat; status: string };
type Preview = { id: string; url: string; video: boolean };
type Balance = { available: number; allowance: number; reserved: number; resetsAt: number };
const active = (job: Job) => !["ready", "failed", "unknown"].includes(job.status);
const steps = ["Format", "Theme", "Mood", "Story", "Photo", "Result"] as const;
const formats = {
  comicBook: { art: "comic", detail: "A cover and two comic pages" },
  childrensBook: { art: "book", detail: "A cover and four illustrated pages" },
  motionStory: { art: "motion", detail: "A 16-second film with music" },
};
const moodArtwork: Record<string, string> = { "newsprint-pop": "comic", "garden-watercolor": "book", "fluid-vector": "motion" };
const themes = ["An unlikely friendship", "A place that feels like home", "A little magic", "A strange dream"];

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
  const [step, setStep] = useState(0);
  const [draftLoaded, setDraftLoaded] = useState(!restoreDraft);
  const [format, setFormat] = useState<StoryFormat>();
  const [theme, setTheme] = useState("");
  const [mood, setMood] = useState("");
  const [story, setStory] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [target, setTarget] = useState<Job>();
  const [library, setLibrary] = useState(false);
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
  const count = storyLength(story);
  const storyValid = Boolean(config && count >= config.min && count <= config.max);
  const themeValid = storyLength(theme) <= storyThemeLimit;
  const result = target && (jobs.find(job => job.id === target.id) ?? target);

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
        if (!response.ok) throw new Error("credits_unavailable");
        const value = await response.json() as Balance;
        if (![value.available, value.allowance, value.reserved, value.resetsAt].every(Number.isFinite)) throw new Error("invalid_credits");
        if (!controller.signal.aborted) setBalance(value);
      } catch { if (!controller.signal.aborted) setBalance(null); }
    })();
    return () => controller.abort();
  }, [isSignedIn, jobStatuses, busy]);

  useEffect(() => {
    if (!restoreDraft) return;
    let cancelled = false;
    void readStorySignInDraft().then(draft => {
      if (!draft || cancelled || navigation.current) return;
      setFormat(draft.format); setMood(draft.mood); setTheme(draft.theme); setStory(draft.story); setPhoto(draft.photo);
      setStep(draft.moodStep ? draft.step ?? 4 : draft.step === 1 ? 1 : (draft.step ?? 3) + 1);
    }).catch(() => undefined).finally(() => { if (!cancelled) setDraftLoaded(true); });
    return () => { cancelled = true; };
  }, [restoreDraft]);

  useEffect(() => {
    if (isSignedIn && draftLoaded) void clearStorySignInDraft().catch(() => undefined);
  }, [isSignedIn, draftLoaded]);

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
          if (!controller.signal.aborted) setJobs(value.jobs);
        }
      } catch { /* The next poll can recover. */ }
      finally { if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 5000); }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [getToken, isSignedIn]);

  const resultId = result?.status === "ready" && step === 5 && !library ? result.id : undefined;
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
      } catch { if (!controller.signal.aborted) setMessage("The preview could not load. Reopen it from My stories to try again."); }
    }
    void open();
    return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
  }, [getToken, isSignedIn, resultId, resultFormat, target]);

  useEffect(() => {
    if (!navigation.current) return;
    heading.current?.focus({ preventScroll: true });
    if (heading.current && heading.current.getBoundingClientRect().top < 0) heading.current.scrollIntoView({ block: "start" });
  }, [step, library]);

  function go(next: number) {
    navigation.current = true;
    setMessage("");
    setLibrary(false);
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
    if (!format || !storyValid || !themeValid || busy || !isSignedIn) return;
    setBusy(true); setMessage("");
    requestId.current ??= crypto.randomUUID();
    try {
      const body = new FormData();
      for (const [key, value] of Object.entries({ id: requestId.current, format, mood, theme, story })) body.set(key, value);
      if (photo) body.set("photo", photo);
      const response = await request("/api/stories", { method: "POST", body });
      if (!response.ok && response.status === 413) throw new Error("That photo is too large.");
      if (response.status === 402) { requestId.current = undefined; throw new Error(`You need ${storyCreditCost} credits for a story. Your credits refresh next month.`); }
      const value = await response.json().catch(() => ({})) as { id?: string; error?: string };
      if (!response.ok || !value.id) throw new Error(value.error || "Could not start your story.");
      const job = { id: value.id, format, status: "pending" };
      setTarget(job);
      setJobs(previous => previous.some(item => item.id === job.id) ? previous : [job, ...previous]);
      requestId.current = undefined;
      void clearStorySignInDraft().catch(() => undefined);
      go(5);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not start your story."); }
    finally { setBusy(false); }
  }

  function showLibrary() {
    navigation.current = true;
    setLibrary(true);
    setPreview(undefined);
    setMessage("");
  }

  function reset() {
    void clearStorySignInDraft().catch(() => undefined);
    change(); setPhoto(null); setPhotoError(""); setFormat(undefined); setTheme(""); setMood(""); setStory("");
    setTarget(undefined); setPreview(undefined); go(0);
  }

  async function prepareSignIn() {
    if (format && step >= 1 && step <= 4) await saveStorySignInDraft({ format, mood, theme, story, photo, step, moodStep: true });
  }

  return <>
    <header className="story-site-header">
      <a className="font-display-zine" href="/">Unordinary You</a>
      <nav className="story-header-actions" aria-label="Account">
        {isSignedIn && balance && <span className="story-credit-count" title={`${balance.available} of ${balance.allowance} credits available${balance.reserved ? `, ${balance.reserved} reserved` : ""}`}>
          {balance.available} {balance.available === 1 ? "credit" : "credits"}{balance.reserved > 0 && <small> · {balance.reserved} reserved</small>}
        </span>}
        <button type="button" className="studio-link" disabled={busy} aria-pressed={library} onClick={library ? () => go(step) : showLibrary}>
          {library ? "Back to studio" : "My stories"}
        </button>
      {authLoading ? <span className="story-account-skeleton" role="status" aria-label="Loading account" /> : isSignedIn ? account : requestSignIn?.(prepareSignIn, "Sign in")}
    </nav>
    </header>
    <main>
    <section className="story-studio">
    <div className="studio-toolbar">
      {!library && step > 0 && <ol className="studio-steps" aria-label="Story progress">
        {steps.map((label, index) => <li key={label} aria-current={!library && step === index ? "step" : undefined} data-done={!library && index < step}>
          <span>{label}</span>
        </li>)}
      </ol>}
    </div>

    {library ? <section className="studio-narrow studio-enter">
      <h2 tabIndex={-1} ref={heading}>My stories</h2>
      {!isSignedIn ? requestSignIn?.(prepareSignIn, "Sign in") : !jobs.length ? <p>Your finished stories will appear here.</p> :
        <ul className="studio-library">
          {jobs.map(job => <li key={job.id}>
            <strong>{storyFormats[job.format].label}</strong>
            <button type="button" className="studio-link" onClick={() => { setPreview(undefined); setTarget({ ...job }); go(5); }}>
              {active(job) ? "View progress" : job.status === "ready" ? "Open result" : "View status"}
            </button>
          </li>)}
        </ul>}
    </section> : <>
      {step === 0 && <section className="studio-enter">
        <div className="studio-intro">
          <h1 tabIndex={-1} ref={heading}>Visualize your story<span>.</span></h1>
          <p>Choose how you’d like to tell it.</p>
        </div>
        <div className="studio-formats">
          {(Object.keys(formats) as StoryFormat[]).map(key => <button
            key={key} type="button" className={`studio-format studio-format--${formats[key].art}`} onClick={() => selectFormat(key)}>
            <img src={`/images/story/${formats[key].art}.webp`} alt="" />
            <span className="studio-format-copy">
              <strong>{storyFormats[key].label}</strong>
              <span>{formats[key].detail}</span>
              <span className="studio-format-arrow"><ArrowRight size={20} aria-hidden="true" /></span>
            </span>
          </button>)}
        </div>
      </section>}

      {step === 1 && config && <form className="studio-narrow studio-enter" onSubmit={event => { event.preventDefault(); if (themeValid) go(2); }}>
        <h2 tabIndex={-1} ref={heading}>What’s the theme?</h2>
        <label className="studio-label" htmlFor="story-theme">Start with a short idea <span className="studio-optional">(optional)</span></label>
        <input id="story-theme" className="studio-input" placeholder="A secret door in the city" value={theme}
          onInput={event => { change(); setTheme(event.currentTarget.value); }} />
        <div className="studio-chips" aria-label="Theme ideas">
          {themes.map(idea => <button type="button" key={idea} aria-pressed={theme === idea} onClick={() => { change(); setTheme(idea); }}>{idea}</button>)}
        </div>
        {storyLength(theme) > storyThemeLimit && <p className="studio-error" role="alert">Keep the theme under 120 characters.</p>}
        <div className="studio-actions">
          <button type="button" className="studio-back" onClick={() => go(0)}><ArrowLeft size={17} /> Back</button>
          <button className="studio-primary" disabled={!themeValid}>{theme.trim() ? "Continue" : "Skip"} <ArrowRight size={18} /></button>
        </div>
      </form>}

      {step === 2 && config && <section className="studio-narrow studio-enter">
        <h2 tabIndex={-1} ref={heading}>Choose a visual mood</h2>
        <div className="studio-mood-grid">
          {Object.entries(config.moods).map(([id, label]) => <button type="button" key={id}
            className="studio-format" onClick={() => { change(); setMood(id); go(3); }}>
            <img src={`/images/story/${moodArtwork[id] ?? id}.webp`} alt="" />
            <span className="studio-format-copy"><strong>{label}</strong>
              <span className="studio-format-arrow"><ArrowRight size={20} aria-hidden="true" /></span>
            </span>
          </button>)}
        </div>
        <div className="studio-actions">
          <button type="button" className="studio-back" onClick={() => go(1)}><ArrowLeft size={17} /> Back</button>
        </div>
      </section>}

      {step === 3 && config && <form className="studio-narrow studio-enter" onSubmit={event => { event.preventDefault(); if (storyValid) go(4); }}>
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
      </form>}

      {step === 4 && format && <form className="studio-narrow studio-enter" onSubmit={create}>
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
        {isSignedIn && jobs.some(active) && <p className="studio-count" role="status">One story is already in progress. You can follow it in My stories.</p>}
      </form>}

      {step === 5 && result && <section className="studio-narrow studio-enter studio-result" aria-live="polite">
        <h2 tabIndex={-1} ref={heading}>{active(result) ? "Your story is taking shape" : result.status === "ready" ? "Your story is ready" : "Your story couldn’t be completed"}</h2>
        {active(result) && <><div className="studio-progress" aria-label="Creating your story" role="progressbar" />
          <p>You can close this page and find your story in My stories when it’s ready.</p>
          <p className="studio-credits">{storyCreditCost} credits are reserved. They’re spent when the story is ready and returned if it can’t be completed.</p></>}
        {(result.status === "failed" || result.status === "unknown") && <p className="studio-credits">Your {storyCreditCost} reserved credits were returned.</p>}
        {result.status === "ready" && preview?.id === result.id && <div className="studio-preview">
          {preview.video ? <video src={preview.url} controls playsInline /> : <StoryViewer id={result.id} getToken={getToken} />}
          <a className="studio-primary" href={preview.url} download={preview.video ? "story.mp4" : "story.pdf"}><ArrowDownToLine size={18} /> Download {preview.video ? "MP4" : "PDF"}</a>
        </div>}
        {result.status === "ready" && preview?.id !== result.id && !message && <p>Loading preview…</p>}
        {result.status === "failed" && config && <button className="studio-back" type="button" onClick={() => go(4)}><ArrowLeft size={17} /> Back to your draft</button>}
        {!active(result) && <button className="studio-back" type="button" onClick={reset}><Check size={17} /> Start another story</button>}
      </section>}
    </>}
    {message && <p role="alert" className="studio-error">{message}</p>}
    </section>
    </main>
  </>;
}

function AccountWorkspace() {
  const { userId, getToken, isSignedIn, isLoaded } = useAuth();
  const [identity, setIdentity] = useState({ userId, revision: 0 });
  if (isLoaded && userId !== identity.userId) {
    setIdentity({ userId, revision: identity.revision + (identity.userId ? 1 : 0) });
  }
  return <StoryWorkspace key={identity.revision} restoreDraft={identity.revision === 0} getToken={getToken} isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    requestSignIn={(prepare, label) => <PreservedSignIn prepare={prepare} className={label === "Sign in" ? "studio-link" : "studio-primary"} disabled={!isLoaded}>{label}</PreservedSignIn>} />;
}

export default function StoryStudio() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <StoryWorkspace getToken={async () => null}
    requestSignIn={(_prepare, label) => <button type="button" className="studio-link" disabled title="Sign-in is currently unavailable">{label}</button>} />;
  return <ClerkProvider publishableKey={key}><AccountWorkspace /></ClerkProvider>;
}
