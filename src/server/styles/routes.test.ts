import { describe, expect, it } from "bun:test";

import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { seedPortraitStyles } from "../db/seed";
import { app } from "../index";
import { createStylesService, type PublicPortraitStyle } from "./service";

const testDb = useTestDatabase();

const requestStyles = () =>
  app.request("/api/styles", {}, { DB: testDb.database });

describe("GET /api/styles", () => {
  it("returns a service unavailable response when D1 is not configured", async () => {
    const response = await app.request("/api/styles", {}, {});

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Database is not configured",
    });
  });

  it("returns an empty list when no styles exist", async () => {
    const response = await requestStyles();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ items: [] });
  });

  it("returns active styles ordered by sortOrder without prompts", async () => {
    await seedPortraitStyles(getDb(testDb.database));
    await createStylesService(testDb.database).create({
      name: "Inactive Style",
      description: "Should not appear in public catalog.",
      prompt: "Secret inactive prompt.",
      sortOrder: 0,
      isActive: false,
    });

    const response = await requestStyles();
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      items: Array<PublicPortraitStyle & { prompt?: string; examples: { before: string; after: string }[] }>;
    };

    expect(body.items).toHaveLength(9);
    expect(body.items.map((item) => item.slug)).toEqual([
      "paper-identity",
      "motion-poetry",
      "painted-reality",
      "dream-fragment",
      "chromatic-shadow",
      "quiet-light",
      "soft-canvas",
      "still-frame",
      "hidden-light",
    ]);

    for (const item of body.items) {
      expect("prompt" in item).toBe(false);
      expect(item.prompt).toBeUndefined();
      expect(item.examples.length === 0 || item.examples.length === 2).toBe(true);
      expect(item.name).toBeTruthy();
      expect(item.description).toBeTruthy();
    }
  });
});
