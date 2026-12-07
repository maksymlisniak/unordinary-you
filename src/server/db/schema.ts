import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
});

/** Counts reserved fal submissions per UTC day across all users sharing this database. */
export const falDailyUsage = sqliteTable("fal_daily_usage", {
  day: text("day").primaryKey(),
  submissions: integer("submissions").notNull(),
});
