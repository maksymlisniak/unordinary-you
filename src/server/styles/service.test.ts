import { describe, expect, it } from "bun:test";

import { useTestDatabase } from "../../../test/database";
import { getDb } from "../db/db";
import { seedPortraitStyles } from "../db/seed";
import {
  createStylesService,
  StyleConflictError,
  StyleValidationError,
} from "./service";

const testDb = useTestDatabase();

const sampleInput = {
  name: "Neon Noir",
  description: "Moody cinematic portrait illuminated by rain-soaked neon.",
  prompt: "Create a dramatic neon noir portrait preserving facial identity.",
  sortOrder: 10,
};

describe("styles service", () => {
  it("creates, reads, updates, and deletes a style", async () => {
    const service = createStylesService(testDb.database);

    const created = await service.create({
      ...sampleInput,
      name: "  Neon Noir  ",
      description: "  Moody cinematic portrait.  ",
      prompt: "  Create a neon noir portrait.  ",
    });

    expect(created.id).toBeGreaterThan(0);
    expect(created.slug).toBe("neon-noir");
    expect(created.name).toBe("Neon Noir");
    expect(created.description).toBe("Moody cinematic portrait.");
    expect(created.prompt).toBe("Create a neon noir portrait.");
    expect(created.sortOrder).toBe(10);
    expect(created.isActive).toBe(true);

    expect(await service.getById(created.id)).toEqual(created);
    expect(await service.getBySlug("NEON-NOIR")).toEqual(created);

    const updated = await service.update(created.id, {
      name: "Midnight Neon",
      slug: "midnight-neon",
      isActive: false,
      sortOrder: 2,
    });
    expect(updated).toMatchObject({
      id: created.id,
      slug: "midnight-neon",
      name: "Midnight Neon",
      isActive: false,
      sortOrder: 2,
      prompt: "Create a neon noir portrait.",
    });

    expect(await service.getBySlug("neon-noir")).toBeNull();
    expect(await service.getBySlug("midnight-neon")).toEqual(updated);

    expect(await service.delete(created.id)).toBe(true);
    expect(await service.delete(created.id)).toBe(false);
    expect(await service.getById(created.id)).toBeNull();
  });

  it("lists styles ordered by sortOrder and excludes inactive or prompt in listPublic", async () => {
    const service = createStylesService(testDb.database);
    await seedPortraitStyles(getDb(testDb.database));

    const inactive = await service.create({
      name: "Hidden Draft",
      description: "Internal draft style.",
      prompt: "Secret draft prompt.",
      sortOrder: 0,
      isActive: false,
    });

    const allStyles = await service.list();
    expect(allStyles).toHaveLength(10);
    expect(allStyles[0].slug).toBe(inactive.slug);

    const activeStyles = await service.list({ activeOnly: true });
    expect(activeStyles).toHaveLength(9);
    expect(activeStyles.every((style) => style.isActive)).toBe(true);

    const publicStyles = await service.listPublic();
    expect(publicStyles).toHaveLength(9);
    expect(publicStyles.map((style) => style.slug)).toEqual([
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
    for (const style of publicStyles) {
      expect("prompt" in style).toBe(false);
    }
  });

  it("returns null when updating a missing style", async () => {
    const service = createStylesService(testDb.database);
    expect(await service.update(999, { name: "Updated" })).toBeNull();
  });

  it("rejects duplicate slugs with StyleConflictError", async () => {
    const service = createStylesService(testDb.database);
    const first = await service.create(sampleInput);
    const second = await service.create({
      ...sampleInput,
      name: "Another Style",
      slug: "another-style",
    });

    await expect(
      service.create({
        ...sampleInput,
        name: "Duplicate",
        slug: first.slug,
      }),
    ).rejects.toBeInstanceOf(StyleConflictError);

    await expect(
      service.update(second.id, { slug: first.slug }),
    ).rejects.toBeInstanceOf(StyleConflictError);
  });

  it("validates inputs and IDs with StyleValidationError", async () => {
    const service = createStylesService(testDb.database);
    const created = await service.create(sampleInput);

    for (const badInput of [
      { ...sampleInput, name: "   " },
      { ...sampleInput, description: "" },
      { ...sampleInput, prompt: "  " },
      { ...sampleInput, slug: "Bad Slug!" },
      { ...sampleInput, slug: "bad--slug" },
      { ...sampleInput, sortOrder: -1 },
      { ...sampleInput, sortOrder: 1.5 },
      { name: "!!!", description: "desc", prompt: "prompt" },
    ]) {
      await expect(service.create(badInput)).rejects.toBeInstanceOf(
        StyleValidationError,
      );
    }

    await expect(service.getById(0)).rejects.toBeInstanceOf(
      StyleValidationError,
    );
    await expect(service.getById(-3)).rejects.toBeInstanceOf(
      StyleValidationError,
    );
    await expect(service.getBySlug("invalid slug")).rejects.toBeInstanceOf(
      StyleValidationError,
    );
    await expect(service.update(created.id, {})).rejects.toBeInstanceOf(
      StyleValidationError,
    );
    await expect(service.delete(0)).rejects.toBeInstanceOf(
      StyleValidationError,
    );
  });
});
