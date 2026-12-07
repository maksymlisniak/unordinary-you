export type PublicStyle = {
  id: number;
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  imageUrl?: string;
};

/**
 * Public-only fallback catalog (strictly without prompts) used when the D1
 * database binding is not yet configured in local dev.
 */
export const FALLBACK_PUBLIC_STYLES: ReadonlyArray<PublicStyle> = [
  {
    id: 1,
    slug: "paper-identity",
    name: "Paper Identity",
    description:
      "A portrait crafted from layered newspaper clippings, textured paper, and typography.",
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 2,
    slug: "motion-poetry",
    name: "Motion Poetry",
    description:
      "A sharp face against blurred motion, as if time around the person has accelerated.",
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 3,
    slug: "painted-reality",
    name: "Painted Reality",
    description:
      "A blend of realistic photography and expressive brushstrokes of paint.",
    sortOrder: 3,
    isActive: true,
  },
  {
    id: 4,
    slug: "dream-fragment",
    name: "Dream Fragment",
    description: "A surrealist portrait with fragments of reflections.",
    sortOrder: 4,
    isActive: true,
  },
  {
    id: 5,
    slug: "chromatic-shadow",
    name: "Chromatic Shadow",
    description:
      "A minimalist portrait with multicolored shadows, reminiscent of an experimental album cover.",
    sortOrder: 5,
    isActive: true,
  },
];

export function toPublicStyle(raw: Record<string, unknown>): PublicStyle {
  return {
    id: Number(raw.id),
    slug: String(raw.slug),
    name: String(raw.name),
    description: String(raw.description),
    sortOrder: Number(raw.sortOrder ?? 0),
    isActive: Boolean(raw.isActive ?? true),
    ...(typeof raw.imageUrl === "string" ? { imageUrl: raw.imageUrl } : {}),
  };
}
