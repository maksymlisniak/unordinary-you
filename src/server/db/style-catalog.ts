export type StyleDefinition = {
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
};

/** Public catalog: never put server-only generation prompts here. */
export const PUBLIC_STYLE_CATALOG: ReadonlyArray<StyleDefinition> = [
  {
    slug: "paper-identity",
    name: "Paper Identity",
    description:
      "A portrait crafted from layered newspaper clippings, textured paper, and typography.",
    sortOrder: 1,
    isActive: true,
  },
  {
    slug: "motion-poetry",
    name: "Motion Poetry",
    description:
      "A sharp face against blurred motion, as if time around the person has accelerated.",
    sortOrder: 2,
    isActive: true,
  },
  {
    slug: "painted-reality",
    name: "Painted Reality",
    description:
      "A blend of realistic photography and expressive brushstrokes of paint.",
    sortOrder: 3,
    isActive: true,
  },
  {
    slug: "dream-fragment",
    name: "Dream Fragment",
    description: "A surrealist portrait with fragments of reflections.",
    sortOrder: 4,
    isActive: true,
  },
  {
    slug: "chromatic-shadow",
    name: "Chromatic Shadow",
    description:
      "A minimalist portrait with multicolored shadows, reminiscent of an experimental album cover.",
    sortOrder: 5,
    isActive: true,
  },
  { slug: "quiet-light", name: "Quiet Light", description: "A natural portrait in soft daylight and gentle tones.", sortOrder: 6, isActive: true },
  { slug: "soft-canvas", name: "Soft Canvas", description: "A delicate portrait with painterly strokes and canvas texture.", sortOrder: 7, isActive: true },
  { slug: "still-frame", name: "Still Frame", description: "A contemplative portrait with the warmth and grain of film.", sortOrder: 8, isActive: true },
  { slug: "hidden-light", name: "Hidden Light", description: "A cinematic portrait shaped by shadow and a narrow beam of light.", sortOrder: 9, isActive: true },
];

