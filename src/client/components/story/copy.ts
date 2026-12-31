import type { StoryFormat } from "../../../shared/story";

type Copy = {
  mood: string;
  story: string;
  placeholder: string;
  /** Beginnings of a line, for when the page stays empty. */
  starters: readonly (readonly [label: string, text: string])[];
  photo: readonly [title: string, lead: string];
  /** Story lengths at which the next picture comes alive. */
  marks: readonly [number, number, number];
};

export const copy: Record<StoryFormat, Copy> = {
  childrensBook: {
    mood: "One story, two worlds. Pick yours.",
    story: "Who’s there, what happens, and what should we remember?",
    placeholder: "It began when…",
    starters: [["Who’s there?", "There was once "], ["What happens?", "One evening, "], ["What to remember?", "I never forgot "]],
    photo: ["Who’s our hero?", "Add a photo to give the main character a face."],
    marks: [60, 150, 240],
  },
  comicBook: {
    mood: "Pick the panel your comic grows from.",
    story: "Say it out loud. Your panels fill with colour as you write.",
    placeholder: "It began when…",
    starters: [["Who’s there?", "There was once "], ["What happens?", "Suddenly, "], ["The ending", "And in the end, "]],
    photo: ["Who’s our hero?", "This panel is waiting for a face."],
    marks: [60, 130, 240],
  },
  motionStory: {
    mood: "Pick the look of your film.",
    story: "Twelve seconds. What do we see?",
    placeholder: "We open on…",
    starters: [["First shot", "We open on "], ["What happens?", "Then "], ["Last shot", "The last thing we see is "]],
    photo: ["Who’s the star?", "Add a photo for the screen test."],
    marks: [0, 90, 180],
  },
};

/** Adds the beginning of a line on a new line. A beginning that was added but not used is replaced; the visitor's words never are. */
export function startLine(story: string, starters: Copy["starters"], text: string) {
  let base = story.trimEnd();
  for (const [, starter] of starters) {
    const unused = starter.trim();
    if (base === unused || base.endsWith(`\n${unused}`)) { base = base.slice(0, -unused.length).trimEnd(); break; }
  }
  return `${base ? `${base}\n` : ""}${text}`;
}
