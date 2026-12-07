import STYLE_PROMPTS from "./style-prompts.private.json";
import { sql } from "drizzle-orm";
import { PUBLIC_STYLE_CATALOG } from "./style-catalog";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

import { portraitStyles, type PortraitStyle } from "./schema";

export type PortraitStyleSeed = Pick<
  PortraitStyle,
  "slug" | "name" | "description" | "prompt" | "sortOrder" | "isActive"
>;

export const PRESET_PORTRAIT_STYLES: ReadonlyArray<PortraitStyleSeed> =
  PUBLIC_STYLE_CATALOG.map(({ slug, name, description, sortOrder, isActive }) => {
    const prompt = (STYLE_PROMPTS as Record<string, string>)[slug];
    if (!prompt) throw new Error(`Missing prompt for style: ${slug}`);
    return { slug, name, description, sortOrder, isActive, prompt };
  });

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
