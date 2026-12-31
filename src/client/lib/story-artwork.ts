import type { StoryFormat } from "../../shared/story";

/** Suggested themes. Each has a picture per format, `public/images/story/themes/<format>-<id>.webp` (560 × 315). */
export const storyThemes = [
  { id: "friendship", label: "Unlikely friends" },
  { id: "home", label: "Feels like home" },
  { id: "magic", label: "A little magic" },
  { id: "dream", label: "A strange dream" },
] as const;

export const themeArtwork = (format: StoryFormat, theme: (typeof storyThemes)[number]["id"]) => `/images/story/themes/${format}-${theme}.webp`;

/**
 * One small adventure, drawn once in every mood, that moves on as the visitor does: a door is found, opened, and a journey begins.
 * The book also has it as tall pages, the comic as pencil drawings.
 */
export type Scene = "door" | "valley" | "voyage";
export const scenes: readonly Scene[] = ["door", "valley", "voyage"];
export const sceneArtwork = (mood: string, scene: Scene, cut?: "page" | "pencil") => `/images/story/adventure/${mood}-${scene}${cut ? `-${cut}` : ""}.webp`;

/** Papers, props and rooms the three story studios are made of. */
export const studioArtwork = (name: "book" | "table" | "paper" | "wreath" | "sketch" | "hero-pencil" | "studio" | "wall") => `/images/story/world/${name}.webp`;

/** Every picture a step shows, so it can be ready before the step opens. Steps are numbered as in the flow: 1 theme … 5 result. */
export function stepArtwork({ format, step, moods, mood, stacked }: { format: StoryFormat; step: number; moods: readonly string[]; mood: string; stacked: boolean }): string[] {
  const all = (cut?: "page" | "pencil") => scenes.map(scene => sceneArtwork(mood, scene, cut));
  const themes = storyThemes.map(({ id }) => themeArtwork(format, id));
  if (format === "comicBook") return [[], themes, moods.map(item => sceneArtwork(item, "door")), [...all("pencil"), ...all()],
    [studioArtwork("hero-pencil"), sceneArtwork(mood, "voyage")], [...all("pencil"), ...all()]][step] ?? [];
  if (format === "motionStory") return [studioArtwork(stacked ? "wall" : "studio"), ...stacked ? [studioArtwork("paper")] : [],
    ...[[], themes, moods.map(item => sceneArtwork(item, "door")), all(), [], all()][step] ?? []];
  const page = (scene: Scene) => sceneArtwork(mood, scene, stacked ? undefined : "page");
  return [studioArtwork(stacked ? "paper" : "book"), ...[[], themes,
    [...moods.map(item => sceneArtwork(item, "door")), ...stacked ? [] : moods.map(item => sceneArtwork(item, "door", "page"))],
    [page("valley")], [studioArtwork("wreath"), studioArtwork("sketch"), ...stacked ? [] : [page("voyage")]], [page("voyage"), ...stacked ? [] : [studioArtwork("table")]]][step] ?? []];
}

const ready = new Set<string>();
const loading = new Map<string, Promise<void>>();
function load(src: string) {
  let promise = loading.get(src);
  if (!promise) {
    const image = new Image();
    image.src = src;
    // A picture that fails to load must not hold the visitor back; a later step tries it again.
    promise = image.decode().then(() => { ready.add(src); }, () => { loading.delete(src); });
    loading.set(src, promise);
  }
  return promise;
}

/** Loads and decodes pictures. Answers `undefined` when all of them can be painted at once, or a promise that settles when they can, or after `limit` ms. */
export function loadArtwork(sources: string[], limit = 2500): Promise<void> | undefined {
  if (typeof Image === "undefined" || sources.every(src => ready.has(src))) return;
  return Promise.race([Promise.all(sources.map(load)).then(() => undefined), new Promise<void>(resolve => setTimeout(resolve, limit))]);
}
