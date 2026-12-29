import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "./db/db";
import { seedPortraitStyles } from "./db/seed";
import { portraitGenerations } from "./db/schema";
import type { AppEnv } from "./middlewares/auth";
import { createPortraitRoutes } from "./portrait/routes";
import { storyRoutes } from "./story/routes";
import { decodeCursor, encodeCursor, parsePageQuery } from "./pagination";

describe("page query", () => {
  it("defaults to 20, caps at 50 and rejects malformed limits and cursors", () => {
    expect(parsePageQuery(undefined, undefined)).toEqual({ limit: 20 });
    expect(parsePageQuery("500", undefined)).toEqual({ limit: 50 });
    for (const limit of ["0", "-1", "abc", "2.5", ""]) expect(parsePageQuery(limit, undefined)).toBeUndefined();
    const cursor = encodeCursor({ createdAt: 1234, id: "a:b" });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toEqual({ createdAt: 1234, id: "a:b" });
    expect(parsePageQuery("5", cursor)).toEqual({ limit: 5, cursor: { createdAt: 1234, id: "a:b" } });
    for (const bad of ["!!", btoa("nope"), btoa("12:"), btoa(":x"), "a".repeat(300)]) expect(parsePageQuery(undefined, bad)).toBeUndefined();
  });
});

type Page = { nextCursor: string | null } & Record<string, unknown>;

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05", d1Databases: ["DB"] }));
  const db = await mf.getD1Database("DB") as unknown as D1Database;
  await migrate(getDb(db), { migrationsFolder: `${import.meta.dir}/db/migrations` });
  await seedPortraitStyles(getDb(db));
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
  routes.route("/api/generations", createPortraitRoutes());
  routes.route("/api/stories", storyRoutes);
  const get = async (path: string, user = "owner") => {
    const response = await routes.request(path, { headers: { "X-Test-User": user } }, { DB: db });
    return { response, body: await response.json() as Page };
  };
  return { mf, db, get };
}

/** Walks every page and returns the ids in order. */
async function walk(get: Awaited<ReturnType<typeof setup>>["get"], base: string, field: string, limit: number, user?: string) {
  const ids: string[] = [];
  let cursor: string | null = "";
  let pages = 0;
  while (cursor !== null) {
    const { response, body } = await get(`${base}?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`, user);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const items = body[field] as { id: string }[];
    expect(items.length).toBeLessThanOrEqual(limit);
    ids.push(...items.map(item => item.id));
    cursor = body.nextCursor;
    if (++pages > 20) throw new Error("runaway");
  }
  return { ids, pages };
}

describe("library pagination", () => {
  it("pages portraits by created_at then id, breaking ties stably, owner-only, with nextCursor null at the end", async () => {
    const { mf, db, get } = await setup();
    try {
      const row = (id: string, userId: string, createdAt: number) => ({
        id, userId, idempotencyKey: `key-${id}`, styleId: 1, modelId: "m", status: "completed", inputKey: `input/${id}`, inputType: "image/jpeg", createdAt, updatedAt: createdAt,
      });
      // Seven rows, four sharing one timestamp so a page boundary falls inside the tie.
      await getDb(db).insert(portraitGenerations).values([
        row("p1", "owner", 100), row("p2", "owner", 300), row("p3", "owner", 300), row("p4", "owner", 300), row("p5", "owner", 300),
        row("p6", "owner", 500), row("p7", "owner", 200), row("x1", "stranger", 400),
      ]);
      const expected = ["p6", "p5", "p4", "p3", "p2", "p7", "p1"];
      const walked = await walk(get, "/api/generations", "generations", 3);
      expect(walked).toEqual({ ids: expected, pages: 3 });
      const all = await get("/api/generations");
      expect((all.body.generations as unknown[]).length).toBe(7);
      expect(all.body.nextCursor).toBeNull();
      // Stable under inserts: a new row does not shift the next page.
      const first = await get("/api/generations?limit=2");
      await getDb(db).insert(portraitGenerations).values(row("p9", "owner", 900));
      const second = await get(`/api/generations?limit=2&cursor=${first.body.nextCursor}`);
      expect((second.body.generations as { id: string }[]).map(item => item.id)).toEqual(["p4", "p3"]);
      // A cursor cannot reach another user's rows.
      expect((await walk(get, "/api/generations", "generations", 3, "stranger")).ids).toEqual(["x1"]);
      const stranger = await get(`/api/generations?cursor=${first.body.nextCursor}`, "stranger");
      expect((stranger.body.generations as unknown[]).length).toBe(0);
      expect((await get("/api/generations?limit=nope")).response.status).toBe(400);
      expect((await get("/api/generations?cursor=%21")).response.status).toBe(400);
    } finally { await mf.dispose(); }
  });

  it("pages stories the same way", async () => {
    const { mf, db, get } = await setup();
    try {
      const insert = (id: string, user: string, createdAt: number) => db.prepare("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, user, "comicBook", "m", "ready", 0, 0, 0, createdAt).run();
      for (const [id, user, at] of [["s1", "owner", 10], ["s2", "owner", 20], ["s3", "owner", 20], ["s4", "owner", 20], ["s5", "owner", 30], ["z", "stranger", 25]] as const) await insert(id, user, at);
      expect(await walk(get, "/api/stories", "jobs", 2)).toEqual({ ids: ["s5", "s4", "s3", "s2", "s1"], pages: 3 });
      const page = await get("/api/stories?limit=60");
      expect((page.body.jobs as unknown[]).length).toBe(5);
      expect(page.body.nextCursor).toBeNull();
      expect(Object.keys((page.body.jobs as object[])[0]!).sort()).toEqual(["createdAt", "format", "hasPhoto", "id", "mood", "stage", "status", "storyPreview", "theme", "total"]);
      expect((await walk(get, "/api/stories", "jobs", 2, "stranger")).ids).toEqual(["z"]);
      expect((await get("/api/stories?limit=0")).response.status).toBe(400);
    } finally { await mf.dispose(); }
  });

  it("pages stories by time before ID and only the owner's, whether or not the index gives the order", async () => {
    const { mf, db, get } = await setup();
    try {
      const insert = (id: string, user: string, createdAt: number) => db.prepare("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,?,'comicBook','m','ready',0,0,0,?)")
        .bind(id, user, createdAt).run();
      // The newest story has a low ID, and a stranger's story shares the timestamp of a page boundary.
      for (const [id, user, at] of [["b", "owner", 30], ["c", "owner", 20], ["d", "owner", 20], ["e", "owner", 10], ["a", "stranger", 20]] as const) await insert(id, user, at);
      const expected = { ids: ["b", "d", "c", "e"], pages: 4 };
      expect(await walk(get, "/api/stories", "jobs", 1)).toEqual(expected);
      await db.prepare("DROP INDEX story_jobs_owner_created_idx").run();
      expect(await walk(get, "/api/stories", "jobs", 1)).toEqual(expected);
    } finally { await mf.dispose(); }
  });
});
