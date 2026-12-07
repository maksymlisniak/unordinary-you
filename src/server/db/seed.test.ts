import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import * as schema from "./schema";
import { PRESET_PORTRAIT_STYLES, seedPortraitStyles } from "./seed";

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

  expect(rows).toHaveLength(9);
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
  test("seedPortraitStyles inserts all 9 preset styles idempotently", async () => {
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
