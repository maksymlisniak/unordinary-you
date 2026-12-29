import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

const executions = ["first", "all", "raw", "run"];

/** The same text for handwritten SQL and for the SQL Drizzle builds: lower case, no quotes, single spaces. */
const normalise = (sql: string) => sql.toLowerCase().replace(/["'`]/g, "").replace(/\s+/g, " ").trim();

/** `target` with some methods replaced. Miniflare's own objects are proxies, so assigning to them has no effect. */
function override<T extends object>(target: T, replace: (name: string | symbol, original: (...args: never[]) => unknown) => unknown): T {
  return new Proxy(target, {
    get(object, name) {
      const value = Reflect.get(object, name);
      if (typeof value !== "function") return value;
      const original = value.bind(object);
      return replace(name, original) ?? original;
    },
  });
}

/**
 * A database that hands every execution of a matching statement to `around`, which decides when `run` executes it.
 * Drizzle binds values that handwritten SQL may write inline, so `matches` gets both the SQL and the bound values.
 * Statements that do not match stay real D1 statements, and `batch` runs even matching ones without `around`.
 */
export function interceptD1(
  db: D1Database,
  matches: (sql: string, values: unknown[]) => boolean,
  around: (run: () => Promise<unknown>) => Promise<unknown>,
): D1Database {
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement, replace: Parameters<typeof override>[1]) => {
    const wrapped = override(statement, replace);
    originals.set(wrapped, statement);
    return wrapped;
  };
  return override(db, (method, call) => {
    if (method === "batch") return (statements: D1PreparedStatement[]) => db.batch(statements.map(item => originals.get(item) ?? item));
    if (method !== "prepare") return;
    return (sql: string) => wrap(db.prepare(sql), (name, bind) => name === "bind" ? (...values: unknown[]) => {
      const bound = (bind as D1PreparedStatement["bind"])(...values);
      if (!matches(normalise(sql), values)) return bound;
      return wrap(bound, (execution, execute) => executions.includes(String(execution))
        ? (...args: never[]) => around(async () => execute(...args)) : undefined);
    } : undefined);
  });
}
