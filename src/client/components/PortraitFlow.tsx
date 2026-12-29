import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { portraitStyleBySlug } from "../../shared/portrait";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import type { PublicStyle } from "../lib/styles";
import { clearFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { landingHref, readFlowLocation, useAccountRevision, useFlowUrl, useSignInDraft, type FlowLocation } from "../lib/flowState";
import { useCredits } from "../lib/useCredits";
import { GenerationExperience, ReferenceIntro, type GenerationStage } from "./GenerationPanel";
import { PortraitEasel } from "./PortraitEasel";
import { PreservedSignIn } from "./PreservedSignIn";
import { SiteHeader } from "./SiteHeader";
import { FlowProgress } from "./FlowProgress";

const steps = ["Photo", "Result"] as const;
const stepIds = ["photo", "result"] as const;
type SignIn = (prepare: () => Promise<void>, label: "Sign in" | "Sign in to create") => ReactNode;
type PortraitValues = { style: string };

/** Where a URL puts the flow. Styles are chosen on the landing page; without a catalogue style there is nothing to show. */
function portraitPosition(location: FlowLocation) {
  const style = portraitStyleBySlug(location.selection)?.slug;
  const result = style && location.step === "result" ? location.result : undefined;
  return { style, result };
}

/** Photo → Result for a style chosen on the landing page. Only catalogue styles are offered; the server validates the style id. */
export function PortraitWorkspace({ getToken, userId = null, isSignedIn, authLoading = false, account, requestSignIn, initialStyles, restoreDraft = true }: {
  getToken: () => Promise<string | null>; userId?: string | null; isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode;
  requestSignIn?: SignIn; initialStyles?: ReadonlyArray<PublicStyle>; restoreDraft?: boolean;
}) {
  const studio = usePortraitStudio(initialStyles, { syncUrl: false });
  const [position, setPosition] = useState(() => portraitPosition(readFlowLocation("portrait")));
  // A result link is the Result step from the first render, while sign-in and the job load.
  const [stage, setStage] = useState<GenerationStage>(() => position.result ? "result" : "photo");
  const [jobId, setJobId] = useState<string | null>(() => position.result ?? null);
  const navigation = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const balance = useCredits(getToken, isSignedIn, stage);
  const art = portraitStyleBySlug(position.style);
  const selected = art && studio.styles.find(style => style.slug === art.slug);
  const showsResult = stage === "result" && Boolean(jobId);
  // The URL needs a job to address; the progress list follows the stage, so it says Result while the photo is being sent.
  const current = showsResult ? 1 : 0;
  const replaceUrl = useFlowUrl("portrait", { selection: position.style, step: stepIds[current], result: showsResult ? jobId! : undefined }, location => {
    const next = portraitPosition(location);
    if (next.style !== position.style || next.result !== (showsResult ? jobId : undefined)) { setStage(next.result ? "result" : "photo"); setJobId(next.result ?? null); }
    setPosition(next);
  });
  const onStageChange = useCallback((next: GenerationStage) => { replaceUrl(); setStage(next); }, [replaceUrl]);
  const onJobChange = useCallback((next: string | null) => { replaceUrl(); setJobId(next); }, [replaceUrl]);

  useEffect(() => { if (!position.style) window.location.replace(landingHref("portrait")); }, [position.style]);
  useEffect(() => { if (art) studio.selectStyle(art.slug); }, [art?.slug]); // The hook keeps the photo; the URL owns the style.

  useSignInDraft<PortraitValues>("portrait", { restore: restoreDraft, isSignedIn, apply: ({ values, photo }) => {
    const style = portraitStyleBySlug(values.style)?.slug;
    if (navigation.current || !style) return;
    replaceUrl();
    setPosition(previous => previous.style === style ? previous : { style, result: undefined });
    if (photo) studio.handleFileChange(photo);
  } });

  useEffect(() => {
    if (!navigation.current) return;
    heading.current?.focus({ preventScroll: true });
  }, [current]);

  async function prepareSignIn() {
    // Same rule in every flow: save the choices of an input step; a result URL needs no draft.
    if (position.style && !showsResult) await saveFlowDraft<PortraitValues>("portrait", { step: "photo", values: { style: position.style }, photo: studio.photoFile });
    else await clearFlowDraft("portrait");
  }

  if (!position.style || !art) return null;
  return <>
    <SiteHeader balance={balance} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={requestSignIn?.(prepareSignIn, "Sign in")} />
    <main>
      <section className="story-studio">
        <FlowProgress label="Portrait progress" choice={art.name} changeHref={landingHref("portrait")} changeLabel="Change style" steps={steps} current={stage === "result" ? 1 : 0} />

        <section className="studio-narrow studio-enter">
          <h1 className="sr-only">Portrait from your photo</h1>
          <h2 tabIndex={-1} ref={heading}>{art.name}</h2>
          {studio.isLoadingStyles ? <p role="status">Loading styles…</p>
            : studio.stylesError || !selected ? <p className="studio-error" role="alert">This style is unavailable right now. Please choose another style.</p>
            : position.result && !isSignedIn ? <><h3 className="font-display-zine text-xl font-bold">{authLoading ? "Opening your portrait…" : "Sign in to see your portrait"}</h3>
              {authLoading && <PortraitEasel studio={studio} phase="loading" />}
              <div className="studio-actions">{authLoading ? <span role="status">Loading sign-in…</span> : requestSignIn?.(prepareSignIn, "Sign in")}</div></>
            : isSignedIn ? <GenerationExperience key={`${selected.id}:${position.result ?? ""}`} styleId={selected.id} styleName={selected.name} studio={studio} getToken={getToken} userId={userId}
              initialJobId={position.result} onStageChange={onStageChange} onJobChange={onJobChange} />
            : <><ReferenceIntro /><PortraitEasel studio={studio} phase="reference" />
              <p className="studio-credits">Sign in to create your portrait. The portrait credit cost is shown before generation and is returned if it can’t be completed.</p>
              <div className="studio-actions">{authLoading ? <span role="status">Loading sign-in…</span> : requestSignIn?.(prepareSignIn, "Sign in to create")}</div></>}
        </section>
      </section>
    </main>
  </>;
}

function AccountWorkspace() {
  const { userId, getToken, isSignedIn, isLoaded } = useAuth();
  const revision = useAccountRevision(userId, isLoaded);
  return <PortraitWorkspace key={revision} restoreDraft={revision === 0} getToken={getToken} userId={userId ?? null} isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    requestSignIn={(prepare, label) => <PreservedSignIn prepare={prepare} className={label === "Sign in" ? "studio-link" : "studio-primary"} disabled={!isLoaded}>{label}</PreservedSignIn>} />;
}

export default function PortraitFlow() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <PortraitWorkspace getToken={async () => null}
    requestSignIn={(_prepare, label) => <button type="button" className="studio-link" disabled title="Sign-in is currently unavailable">{label}</button>} />;
  return <ClerkProvider publishableKey={key}><AccountWorkspace /></ClerkProvider>;
}
