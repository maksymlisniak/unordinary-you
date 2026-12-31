import { StoryPages } from "../StoryPages";
import type { StoryFlow } from "./flow";
import { Fill } from "./Pictures";

/** The finished story in the viewer. If its pages could not load, a faint drawing on a page of the same size keeps the place. */
export function Reader({ flow: { pages }, drawing }: { flow: StoryFlow; drawing: string }) {
  return <div className="sw-reader">
    {pages?.manifest && pages.images.length > 0 ? <StoryPages manifest={pages.manifest} images={pages.images} />
      : <div className="story-viewer" aria-hidden="true"><div className="viewer-stage"><div className="viewer-sheet sw-blank"><Fill src={drawing} /></div></div></div>}
  </div>;
}
