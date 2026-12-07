import type { D1Database } from "@cloudflare/workers-types";
import { asc, eq, sql } from "drizzle-orm";

import { getDb } from "../db/db";
import { portraitStyles, type PortraitStyle } from "../db/schema";

const MAX_NAME_LENGTH = 120;
const MAX_SLUG_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_PROMPT_LENGTH = 4000;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type PublicPortraitStyle = Omit<PortraitStyle, "prompt">;

export type CreateStyleInput = {
  name: string;
  description: string;
  prompt: string;
  slug?: string;
  sortOrder?: number;
  isActive?: boolean;
};

export type UpdateStyleInput = Partial<CreateStyleInput>;

export type ListStylesOptions = {
  activeOnly?: boolean;
};

export class StyleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StyleValidationError";
  }
}

export class StyleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StyleConflictError";
  }
}

const publicStyleColumns = {
  id: portraitStyles.id,
  slug: portraitStyles.slug,
  name: portraitStyles.name,
  description: portraitStyles.description,
  sortOrder: portraitStyles.sortOrder,
  isActive: portraitStyles.isActive,
  createdAt: portraitStyles.createdAt,
  updatedAt: portraitStyles.updatedAt,
};

function requireNonEmptyText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string")
    throw new StyleValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new StyleValidationError(`${field} must not be empty`);
  if (trimmed.length > maxLength)
    throw new StyleValidationError(
      `${field} must not exceed ${maxLength} characters`,
    );
  return trimmed;
}

function validateSlug(value: unknown): string {
  if (typeof value !== "string")
    throw new StyleValidationError("slug must be a string");
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > MAX_SLUG_LENGTH)
    throw new StyleValidationError(
      `slug must be between 1 and ${MAX_SLUG_LENGTH} characters`,
    );
  if (!SLUG_PATTERN.test(normalized))
    throw new StyleValidationError(
      "slug may only contain lowercase letters, numbers, and single hyphens",
    );
  return normalized;
}

function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
  if (!slug)
    throw new StyleValidationError(
      "Could not derive a valid slug from name; please provide slug explicitly",
    );
  return slug;
}

function validateId(id: number): number {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new StyleValidationError("Invalid style ID");
  return id;
}

function validateSortOrder(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new StyleValidationError("sortOrder must be a non-negative integer");
  return value;
}

function validateBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean")
    throw new StyleValidationError(`${field} must be a boolean`);
  return value;
}

function isUniqueConstraintError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (
      current.message.includes("UNIQUE constraint failed") ||
      current.message.includes("SQLITE_CONSTRAINT_UNIQUE")
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

function buildUpdatePayload(input: UpdateStyleInput) {
  const updates: {
    slug?: string;
    name?: string;
    description?: string;
    prompt?: string;
    sortOrder?: number;
    isActive?: boolean;
  } = {};

  if (input.name !== undefined)
    updates.name = requireNonEmptyText(input.name, "name", MAX_NAME_LENGTH);
  if (input.slug !== undefined) updates.slug = validateSlug(input.slug);
  if (input.description !== undefined)
    updates.description = requireNonEmptyText(
      input.description,
      "description",
      MAX_DESCRIPTION_LENGTH,
    );
  if (input.prompt !== undefined)
    updates.prompt = requireNonEmptyText(
      input.prompt,
      "prompt",
      MAX_PROMPT_LENGTH,
    );
  if (input.sortOrder !== undefined)
    updates.sortOrder = validateSortOrder(input.sortOrder);
  if (input.isActive !== undefined)
    updates.isActive = validateBoolean(input.isActive, "isActive");

  if (Object.keys(updates).length === 0)
    throw new StyleValidationError("At least one field must be provided");

  return updates;
}

export function createStylesService(database: D1Database) {
  const db = getDb(database);

  return {
    async list(options: ListStylesOptions = {}): Promise<PortraitStyle[]> {
      const query = db.select().from(portraitStyles);
      const filtered = options.activeOnly
        ? query.where(eq(portraitStyles.isActive, true))
        : query;
      return filtered.orderBy(
        asc(portraitStyles.sortOrder),
        asc(portraitStyles.id),
      );
    },

    async listPublic(): Promise<PublicPortraitStyle[]> {
      return db
        .select(publicStyleColumns)
        .from(portraitStyles)
        .where(eq(portraitStyles.isActive, true))
        .orderBy(asc(portraitStyles.sortOrder), asc(portraitStyles.id));
    },

    async getById(id: number): Promise<PortraitStyle | null> {
      const validId = validateId(id);
      const [style] = await db
        .select()
        .from(portraitStyles)
        .where(eq(portraitStyles.id, validId))
        .limit(1);
      return style ?? null;
    },

    async getBySlug(slug: string): Promise<PortraitStyle | null> {
      const validSlug = validateSlug(slug);
      const [style] = await db
        .select()
        .from(portraitStyles)
        .where(eq(portraitStyles.slug, validSlug))
        .limit(1);
      return style ?? null;
    },

    async create(input: CreateStyleInput): Promise<PortraitStyle> {
      const name = requireNonEmptyText(input.name, "name", MAX_NAME_LENGTH);
      const slug =
        input.slug !== undefined ? validateSlug(input.slug) : slugifyName(name);
      const description = requireNonEmptyText(
        input.description,
        "description",
        MAX_DESCRIPTION_LENGTH,
      );
      const prompt = requireNonEmptyText(
        input.prompt,
        "prompt",
        MAX_PROMPT_LENGTH,
      );
      const sortOrder =
        input.sortOrder !== undefined ? validateSortOrder(input.sortOrder) : 0;
      const isActive =
        input.isActive !== undefined
          ? validateBoolean(input.isActive, "isActive")
          : true;

      try {
        const [created] = await db
          .insert(portraitStyles)
          .values({
            slug,
            name,
            description,
            prompt,
            sortOrder,
            isActive,
          })
          .returning();
        return created;
      } catch (error) {
        if (isUniqueConstraintError(error))
          throw new StyleConflictError(
            `A style with slug "${slug}" already exists`,
          );
        throw error;
      }
    },

    async update(
      id: number,
      input: UpdateStyleInput,
    ): Promise<PortraitStyle | null> {
      const validId = validateId(id);
      const updates = buildUpdatePayload(input);

      try {
        const [updated] = await db
          .update(portraitStyles)
          .set({
            ...updates,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(eq(portraitStyles.id, validId))
          .returning();
        return updated ?? null;
      } catch (error) {
        if (isUniqueConstraintError(error))
          throw new StyleConflictError(
            `A style with slug "${updates.slug}" already exists`,
          );
        throw error;
      }
    },

    async delete(id: number): Promise<boolean> {
      const validId = validateId(id);
      const deleted = await db
        .delete(portraitStyles)
        .where(eq(portraitStyles.id, validId))
        .returning({ id: portraitStyles.id });
      return deleted.length > 0;
    },
  };
}
