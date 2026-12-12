export const storyFormats = {
  comicBook: { label: "Comic book", min: 50, max: 1500, moods: { "newsprint-pop": "Bold & playful", "ligne-claire": "Light & whimsical" } },
  childrensBook: { label: "Children’s book", min: 50, max: 2000, moods: { "garden-watercolor": "Soft & magical", "felt-theatre": "Cozy & tactile" } },
  motionStory: { label: "Motion story", min: 30, max: 800, moods: { "fluid-vector": "Graphic & surreal", "clay-miniatures": "Warm & cinematic" } },
} as const;

export type StoryFormat = keyof typeof storyFormats;
export function storyLength(text: string) {
  let count = 0;
  const trimmed = text.trim();
  for (let index = 0; index < trimmed.length; index++) {
    if (trimmed.codePointAt(index)! > 0xffff) index++;
    count++;
  }
  return count;
}

export const storyThemeLimit = 120;
/** Credits a story costs; reserved at creation, spent when ready, returned if it fails. */
export const storyCreditCost = 2;
export const storyPhotoLimit = 8 * 1024 * 1024;
export const storyPhotoTypes: readonly string[] = ["image/jpeg", "image/png", "image/webp"];
