import { useEffect, useRef, useState } from "react";
import { storyFormats } from "../../../shared/story";
import { loadArtwork, stepArtwork } from "../../lib/story-artwork";
import { useStoryPages } from "../../lib/useStoryPages";
import type { ResultState, StoryFlow } from "./flow";

/**
 * The flow as its result may be shown. A finished story shows only when it is all here; until then the page stays as it was,
 * making the story or opening it, so nothing half-loaded is ever on the page.
 * `opened` is false while a story opens, and true for what it opened to, which fades in; otherwise it is undefined.
 */
export function useOpening(flow: StoryFlow, stacked: boolean): StoryFlow & { opened?: boolean } {
  const ready = flow.step === 5 && flow.resultState === "ready";
  const film = flow.format === "motionStory";
  const pages = useStoryPages(ready && !film ? flow.result?.id : undefined, flow.getToken);
  const here = film ? Boolean(flow.preview || flow.message) : pages.failed || pages.images.length > 0;
  const before = useRef<ResultState>("loading");
  let resultState = ready && !here ? before.current : flow.resultState;

  // A story opened while it is being made, or after it failed, waits for the pictures around its words too.
  const moods = Object.keys(storyFormats[flow.format].moods);
  const mood = flow.result && moods.includes(flow.result.mood ?? "") ? flow.result.mood! : flow.mood;
  const around = flow.step === 5 && (resultState === "active" || resultState === "failed") ? stepArtwork({ format: flow.format, step: 5, moods, mood, stacked }).join() : "";
  const [drawn, setDrawn] = useState("");
  useEffect(() => {
    if (!around) return;
    let left = false;
    void Promise.resolve(loadArtwork(around.split(","))).then(() => { if (!left) setDrawn(around); });
    return () => { left = true; };
  }, [around]);
  const opening = useRef<ResultState>(undefined);
  if (around && drawn !== around && opening.current === "loading") resultState = "loading";

  if (flow.step !== 5) opening.current = undefined;
  else if (resultState === "loading" || opening.current === "loading") opening.current = resultState;
  before.current = resultState === "active" ? "active" : "loading";
  const opened = flow.step !== 5 ? undefined : resultState === "loading" ? false : opening.current === resultState || undefined;
  return { ...flow, resultState, pages, opened };
}
