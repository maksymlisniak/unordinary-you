import { sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

import { portraitStyles, type PortraitStyle } from "./schema";

export type PortraitStyleSeed = Pick<
  PortraitStyle,
  "slug" | "name" | "description" | "prompt" | "sortOrder" | "isActive"
>;

export const PRESET_PORTRAIT_STYLES: ReadonlyArray<PortraitStyleSeed> = [
  {
    slug: "paper-identity",
    name: "Paper Identity",
    description:
      "A portrait crafted from layered newspaper clippings, textured paper, and typography.",
    prompt:
      "Transform the person in the reference image into a contemporary mixed-media collage portrait. Preserve their recognizable facial identity and distinctive features. Combine realistic facial details with torn paper layers, abstract editorial typography fragments, textured paper, subtle ink marks and asymmetrical composition. Use muted cream, charcoal and deep burgundy accents. Create a sophisticated independent art magazine aesthetic. Square composition, tactile textures, no readable text, no watermark.",
    sortOrder: 1,
    isActive: true,
  },
  {
    slug: "motion-poetry",
    name: "Motion Poetry",
    description:
      "A sharp face against blurred motion, as if time around the person has accelerated.",
    prompt:
      "Create an experimental editorial portrait of the person in the reference image, preserving their facial identity. Keep the central face sharply focused while introducing expressive long-exposure motion trails around the silhouette and background. Use subtle film grain, directional lighting, muted blue tones and warm amber highlights. Convey a sense of movement, introspection and urban energy. Contemporary analog photography aesthetic, square composition, no text or watermark.",
    sortOrder: 2,
    isActive: true,
  },
  {
    slug: "painted-reality",
    name: "Painted Reality",
    description:
      "A blend of realistic photography and expressive brushstrokes of paint.",
    prompt:
      "Create a contemporary fine-art portrait based on the reference person. Preserve their facial identity while blending realistic photographic details with expressive hand-painted brushstrokes. Introduce abstract cobalt blue, ivory and vermilion paint across the background and outer silhouette, keeping the eyes and central facial features clearly visible. Use authentic canvas textures and sophisticated editorial composition. Bold but refined, square format, no text or watermark.",
    sortOrder: 3,
    isActive: true,
  },
  {
    slug: "dream-fragment",
    name: "Dream Fragment",
    description: "A surrealist portrait with fragments of reflections.",
    prompt:
      "Reimagine the reference person in a surreal editorial portrait surrounded by floating fragments of reflective glass. Preserve their recognizable facial identity and natural proportions. Each reflective fragment reveals a slightly different angle, expression or atmospheric color. Use soft lavender shadows, silver reflections and pale daylight against a minimalist background. Create a dreamlike, visually striking yet elegant composition. Square format, realistic facial details, no text or watermark.",
    sortOrder: 4,
    isActive: true,
  },
  {
    slug: "chromatic-shadow",
    name: "Chromatic Shadow",
    description:
      "A minimalist portrait with multicolored shadows, reminiscent of an experimental album cover.",
    prompt:
      "Create a bold minimalist studio portrait of the reference person, preserving their facial identity. Illuminate the subject with overlapping colored lights that produce distinct cyan, coral and violet shadows. Use a clean monochromatic background, strong graphic composition, natural skin texture and contemporary fashion photography styling. The portrait should feel like an experimental indie album cover rather than a conventional studio headshot. Square composition, no typography, logos or watermark.",
    sortOrder: 5,
    isActive: true,
  },
];

/**
 * Idempotently seeds the preset portrait styles into SQLite/D1.
 */
export async function seedPortraitStyles<
  TResultKind extends "sync" | "async",
  TRunResult,
  TFullSchema extends Record<string, unknown>,
>(db: BaseSQLiteDatabase<TResultKind, TRunResult, TFullSchema>): Promise<void> {
  await db
    .insert(portraitStyles)
    .values([...PRESET_PORTRAIT_STYLES])
    .onConflictDoUpdate({
      target: portraitStyles.slug,
      set: {
        name: sql`excluded.name`,
        description: sql`excluded.description`,
        prompt: sql`excluded.prompt`,
        sortOrder: sql`excluded.sort_order`,
        isActive: sql`excluded.is_active`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      },
    });
}
