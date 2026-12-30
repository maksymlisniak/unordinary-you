import { storyFormats, type StoryFormat } from "../../shared/story";
import { adventureArtwork, examplePhoto, type Artwork } from "../lib/story-artwork";

const Picture = ({ art }: { art: Artwork }) => <img src={art.src} width={art.width} height={art.height} alt="" loading="lazy" decoding="async" />;

/** Beside the story text: the door from the mood step, now open, in the chosen mood. */
export function OpenDoor({ format, mood }: { format: StoryFormat; mood: string }) {
  return <figure className="studio-art">
    <Picture art={adventureArtwork(mood, "valley")} />
    <figcaption>Example: {(storyFormats[format].moods as Record<string, string>)[mood]}</figcaption>
  </figure>;
}

/** Beside the photo upload: a photo of a fictional person, and the same person as the main character in the chosen mood. */
export function PhotoToHero({ mood }: { mood: string }) {
  return <figure className="studio-art studio-art-hero">
    <div><Picture art={adventureArtwork(mood, "hero")} /><Picture art={examplePhoto} /></div>
    <figcaption>Example: a photo becomes the main character. Likeness varies.</figcaption>
  </figure>;
}

/** Under a story that is not here yet: the adventure sails on, with finished stories to look at meanwhile. */
export function Voyage({ format, mood }: { format: StoryFormat; mood?: string }) {
  const moods = Object.keys(storyFormats[format].moods);
  return <figure className="studio-art studio-art-voyage">
    <div><Picture art={adventureArtwork(mood && moods.includes(mood) ? mood : moods[0], "voyage")} /></div>
    <figcaption>An example, not your story. <a href="/examples">See finished stories</a></figcaption>
  </figure>;
}
