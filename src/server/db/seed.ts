import { notInArray, sql } from "drizzle-orm";
import { PUBLIC_STYLE_CATALOG } from "./style-catalog";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

import { portraitStyles } from "./schema";

export const PRESET_PORTRAIT_STYLES = PUBLIC_STYLE_CATALOG;
export const PRESET_STYLE_SLUGS = PRESET_PORTRAIT_STYLES.map(style => style.slug);

/**
 * Idempotently seeds the preset portrait styles into SQLite/D1 and deactivates retired ones.
 * Retired rows stay so earlier generations keep their style reference.
 */
export async function seedPortraitStyles<
  TResultKind extends "sync" | "async",
  TRunResult,
  TFullSchema extends Record<string, unknown>,
>(db: BaseSQLiteDatabase<TResultKind, TRunResult, TFullSchema>): Promise<void> {
  await db
    .insert(portraitStyles)
    .values(PRESET_PORTRAIT_STYLES.map(style => ({ ...style, prompt: "" })))
    .onConflictDoUpdate({
      target: portraitStyles.slug,
      set: {
        name: sql`excluded.name`,
        description: sql`excluded.description`,
        sortOrder: sql`excluded.sort_order`,
        isActive: sql`excluded.is_active`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      },
    });
  await db.update(portraitStyles).set({ isActive: false, updatedAt: sql`CURRENT_TIMESTAMP` }).where(notInArray(portraitStyles.slug, [...PRESET_STYLE_SLUGS]));
}
