import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const portraitStyles = sqliteTable("portrait_styles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  prompt: text("prompt").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at")
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`),
});

export type PortraitStyle = typeof portraitStyles.$inferSelect;
export type NewPortraitStyle = typeof portraitStyles.$inferInsert;

export const portraitGenerations = sqliteTable("portrait_generations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  styleId: integer("style_id").notNull().references(() => portraitStyles.id),
  modelId: text("model_id").notNull(),
  status: text("status").notNull(),
  inputKey: text("input_key").notNull(),
  inputType: text("input_type").notNull(),
  outputKey: text("output_key"),
  watermarkedKey: text("watermarked_key"),
  providerRequestId: text("provider_request_id"),
  leaseUntil: integer("lease_until"),
  leaseToken: text("lease_token"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  expiresAt: integer("expires_at"),
  errorCode: text("error_code"),
}, (table) => [index("portrait_generations_owner_created_idx").on(table.userId, table.createdAt, table.id)]);

/** Counts reserved fal submissions per UTC day across all users sharing this database. */
export const falDailyUsage = sqliteTable("fal_daily_usage", {
  day: text("day").primaryKey(),
  submissions: integer("submissions").notNull(),
});


/** Each authenticated user receives one allowance for each UTC calendar month. */
export const creditPeriods = sqliteTable("credit_periods", {
  userId: text("user_id").notNull(),
  month: text("month").notNull(),
  allowance: integer("allowance").notNull(),
  createdAt: integer("created_at").notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.month] })]);

/** A reservation records its original cost, including after settlement. */
export const creditReservations = sqliteTable("credit_reservations", {
  generationId: text("generation_id").primaryKey(),
  amount: integer("amount").notNull().default(1),
  userId: text("user_id").notNull(),
  month: text("month").notNull(),
  status: text("status", { enum: ["reserved", "committed", "released"] }).notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (table) => [index("credit_reservations_period_idx").on(table.userId, table.month, table.status)]);

export const storyJobs = sqliteTable("story_jobs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  format: text("format").notNull(),
  mood: text("mood").notNull(),
  status: text("status").notNull(),
  stage: integer("stage").notNull(),
  attempts: integer("attempts").notNull(),
  providerId: text("provider_id"),
  leaseId: text("lease_id"),
  dueAt: integer("due_at").notNull(),
  createdAt: integer("created_at").notNull(),
  // Public summary for the owner's list; older rows have none. The full story and photo stay in private R2.
  theme: text("theme"),
  storyPreview: text("story_preview"),
  hasPhoto: integer("has_photo", { mode: "boolean" }),
}, table => [
  index("story_jobs_due_idx").on(table.status, table.dueAt),
  index("story_jobs_owner_created_idx").on(table.userId, table.createdAt, table.id),
]);
