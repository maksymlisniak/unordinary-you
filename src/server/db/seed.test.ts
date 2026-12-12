import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import * as schema from "./schema";
import { composePortraitPrompt, PRESET_PORTRAIT_STYLES, seedPortraitStyles } from "./seed";

function createMigratedTestDb() {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: resolve(import.meta.dir, "migrations") });
  return { sqlite, db };
}

async function expectMatchesPresetStyles(
  db: ReturnType<typeof drizzle<typeof schema>>,
) {
  const rows = await db
    .select()
    .from(schema.portraitStyles)
    .orderBy(asc(schema.portraitStyles.sortOrder));

  expect(rows).toHaveLength(3);
  expect(
    rows.map(({ slug, name, description, prompt, sortOrder, isActive }) => ({
      slug,
      name,
      description,
      prompt,
      sortOrder,
      isActive,
    })),
  ).toEqual([...PRESET_PORTRAIT_STYLES]);
}

describe("portraitStyles migration and seed", () => {
  test("presets are exactly the three public portrait styles with composed private prompts", () => {
    expect(PRESET_PORTRAIT_STYLES.map(style => style.slug)).toEqual(["doodle-you", "paper-cut-collage", "crayon"]);
    for (const style of PRESET_PORTRAIT_STYLES) expect(style.prompt.length).toBeGreaterThan(100);
    expect(() => composePortraitPrompt({ "portrait.ai": "{{style}}" }, "crayon")).toThrow("Missing prompt for style: crayon");
    expect(composePortraitPrompt({ "portrait.ai": "A {{style}} B", portraitStyles: { crayon: "<wax>" }, "brand.ai": "C" }, "crayon")).toBe("A <wax> B\n\nC");
  });

  test("seeding deactivates retired styles but keeps their rows", async () => {
    const { sqlite, db } = createMigratedTestDb();
    try {
      sqlite.exec("INSERT INTO portrait_styles (slug, name, description, prompt, sort_order, is_active) VALUES ('paper-identity', 'Old', 'Old', 'Old', 1, 1)");
      await seedPortraitStyles(db);
      const retired = sqlite.query("SELECT is_active FROM portrait_styles WHERE slug = 'paper-identity'").get() as { is_active: number };
      expect(retired.is_active).toBe(0);
      sqlite.exec("UPDATE portrait_styles SET is_active = 1 WHERE slug = 'paper-identity'");
      sqlite.exec(readFileSync(resolve(import.meta.dir, "seed.private.sql"), "utf8"));
      expect((sqlite.query("SELECT is_active FROM portrait_styles WHERE slug = 'paper-identity'").get() as { is_active: number }).is_active).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  test("seedPortraitStyles inserts the 3 preset styles idempotently", async () => {
    const { sqlite, db } = createMigratedTestDb();

    try {
      await seedPortraitStyles(db);
      await seedPortraitStyles(db);
      await expectMatchesPresetStyles(db);
    } finally {
      sqlite.close();
    }
  });

  test("private seed SQL matches PRESET_PORTRAIT_STYLES and is idempotent", async () => {
    const { sqlite, db } = createMigratedTestDb();
    const seedSql = readFileSync(resolve(import.meta.dir, "seed.private.sql"), "utf8");

    try {
      sqlite.exec(seedSql);
      sqlite.exec(seedSql);
      await expectMatchesPresetStyles(db);
    } finally {
      sqlite.close();
    }
  });
});
