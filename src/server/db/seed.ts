import Mustache from "mustache";
import REGISTRY from "../story/prompts.private.json";
import { notInArray, sql } from "drizzle-orm";
import { PUBLIC_STYLE_CATALOG } from "./style-catalog";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

import { portraitStyles, type PortraitStyle } from "./schema";

export type PortraitStyleSeed = Pick<
  PortraitStyle,
  "slug" | "name" | "description" | "prompt" | "sortOrder" | "isActive"
>;

/** Composes the stored prompt from the private registry: `portrait.ai` wraps a `portraitStyles` entry, then `brand.ai`. */
export function composePortraitPrompt(registry: Record<string, unknown>, slug: string) {
  const styles = registry.portraitStyles as Record<string, unknown> | undefined;
  const style = styles?.[slug], template = registry["portrait.ai"], brand = registry["brand.ai"];
  if (typeof style !== "string" || typeof template !== "string") throw new Error(`Missing prompt for style: ${slug}`);
  const prompt = Mustache.render(template, { style }, undefined, { escape: value => value });
  return typeof brand === "string" ? `${prompt}\n\n${brand}` : prompt;
}

export const PRESET_PORTRAIT_STYLES: ReadonlyArray<PortraitStyleSeed> =
  PUBLIC_STYLE_CATALOG.map(({ slug, name, description, sortOrder, isActive }) =>
    ({ slug, name, description, sortOrder, isActive, prompt: composePortraitPrompt(REGISTRY, slug) }));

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
  await db.update(portraitStyles).set({ isActive: false, updatedAt: sql`CURRENT_TIMESTAMP` }).where(notInArray(portraitStyles.slug, [...PRESET_STYLE_SLUGS]));
}
