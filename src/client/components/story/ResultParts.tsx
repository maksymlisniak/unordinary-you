import type { ReactNode } from "react";
import { ArrowDownToLine } from "lucide-react";
import { StoryDetails } from "../StoryDetails";
import type { StoryFlow } from "./flow";

/** How far the story is, 0 to 1, by the stages the server reports. Unknown until it has reported any. */
export function storyProgress({ result }: StoryFlow) {
  if (!result?.total) return;
  return Math.min(result.total, result.stage ?? 0) / result.total;
}

const headings = {
  signedOut: "Sign in to see your story", missing: "We couldn’t find this story",
  active: "Your story is taking shape", ready: "Your story is ready", failed: "Your story couldn’t be completed",
};

/** The stages as marks, the current one breathing. Without stages, a line that only says work is going on. */
function Progress({ flow }: { flow: StoryFlow }) {
  const { total = 0, stage = 0 } = flow.result ?? {};
  const label = "Creating your story";
  if (!total) return <div className="sw-progress" role="progressbar" aria-label={label}><i data-unknown /></div>;
  const text = `Stage ${Math.min(total, stage + 1)} of ${total}`;
  return <>
    <div className="sw-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(total, stage)} aria-valuetext={text}>
      {Array.from({ length: total }, (_, index) => <i key={index} data-state={index < stage ? "done" : index === stage ? "current" : undefined} />)}
    </div>
    <p className="sw-made">{text}</p>
  </>;
}

const StartOver = ({ flow }: { flow: StoryFlow }) => <a className="sw-link" href="/" onClick={flow.startOver}>Start over</a>;

/** A story that is being opened, the same for every format. It comes a moment late, so a quick opening shows none of it. */
export const Opening = () => <div className="sw-opening-words" aria-live="polite">
  <h1 tabIndex={-1}>Opening your story…</h1>
  <div className="sw-progress" role="progressbar" aria-label="Loading your story"><i data-unknown /></div>
</div>;

/** The result step's words and actions. `children` is the opened story, or what stands in for it, where the layout has no other place for it. */
export function ResultText({ flow, children }: { flow: StoryFlow; children?: ReactNode }) {
  const { resultState: state, result, preview } = flow;
  if (state === "loading") return null; // Opening stands in for it.
  return <section className="sw-result" data-state={state}>
    <div aria-live="polite"><h1 tabIndex={-1}>{headings[state]}</h1></div>
    {state === "signedOut" && <><p>It’s kept in your account.</p><span className="sw-signin">{flow.signIn("Sign in")}</span></>}
    {state === "ready" && children}
    {state === "missing" && <><p>It may have been deleted, or it belongs to another account.</p><a className="sw-next" href="/library">Go to My creations</a></>}
    {state === "active" && <>
      <Progress flow={flow} />
      <p>You can close this page. We’ll keep your story in <a href="/library">My creations</a>.</p>
      <p className="sw-small">Your credits are only spent when it’s ready. The pictures here are an example, not your story. <a href="/examples">See finished stories</a></p>
    </>}
    {state === "ready" && <>
      {flow.pages?.failed && <p role="alert" className="sw-error">The pages could not load. Download the PDF to read your story.</p>}
      {preview ? <a className="sw-next" href={preview.url} download={preview.video ? "story.mp4" : "story.pdf"}><ArrowDownToLine size={18} aria-hidden="true" /> Download {preview.video ? "MP4" : "PDF"}</a>
        : !flow.message && <span className="sw-next" role="status" data-waiting>Preparing your {flow.format === "motionStory" ? "MP4" : "PDF"}…</span>}
    </>}
    {state === "failed" && <><p>Your reserved credits were returned.</p>
      {result?.status === "failed" && <button type="button" className="sw-next" onClick={() => flow.go(flow.storyValid ? 4 : 3)}>Back to your draft</button>}</>}
    {flow.message && <p role="alert" className="sw-error">{flow.message}</p>}
    {(state === "ready" || state === "failed") && result && <><StoryDetails key={result.id} job={result} />
      <p className="sw-links"><a className="sw-link" href="/library">My creations</a><StartOver flow={flow} /></p></>}
  </section>;
}
