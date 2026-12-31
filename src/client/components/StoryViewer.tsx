import { useStoryPages } from "../lib/useStoryPages";
import { StoryPages } from "./StoryPages";

export const pagesFailed = "The pages could not load. Download the PDF to read your story.";

export function StoryViewer({ id, getToken }: { id: string; getToken: () => Promise<string | null> }) {
  const { manifest, images, failed } = useStoryPages(id, getToken);
  if (failed) return <p className="studio-error" role="alert">{pagesFailed}</p>;
  if (!manifest) return <p>Loading pages…</p>;
  return <StoryPages manifest={manifest} images={images} />;
}
