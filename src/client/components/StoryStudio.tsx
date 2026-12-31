import { readCreditBalance, type Balance } from "../lib/useCredits";
import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { storyFormats, storyLength, storyPhotoLimit, storyPhotoTypes, storyThemeLimit, type StoryFormat } from "../../shared/story";
import { clearFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { readFlowLocation, useAccountRevision, useFlowUrl, useSignInDraft, type FlowLocation } from "../lib/flowState";
import { useStoryJobs } from "../lib/useStoryJobs";
import { PreservedSignIn } from "./PreservedSignIn";
import { SiteHeader } from "./SiteHeader";
import { LandingCard } from "./LandingCard";
import { LandingHero } from "./LandingHero";
import { LandingSection } from "./LandingSection";
import { PortraitTeaser } from "./PortraitTeaser";
import { storyActive, type StoryJob } from "./CreationCard";
import { StoryWorld } from "./story/StoryWorld";

export type Job = StoryJob;
type Preview = { id: string; url: string; video: boolean };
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
  const photoUrl = useObjectURL(photo);
  const config = format && storyFormats[format];
  const storyCreditCost = format && balance ? balance.costs[format] : 0;
  const count = storyLength(story);
  const storyValid = Boolean(config && count >= config.min && count <= config.max);
  const themeValid = storyLength(theme) <= storyThemeLimit;
  const { jobs, result, opening, missing, add } = useStoryJobs({ getToken, isSignedIn, target });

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

  const replaceUrl = useFlowUrl("story", { selection: step ? format : undefined, step: stepIds[step], result: step === 5 ? target?.id : undefined, view: undefined }, location => {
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

  // Back on the landing page. Inside the flow the story's world moves the focus.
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
      add(job);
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

  if (step > 0 && format) return <StoryWorld flow={{
    format, step, moved: () => navigation.current, mood, theme, story, count, storyValid, themeValid, photo, photoUrl, photoError, busy, message,
    isSignedIn, balance, cost: storyCreditCost, anotherActive: jobs.some(storyActive), authLoading, result, getToken,
    preview: preview && preview.id === result?.id ? preview : undefined,
    resultState: !isSignedIn ? authLoading ? "loading" : "signedOut" : missing ? "missing" : opening || !result ? "loading"
      : storyActive(result) ? "active" : result.status === "ready" ? "ready" : "failed",
    go, selectFormat, selectPhoto, create, startOver,
    setTheme: value => { change(); setTheme(value); },
    setMood: value => { change(); setMood(value); },
    setStory: value => { change(); setStory(value); },
    removePhoto: () => { change(); setPhoto(null); setPhotoError(""); },
    signIn: label => requestSignIn?.(prepareSignIn, label),
  }} />;

  return <>
    <SiteHeader balance={balance} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={requestSignIn?.(prepareSignIn, "Sign in")} />
    <main>
      <section className="story-studio">
        <div className="studio-toolbar" />
        {!initial.library && <div className="landing studio-enter">
          <LandingHero />
          <LandingSection id="story" title="Visualize your story" intro="Choose a format and tell us what happened, or what you imagined. Add a photo of yourself and the main character will look like you." link={{ href: "/examples", text: "See finished examples" }} headingRef={heading}>
            {(Object.keys(formats) as StoryFormat[]).map(key => <li key={key}><LandingCard title={storyFormats[key].label} detail={storyFormats[key].detail} onSelect={() => selectFormat(key)}
              picture={<img src={`/images/story/${formats[key].art}.webp`} alt="" style={{ objectPosition: formats[key].crop }} />} /></li>)}
          </LandingSection>
          <PortraitTeaser />
        </div>}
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
