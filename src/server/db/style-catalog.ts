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
];

