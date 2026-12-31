import { useEffect, useRef, useState } from "react";
import { useStoryPages } from "../../lib/useStoryPages";
import type { ResultState, StoryFlow } from "./flow";

/**
 * The flow as its result may be shown. A finished story shows only when it is all here; until then the page stays as it was,
 * making the story or opening it, so nothing half-loaded is ever on the page.
 */
export function useOpening(flow: StoryFlow): StoryFlow {
  const ready = flow.step === 5 && flow.resultState === "ready";
  const film = flow.format === "motionStory";
  const pages = useStoryPages(ready && !film ? flow.result?.id : undefined, flow.getToken);
  const here = film ? Boolean(flow.preview || flow.message) : pages.failed || pages.images.length > 0;
  const before = useRef<ResultState>("loading");
  const resultState = ready && !here ? before.current : flow.resultState;
  before.current = resultState === "active" ? "active" : "loading";
  return { ...flow, resultState, pages };
}

/** True while something that has just come fades in over what was there. The styles fade for as long. */
export function useArriving(here: boolean) {
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!here) return;
    const timer = setTimeout(() => setArrived(true), 650);
    return () => clearTimeout(timer);
  }, [here]);
  return !arrived;
}
