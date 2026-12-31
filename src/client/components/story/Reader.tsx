import { StoryPages } from "../StoryPages";
import type { StoryFlow } from "./flow";
import { useArriving } from "./opening";
import { Fill } from "./Pictures";

/** The finished story in the viewer, fading in over a drawing on a page of the same size and place. */
export function Reader({ flow: { resultState, pages }, drawing }: { flow: StoryFlow; drawing: string }) {
  const here = resultState === "ready" && Boolean(pages?.manifest && pages.images.length);
  const arriving = useArriving(here);
  return <div className="sw-reader">
    {(arriving || !here) && <div className="story-viewer" aria-hidden="true"><div className="viewer-stage"><div className="viewer-sheet sw-blank"><Fill src={drawing} /></div></div><div className="viewer-controls" /></div>}
    {here && <div data-arriving={arriving || undefined}><StoryPages manifest={pages!.manifest!} images={pages!.images} /></div>}
  </div>;
}
