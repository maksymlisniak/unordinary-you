import { useAuth } from "@clerk/react";
import { PreservedSignIn } from "./PreservedSignIn";
import type { MouseEvent } from "react";
import type { usePortraitStudio } from "../lib/usePortraitStudio";
import { PortraitEasel } from "./PortraitEasel";
import { useCreditBalance, usePortraitGeneration } from "../lib/usePortraitGeneration";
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

/** The compact panel of the quiz experiment. The portrait page has its own scene (PortraitStudio) over the same `usePortraitGeneration`. */
export function GenerationExperience({ styleId, studio, getToken, userId }: Omit<Props, "authConfigured"> & { getToken: () => Promise<string | null>; userId: string | null }) {
  const photo = studio.photoFile;
  const credits = useCreditBalance(getToken);
  const { balance, failed: balanceError, refresh: refreshBalance } = credits;
  const { jobId, phase, message, preview, canSubmit, submit, startAgain } = usePortraitGeneration({ styleId, photo, getToken, userId, credits });
  /** Leaves the result for the landing page, forgetting this flow's remembered job and sign-in draft first. */
  function startOver(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    startAgain();
    void clearFlowDraft("portrait").catch(() => {}).finally(() => window.location.assign("/"));
  }
  const opening = phase === "opening";
  const developing = phase === "sending" || phase === "waiting";
  const ready = phase === "ready" && Boolean(preview);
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
    {(phase === "idle" || (phase === "error" && !jobId)) && <><p className="mt-2 text-xs text-[#62564d]">{balance ? `${balance.costs.portrait} credit${balance.costs.portrait === 1 ? "" : "s"} per completed portrait.` : "Loading portrait cost…"}</p><button type="button" className={buttonClass} disabled={!canSubmit} onClick={submit}>Create my portrait →</button></>}
    {ready && preview && <><p className="mt-5 text-sm leading-relaxed text-[#62564d]">Your watermarked portrait is saved in My creations until you delete it.</p><a href={preview} download="unordinary-you-portrait.webp" className={`${buttonClass} block`}>Download portrait ↓</a><a href="/" onClick={startOver} className="mt-4 inline-block text-sm font-semibold underline underline-offset-4">Start over</a></>}
    {message && <p role={phase === "error" || phase === "unknown" ? "alert" : "status"} className="mt-3 text-sm text-[#7a1c24]">{message}</p>}
    {(phase === "error" && jobId) && <button type="button" onClick={startAgain} className="mt-3 text-sm font-semibold underline">Start a new portrait</button>}
    {phase === "unknown" && <p className="mt-2 text-sm text-[#62564d]">Please contact support before trying again.</p>}
  </div>;
}
