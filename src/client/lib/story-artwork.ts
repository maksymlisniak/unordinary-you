import type { StoryFormat } from "../../shared/story";

export type Artwork = { src: string; width: number; height: number };

/** Suggested themes. Each has a picture per format, `public/images/story/themes/<format>-<id>.webp`. */
export const storyThemes = [
  { id: "friendship", label: "An unlikely friendship" },
  { id: "home", label: "A place that feels like home" },
  { id: "magic", label: "A little magic" },
  { id: "dream", label: "A strange dream" },
] as const;

export const themeArtwork = (format: StoryFormat, theme: (typeof storyThemes)[number]["id"]): Artwork =>
  ({ src: `/images/story/themes/${format}-${theme}.webp`, width: 560, height: 315 });

/** One small adventure, drawn once in every mood, that moves on as the visitor does: a door is found (Mood), opened (Story), a person joins as the main character (Photo), and the journey is under way (waiting). */
const scenes = { door: { width: 1200, height: 800 }, valley: { width: 960, height: 720 }, hero: { width: 880, height: 880 }, voyage: { width: 960, height: 720 } };
export const adventureArtwork = (mood: string, scene: keyof typeof scenes): Artwork =>
  ({ src: `/images/story/adventure/${mood}-${scene}.webp`, ...scenes[scene] });

/** A generated photo of a fictional person, the one drawn in every `hero` picture. */
export const examplePhoto: Artwork = { src: "/images/story/adventure/photo.webp", width: 360, height: 360 };
