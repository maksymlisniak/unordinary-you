import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { portraitStyleBySlug, type PortraitStyleSlug } from "../../shared/portrait";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import type { PublicStyle } from "../lib/styles";
import { clearFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { landingHref, readFlowLocation, useAccountRevision, useFlowUrl, useSignInDraft, type FlowLocation } from "../lib/flowState";
import { useCreditBalance, usePortraitGeneration } from "../lib/usePortraitGeneration";
import { EaselPicture, type EaselView } from "./portrait/EaselPicture";
import { PortraitCost } from "./portrait/PortraitCost";
import { StylePicker } from "./portrait/StylePicker";
import { PreservedSignIn } from "./PreservedSignIn";
import { StudioHeader } from "./StudioHeader";

const steps = ["Photo", "Result"] as const;
/** The create button appears where "Start a new portrait" was: the second tap of a double tap must never spend a credit. */
const beforeSpending = 600;
type SignIn = (prepare: () => Promise<void>, label: "Sign in" | "Sign in to create") => ReactNode;
type PortraitValues = { style: string };
/** What the page is doing. `closed` is a result that cannot be shown while the styles are unavailable. */
type View = "photo" | "opening" | "sending" | "waiting" | "result" | "failed" | "unknown" | "missing" | "signin" | "closed";
const makingTitles: Record<PortraitStyleSlug, string> = { "doodle-you": "We’re doodling you", "paper-cut-collage": "Piecing you together", crayon: "We’re colouring you in" };
const easelViews: Partial<Record<View, EaselView>> = { photo: "photo", opening: "opening", sending: "making", waiting: "making", result: "result" }; // Otherwise the canvas is at rest.

/** Where a URL puts the flow. A style is chosen on the landing page or in the picker; without a catalogue style there is nothing to show. */
function portraitPosition(location: FlowLocation) {
  const style = portraitStyleBySlug(location.selection)?.slug;
  const result = style && location.step === "result" ? location.result : undefined;
  return { style, result };
}

/** Photo → Result, all on one easel in one room. Only catalogue styles are offered; the server validates the style id. */
export function PortraitWorkspace({ getToken, userId = null, isSignedIn, authLoading = false, account, requestSignIn, initialStyles, restoreDraft = true }: {
  getToken: () => Promise<string | null>; userId?: string | null; isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode;
  requestSignIn?: SignIn; initialStyles?: ReadonlyArray<PublicStyle>; restoreDraft?: boolean;
}) {
  const studio = usePortraitStudio(initialStyles, { syncUrl: false });
  // `picked`: the style was changed on this page. `visit` counts Back/Forward moves; each one opens its address afresh.
  const [position, setPosition] = useState(() => ({ ...portraitPosition(readFlowLocation("portrait")), picked: false, visit: 0 }));
  const [uncovered, setUncovered] = useState<string | null>(null);
  const watched = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const art = portraitStyleBySlug(position.style);
  const selected = art && studio.styles.find(style => style.slug === art.slug);
  const credits = useCreditBalance(getToken, Boolean(isSignedIn));
  const job = usePortraitGeneration({
    enabled: Boolean(isSignedIn), styleId: selected?.id, photo: studio.photoFile, getToken, userId,
    initialJobId: position.result, openFinished: !position.picked, visit: position.visit, credits,
  });
  const { jobId, phase, message, preview } = job;

  // A portrait finished while this page watched is uncovered on the easel first; one opened later is simply there.
  if (phase === "sending" || phase === "waiting") watched.current = true;
  else if (phase !== "ready") watched.current = false;
  const view: View = position.result && !isSignedIn ? authLoading ? "opening" : "signin"
    : position.result && !selected ? studio.isLoadingStyles ? "opening" : "closed"
    : phase === "error" ? jobId ? "failed" : "photo"
    : phase === "ready" ? watched.current && uncovered !== preview ? "waiting" : "result"
    : phase === "idle" ? "photo" : phase;
  const making = view === "sending" || view === "waiting";

  // The address names a result as soon as there is a job for it; while the photo is being sent it still names the photo step.
  const shownJob = view === "photo" ? undefined : jobId ?? position.result;
  const previousJob = useRef(shownJob);
  const leavingResult = useRef(false);
  const replaceUrl = useFlowUrl("portrait", { selection: position.style, step: shownJob ? "result" : "photo", result: shownJob }, location => {
    const next = portraitPosition(location);
    setPosition(previous => ({ ...next, picked: false, visit: previous.visit + 1 }));
  });
  // A job that appears or disappears by itself takes over the current history entry. "Make another" is a step of its own.
  if (previousJob.current !== shownJob) {
    if (!leavingResult.current) replaceUrl();
    leavingResult.current = false;
    previousJob.current = shownJob;
  }

  useEffect(() => { if (!position.style) window.location.replace(landingHref("portrait")); }, [position.style]);
  useEffect(() => { if (art) studio.selectStyle(art.slug); }, [art?.slug]); // The hook keeps the photo; the URL owns the style.

  useSignInDraft<PortraitValues>("portrait", { restore: restoreDraft, isSignedIn, apply: ({ values, photo }) => {
    const style = portraitStyleBySlug(values.style)?.slug;
    if (!style) return;
    replaceUrl();
    setPosition(previous => previous.style === style ? previous : { ...previous, style, result: undefined });
    if (photo) studio.handleFileChange(photo);
  } });

  // The controls of the last view are gone, so continue from the heading; never pull focus away from anything else.
  const previousView = useRef(view);
  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    const active = document.activeElement;
    if (!active || active === document.body || active === heading.current) heading.current?.focus({ preventScroll: true });
  }, [view]);

  const pick = useCallback((style: PortraitStyleSlug) => {
    replaceUrl(); // Comparing styles should not fill the history; Back still leaves the page.
    setPosition(previous => ({ ...previous, style, picked: true }));
  }, [replaceUrl]);

  const returnedAt = useRef(-beforeSpending);
  function create() {
    if (!job.canSubmit || performance.now() - returnedAt.current < beforeSpending) return;
    window.scrollTo?.({ top: 0 });
    void job.submit();
  }
  /** Back to the photo step with the photo still on the easel. The finished portrait stays in My creations, and one step back in history. */
  function makeAnother() {
    void clearFlowDraft("portrait").catch(() => {}); // The draft also expires by itself.
    leavingResult.current = view === "result";
    returnedAt.current = performance.now();
    job.startAgain();
    window.scrollTo?.({ top: 0 });
    setPosition(previous => ({ ...previous, result: undefined, picked: true }));
  }
  async function prepareSignIn() {
    // Same rule in every flow: save the choices of an input step; a result URL needs no draft.
    if (position.style && !position.result) await saveFlowDraft<PortraitValues>("portrait", { step: "photo", values: { style: position.style }, photo: studio.photoFile });
    else await clearFlowDraft("portrait");
  }

  if (!art) return null;
  const hasPhoto = studio.isCustomPhoto;
  const unavailable = studio.stylesError || (!studio.isLoadingStyles && !selected);
  const library = <a className="scene-link" href="/library">My creations</a>;
  const [title, lead] = ({
    photo: hasPhoto ? ["Looking good", "Now pick how you’d like to be drawn."] : ["Let’s draw you", "Pick a style, then add your photo."],
    opening: ["Opening your portrait…", ""], sending: [makingTitles[art.slug], ""], waiting: [makingTitles[art.slug], ""],
    result: ["There you are", "A little more you, in a whole new light."],
    failed: ["That one didn’t work out", ""], unknown: ["We lost sight of this one", ""],
    missing: ["We couldn’t find this portrait", "It may have been deleted, or it belongs to another account."],
    signin: ["Sign in to see your portrait", ""], closed: ["We can’t open this portrait right now", "Please try again in a moment."],
  } satisfies Record<View, [string, string]>)[view];
  const over = (event: DragEvent<HTMLElement>) => { if (view === "photo") studio.handleDragOver(event); else event.preventDefault(); };
  const drop = (event: DragEvent<HTMLElement>) => { if (view === "photo") studio.handleDrop(event); else event.preventDefault(); };

  return <main className="portrait-scene" data-view={view} onDragOver={over} onDragLeave={studio.handleDragLeave} onDrop={drop}>
    <StudioHeader label="Portrait progress" steps={steps} current={view === "photo" ? 0 : 1} onStep={view === "result" ? makeAnother : undefined} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={requestSignIn?.(prepareSignIn, "Sign in")} />
    <div className="scene-top">
      {view === "photo" && <a className="scene-back" href={landingHref("portrait")}><ArrowLeft size={17} aria-hidden="true" /> Back</a>}
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <p role="status">{lead}</p>
    </div>
    <div className="scene-stage"><div className="scene-room">
      <EaselPicture view={easelViews[view] ?? "rest"} style={art.slug} photo={hasPhoto && (view === "photo" || (job.drawsPhoto && (making || view === "failed" || view === "unknown"))) ? studio.photoSrc : null} portrait={preview} dragging={studio.isDragging && view === "photo"}
        onAdd={studio.openFilePicker} onRemove={studio.resetPhoto} onRevealed={() => setUncovered(preview)} />
    </div></div>
    <input ref={studio.fileInputRef} type="file" tabIndex={-1} disabled={view !== "photo"} accept="image/png,image/jpeg,image/webp" onChange={studio.handleInputChange} aria-label="Upload reference portrait" className="sr-only" />
    <section className="scene-panel" aria-label="Portrait controls">
      {view === "photo" && <StylePicker value={art.slug} onPick={pick} />}
      {view === "photo" && unavailable && <p className="scene-alert" role="alert">This style is unavailable right now. Please choose another style.</p>}
      {view === "photo" && studio.uploadError && <p className="scene-alert" role="alert">{studio.uploadError}</p>}
      {message && <p className="scene-alert" role={phase === "error" || phase === "unknown" ? "alert" : "status"}>{message}</p>}
      <p className="scene-note" role="status">{view === "sending" ? "Sending your photo. Please keep this page open for a moment."
        : view === "waiting" ? "Good things take a moment. You can leave and come back to this page."
        : view === "unknown" ? <>Please contact support before trying again. You can also look in {library}.</>
        : view === "result" ? <>Saved in {library} until you delete it.</> : null}</p>
      {!making && view !== "opening" && view !== "unknown" && <div className="scene-actions">
        {view === "photo" && !hasPhoto && <button type="button" className="scene-go" onClick={studio.openFilePicker}>Add your photo</button>}
        {view === "photo" && hasPhoto && (isSignedIn || authLoading) && <button type="button" className="scene-go" disabled={!job.canSubmit} onClick={create}>Create my portrait →</button>}
        {view === "photo" && hasPhoto && !isSignedIn && !authLoading && requestSignIn?.(prepareSignIn, "Sign in to create")}
        {view === "photo" && (isSignedIn ? <PortraitCost credits={credits} /> : authLoading ? <p className="scene-cost" role="status">Loading sign-in…</p>
          : <p className="scene-cost">You’ll see the credit cost before we start.</p>)}
        {view === "result" && preview && <a className="scene-go" href={preview} download="unordinary-you-portrait.webp">Download portrait ↓</a>}
        {view === "result" && <button type="button" className="scene-link" onClick={makeAnother}>Make another</button>}
        {view === "failed" && <button type="button" className="scene-go" onClick={makeAnother}>Start a new portrait</button>}
        {view === "signin" && requestSignIn?.(prepareSignIn, "Sign in")}
        {(view === "missing" || view === "closed") && <a className="scene-go" href="/library">Go to My creations</a>}
      </div>}
    </section>
  </main>;
}

function AccountWorkspace() {
  const { userId, getToken, isSignedIn, isLoaded } = useAuth();
  const revision = useAccountRevision(userId, isLoaded);
  return <PortraitWorkspace key={revision} restoreDraft={revision === 0} getToken={getToken} userId={userId ?? null} isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    requestSignIn={(prepare, label) => <PreservedSignIn prepare={prepare} className="scene-go" disabled={!isLoaded}>{label}</PreservedSignIn>} />;
}

export default function PortraitStudio() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <PortraitWorkspace getToken={async () => null}
    requestSignIn={(_prepare, label) => <button type="button" className="scene-go" disabled title={`${label} is unavailable right now`}>{label === "Sign in" ? label : "Sign-in is unavailable"}</button>} />;
  return <ClerkProvider publishableKey={key}><AccountWorkspace /></ClerkProvider>;
}
