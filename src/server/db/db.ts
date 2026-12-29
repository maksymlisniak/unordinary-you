import type { D1Database } from "@cloudflare/workers-types";
import { DrizzleQueryError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

export const getDb = (binding: D1Database) => {
  return drizzle(binding, { schema });
};

export type DrizzleDb = ReturnType<typeof getDb>;

/** Drizzle's error quotes the bound values, so an uncaught one would log a user ID. This rethrows D1's own error, which does not. */
export const withD1Errors = <T>(query: Promise<T>) => query.catch((error: unknown) => {
  throw error instanceof DrizzleQueryError && error.cause ? error.cause : error;
});
