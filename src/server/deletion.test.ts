import { portraitInputKey } from "./portrait/storage";
import { portraitRepository } from "./portrait/repository";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database, R2Bucket, R2ListOptions } from "@cloudflare/workers-types";
import { getDb } from "./db/db";
import { seedPortraitStyles } from "./db/seed";
import type { AppEnv } from "./middlewares/auth";
import worker, { app } from "./index";
import { createPortraitRoutes } from "./portrait/routes";
import { storyRoutes } from "./story/routes";
import { credits } from "./credits";
import { remove as deletePortrait } from "./portrait/deletion";
import { remove as deleteStory } from "./story/deletion";
import { handlePurgeMessage, PURGE_BATCH, type DeletionEnv, type PurgeMessage } from "./deletion";
import { verifySvix } from "./webhooks/clerk";
import { interceptD1 } from "../../test/intercept-d1";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
const SECRET_BYTES = new Uint8Array(32).fill(7);
const SECRET = `whsec_${btoa(String.fromCharCode(...SECRET_BYTES))}`;

function storedZip(name: string, data: Uint8Array) {
  const title = new TextEncoder().encode(name);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, title.length, true);
  const entry = new DataView(new ArrayBuffer(46));
  entry.setUint32(0, 0x02014b50, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true); entry.setUint16(28, title.length, true);
  const offset = 30 + title.length + data.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true); end.setUint32(12, 46 + title.length, true); end.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([new Uint8Array(local.buffer), title, data, new Uint8Array(entry.buffer), title, new Uint8Array(end.buffer)]));
}

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", compatibilityDate: "2026-12-05", d1Databases: ["DB"], r2Buckets: ["PORTRAITS", "STORIES"] }));
  const DB = await mf.getD1Database("DB") as unknown as D1Database;
  const PORTRAITS = await mf.getR2Bucket("PORTRAITS") as unknown as R2Bucket;
  const STORIES = await mf.getR2Bucket("STORIES") as unknown as R2Bucket;
  await migrate(getDb(DB), { migrationsFolder: `${import.meta.dir}/db/migrations` });
  await seedPortraitStyles(getDb(DB));
  const sent: { body: PurgeMessage; delaySeconds?: number }[] = [];
  const GENERATION_QUEUE = { async send(body: PurgeMessage, options?: { delaySeconds?: number }) { sent.push({ body, delaySeconds: options?.delaySeconds }); } } as unknown as DeletionEnv["GENERATION_QUEUE"];
  const env = { DB, PORTRAITS, STORIES, GENERATION_QUEUE, CLERK_WEBHOOK_SIGNING_SECRET: SECRET };
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => { c.set("userId", c.req.header("X-Test-User") ?? "owner"); await next(); });
  routes.route("/api/generations", createPortraitRoutes());
  routes.route("/api/stories", storyRoutes);
  const portrait = async (id: string, userId: string, status = "completed") => {
    const keys = { inputKey: `input/${id}`, outputKey: `output/${id}/t/original`, watermarkedKey: `output/${id}/t/watermarked` };
    await DB.prepare("INSERT INTO portrait_generations (id,user_id,idempotency_key,style_id,model_id,status,input_key,input_type,output_key,watermarked_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, userId, `${userId}:${id}`, 1, "model", status, keys.inputKey, "image/jpeg", keys.outputKey, keys.watermarkedKey, Date.now(), Date.now()).run();
    for (const key of Object.values(keys)) await PORTRAITS.put(key, png);
    return keys;
  };
  const story = async (id: string, userId: string, status = "ready", format = "comicBook") => {
    await DB.prepare("INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, userId, format, "m", status, 0, 0, 0, Date.now()).run();
    for (const name of ["input", "plan", "cover", "cover-request", "export"]) await STORIES.put(`stories/${id}/${name}`, png);
  };
  const keysIn = async (bucket: R2Bucket, prefix = "") => (await bucket.list({ prefix })).objects.map(object => object.key);
  const reserve = (userId: string, reservationId: string) => credits(env.DB).reserve({ userId, reservationId, amount: 1, timestamp: Date.now() });
  return { mf, env, routes, sent, portrait, story, keysIn, reserve };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("deleting creations", () => {
  it("deletes an owner's portrait and all its objects, idempotently, and refuses others and in-progress work", async () => {
    const { mf, env, routes, portrait, keysIn, reserve } = await setup();
    try {
      await portrait(uuid(1), "owner");
      await portrait(uuid(2), "owner", "processing");
      await portrait(uuid(3), "stranger");
      await reserve("owner", uuid(1)); await portraitRepository(env.DB).reconcileCredits(uuid(1), "completed");
      const del = (id: string, user = "owner") => routes.request(`/api/generations/${id}`, { method: "DELETE", headers: { "X-Test-User": user } }, env);
      expect((await del(uuid(1), "stranger")).status).toBe(404);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(1)}/`)).toHaveLength(2);
      expect((await del(uuid(2))).status).toBe(409);
      expect((await del(uuid(1))).status).toBe(204);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(1)}/`)).toEqual([]);
      expect(await keysIn(env.PORTRAITS, `input/${uuid(1)}`)).toEqual([]);
      expect((await del(uuid(1))).status).toBe(404);
      expect((await credits(env.DB).balance("owner")).spent).toBe(1); // Spent credits stay spent.
      const list = await (await routes.request("/api/generations", {}, env)).json() as { generations: { id: string }[] };
      expect(list.generations.map(item => item.id)).toEqual([uuid(2)]);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(3)}/`)).toHaveLength(2);
    } finally { await mf.dispose(); }
  });

  it("tells a stranger nothing about a portrait in progress, and leaves the credits of a failed one alone", async () => {
    const { mf, env, routes, portrait, keysIn, reserve } = await setup();
    try {
      await portrait(uuid(1), "owner", "processing"); await portrait(uuid(2), "owner", "failed");
      await reserve("owner", uuid(2));
      for (const id of [uuid(1), uuid(2)]) {
        const response = await routes.request(`/api/generations/${id}`, { method: "DELETE", headers: { "X-Test-User": "stranger" } }, env);
        expect([id, response.status, await response.json()]).toEqual([id, 404, { error: "not_found" }]);
      }
      expect(await credits(env.DB).balance("owner")).toMatchObject({ reserved: 1, spent: 0, available: 9 });
      expect(await keysIn(env.PORTRAITS)).toHaveLength(6);
    } finally { await mf.dispose(); }
  });

  it("deletes an owner's story and everything under its prefix", async () => {
    const { mf, env, routes, story, keysIn } = await setup();
    try {
      await story("s1", "owner"); await story("s2", "owner", "processing"); await story("s3", "stranger");
      const del = (id: string, user = "owner") => routes.request(`/api/stories/${id}`, { method: "DELETE", headers: { "X-Test-User": user } }, env);
      expect((await del("s3")).status).toBe(404);
      expect((await del("s2")).status).toBe(409);
      expect((await del("s1")).status).toBe(204);
      expect(await keysIn(env.STORIES, "stories/s1/")).toEqual([]);
      expect((await del("s1")).status).toBe(404);
      expect(await keysIn(env.STORIES, "stories/s3/")).toHaveLength(5);
    } finally { await mf.dispose(); }
  });
});

describe("interrupted deletions", () => {
  /** A bucket that can be read but refuses to delete, as during an R2 outage. */
  const undeletable = (bucket: R2Bucket) => new Proxy(bucket, { get(target, name) {
    if (name === "delete") return async () => { throw new Error("R2 unavailable"); };
    const value = Reflect.get(target, name);
    return typeof value === "function" ? value.bind(target) : value;
  } });

  it("refuses to delete work in progress, whatever step it is at", async () => {
    const { mf, env, routes, portrait, story, keysIn } = await setup();
    try {
      for (const [index, status] of ["uploading", "queued", "submitting", "processing"].entries()) {
        await portrait(uuid(index), "owner", status);
        expect((await routes.request(`/api/generations/${uuid(index)}`, { method: "DELETE" }, env)).status).toBe(409);
      }
      for (const status of ["uploading", "pending", "submitting", "processing"]) {
        await story(status, "owner", status);
        expect((await routes.request(`/api/stories/${status}`, { method: "DELETE" }, env)).status).toBe(409);
      }
      expect(await keysIn(env.PORTRAITS)).toHaveLength(12);
      expect(await keysIn(env.STORIES)).toHaveLength(20);
    } finally { await mf.dispose(); }
  });

  it("keeps an item whose files could not be deleted, so its owner can delete it again", async () => {
    const { mf, env, routes, portrait, story, keysIn } = await setup();
    try {
      await portrait(uuid(1), "owner"); await story("s1", "owner");
      const down = { ...env, PORTRAITS: undeletable(env.PORTRAITS), STORIES: undeletable(env.STORIES) };
      for (const path of [`/api/generations/${uuid(1)}`, "/api/stories/s1"]) {
        expect((await routes.request(path, { method: "DELETE" }, down)).status).toBe(503);
        expect((await routes.request(path, { method: "DELETE" }, env)).status).toBe(204);
      }
      expect([...await keysIn(env.PORTRAITS), ...await keysIn(env.STORIES)]).toEqual([]);
    } finally { await mf.dispose(); }
  });

  it("finishes an account purge that R2 interrupted, and removes credits only with the last batch", async () => {
    const { mf, env, portrait, story, keysIn } = await setup();
    try {
      const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id='owner'`).first<number>("n"));
      await portrait(uuid(1), "owner");
      for (let index = 0; index < PURGE_BATCH; index++) await story(`many-${index}`, "owner");
      await env.DB.prepare("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at) VALUES ('spent','owner','2026-12','committed',1,1)").run();
      const purge: PurgeMessage = { id: "owner", kind: "purge" };
      await expect(handlePurgeMessage({ ...env, PORTRAITS: undeletable(env.PORTRAITS) }, purge)).rejects.toThrow("R2 unavailable");
      expect(await count("portrait_generations")).toBe(1);
      await expect(handlePurgeMessage({ ...env, STORIES: undeletable(env.STORIES) }, purge)).rejects.toThrow("R2 unavailable");
      expect(await count("story_jobs")).toBe(PURGE_BATCH);
      await handlePurgeMessage(env, purge); // a full batch: more may be left
      expect(await count("credit_reservations")).toBe(1);
      await handlePurgeMessage(env, purge);
      for (const table of ["portrait_generations", "story_jobs", "credit_reservations"]) expect(await count(table)).toBe(0);
      expect([...await keysIn(env.PORTRAITS), ...await keysIn(env.STORIES)]).toEqual([]);
    } finally { await mf.dispose(); }
  });
});

describe("what a deletion touches", () => {
  let test: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { test = await setup(); });
  afterEach(async () => { await test.mf.dispose(); });
  const purge: PurgeMessage = { id: "owner", kind: "purge" };
  const ids = async (table: string) => (await test.env.DB.prepare(`SELECT id FROM ${table} ORDER BY id`).all<{ id: string }>()).results.map(row => row.id);
  const items = async () => [...await ids("portrait_generations"), ...await ids("story_jobs")];
  /** The items that still have a file. */
  const stored = async () => [...new Set([...await test.keysIn(test.env.PORTRAITS), ...await test.keysIn(test.env.STORIES)].map(key => key.split("/")[1]))].sort();
  const ledger = async () => (await test.env.DB.prepare("SELECT user_id, generation_id AS entry FROM credit_reservations UNION ALL SELECT user_id, month FROM credit_periods ORDER BY 1, 2").all()).results;
  const addCredits = async (user: string) => {
    await test.env.DB.prepare("INSERT INTO credit_periods (user_id,month,allowance,created_at) VALUES (?,'2026-12',10,1)").bind(user).run();
    for (const status of ["reserved", "committed", "released"]) await test.env.DB.prepare("INSERT INTO credit_reservations (generation_id,user_id,month,status,created_at,updated_at) VALUES (?,?,'2026-12',?,1,1)").bind(`${user}-${status}`, user, status).run();
  };

  it("deletes only the named item of its owner", async () => {
    for (const n of [1, 2]) { await test.portrait(uuid(n), "owner"); await test.story(`s${n}`, "owner"); }
    expect(await deletePortrait(test.env, "owner", uuid(2))).toBe("deleted");
    expect(await deleteStory(test.env, "owner", "s2")).toBe("deleted");
    expect(await items()).toEqual([uuid(1), "s1"]);
    expect(await stored()).toEqual([uuid(1), "s1"]);
  });

  it("deletes the files a portrait names, wherever they are, and accepts one without results", async () => {
    for (const [n, act] of [[1, () => deletePortrait(test.env, "owner", uuid(1))], [2, () => handlePurgeMessage(test.env, purge)]] as const) {
      await test.portrait(uuid(n), "owner");
      for (const [column, key] of [["input_key", "old-input"], ["output_key", "old-output"], ["watermarked_key", "old-watermarked"]]) {
        await test.env.DB.prepare(`UPDATE portrait_generations SET ${column}=?`).bind(key).run();
        await test.env.PORTRAITS.put(key, png);
      }
      await test.env.PORTRAITS.delete(`input/${uuid(n)}`);
      await act();
      expect([n, await test.keysIn(test.env.PORTRAITS), await items()]).toEqual([n, [], []]);
    }
    await test.portrait(uuid(3), "owner", "failed");
    await test.env.DB.prepare("UPDATE portrait_generations SET output_key=NULL, watermarked_key=NULL").run();
    expect(await deletePortrait(test.env, "owner", uuid(3))).toBe("deleted");
    expect(await stored()).toEqual([]);
  });

  it("leaves a row that belongs to someone else by the time its files are deleted", async () => {
    const reassigning = (bucket: R2Bucket, table: string) => new Proxy(bucket, { get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return name === "delete" ? async (keys: string[]) => { await target.delete(keys); await test.env.DB.prepare(`UPDATE ${table} SET user_id='other'`).run(); } : value.bind(target);
    } });
    const env = { ...test.env, PORTRAITS: reassigning(test.env.PORTRAITS, "portrait_generations"), STORIES: reassigning(test.env.STORIES, "story_jobs") };
    for (const [name, act] of [
      ["one by one", async () => { await deletePortrait(env, "owner", uuid(1)); await deleteStory(env, "owner", "s1"); }],
      ["purge", () => handlePurgeMessage(env, purge)],
    ] as const) {
      await test.portrait(uuid(1), "owner"); await test.story("s1", "owner");
      await act();
      expect([name, await items()]).toEqual([name, [uuid(1), "s1"]]);
      for (const table of ["portrait_generations", "story_jobs"]) await test.env.DB.prepare(`DELETE FROM ${table}`).run();
    }
  });

  for (const kind of ["portrait", "story"] as const) it(`purges a full batch of the user's ${kind} items, then the rest and the credits`, async () => {
    const names = Array.from({ length: PURGE_BATCH + 3 }, (_, index) => uuid(index));
    for (const id of names) await test[kind](id, "owner");
    await test[kind](uuid(99), "other");
    await addCredits("owner"); await addCredits("other");
    const credit = await ledger();
    await handlePurgeMessage(test.env, purge);
    const left = await items();
    expect(left).toHaveLength(4);
    expect(await stored()).toEqual(left); // Exactly the items that are left keep their files.
    expect(await ledger()).toEqual(credit);
    expect(test.sent.map(item => item.body)).toEqual([purge]);
    await handlePurgeMessage(test.env, purge);
    expect([await items(), await stored()]).toEqual([[uuid(99)], [uuid(99)]]);
    expect(await ledger()).toEqual(credit.filter(row => row.user_id === "other"));
    expect(test.sent).toHaveLength(1);
  });

  it("purges items in every state, with their files", async () => {
    for (const [index, status] of ["uploading", "queued", "submitting", "processing", "completed", "failed", "unknown", "expired"].entries()) await test.portrait(uuid(index), "owner", status);
    for (const status of ["uploading", "pending", "submitting", "processing", "ready", "failed", "unknown"]) await test.story(status, "owner", status);
    await handlePurgeMessage(test.env, purge);
    expect([await items(), await stored()]).toEqual([[], []]);
  });

  it("deletes every page of an item's files, and none of an item whose ID starts the same", async () => {
    const paged = (bucket: R2Bucket) => new Proxy(bucket, { get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return name === "list" ? (options: R2ListOptions) => target.list({ ...options, limit: 2 }) : value.bind(target);
    } });
    const env = { ...test.env, PORTRAITS: paged(test.env.PORTRAITS), STORIES: paged(test.env.STORIES) };
    for (const act of [
      async () => { await deletePortrait(env, "owner", "p1"); await deleteStory(env, "owner", "s1"); },
      () => handlePurgeMessage(env, purge),
      () => handlePurgeMessage(env, { ...purge, sweep: { portraits: ["p1"], stories: ["s1"] } }),
    ]) {
      await test.portrait("p1", "owner"); await test.story("s1", "owner");
      await test.portrait("p10", "other"); await test.story("s10", "other");
      for (let index = 0; index < 5; index++) await test.env.PORTRAITS.put(`output/p1/late/${index}`, png);
      await act();
      expect(await items()).toEqual(["p10", "s10"]);
      expect((await test.keysIn(test.env.PORTRAITS)).toSorted()).toEqual(["input/p10", "output/p10/t/original", "output/p10/t/watermarked"]);
      expect((await test.keysIn(test.env.STORIES)).toSorted()).toEqual(["cover", "cover-request", "export", "input", "plan"].map(name => `stories/s10/${name}`));
      for (const table of ["portrait_generations", "story_jobs"]) await test.env.DB.prepare(`DELETE FROM ${table}`).run();
    }
  });

  it("sends the sweep of both kinds and the next batch as two messages, the sweep first and later", async () => {
    for (let index = 0; index < PURGE_BATCH; index++) await test.portrait(uuid(index), "owner", index ? "completed" : "processing");
    await test.story("running", "owner", "pending"); await test.story("done", "owner");
    await handlePurgeMessage(test.env, purge);
    expect(test.sent).toEqual([
      { body: { ...purge, sweep: { portraits: [uuid(0)], stories: ["running"] } }, delaySeconds: 900 },
      { body: purge, delaySeconds: undefined },
    ]);
  });

  for (const kind of ["portrait", "story"] as const) it(`sends both messages for exactly one full batch of the user's ${kind} items with one in progress`, async () => {
    for (let index = 0; index < PURGE_BATCH; index++) await test[kind](uuid(index), "owner", index ? "failed" : "processing");
    await addCredits("owner");
    const credit = await ledger();
    await handlePurgeMessage(test.env, purge);
    const sweep = { portraits: [] as string[], stories: [] as string[], [kind === "portrait" ? "portraits" : "stories"]: [uuid(0)] };
    expect(test.sent.map(item => item.body)).toEqual([{ ...purge, sweep }, purge]);
    expect([await items(), await stored(), await ledger()]).toEqual([[], [], credit]);
  });

  it("finishes in one run when neither kind fills a batch, however many items there are together", async () => {
    for (let index = 0; index < PURGE_BATCH - 1; index++) { await test.portrait(uuid(index), "owner"); await test.story(`s${index}`, "owner"); }
    await addCredits("owner");
    await handlePurgeMessage(test.env, purge);
    expect([await items(), await stored(), await ledger(), test.sent]).toEqual([[], [], [], []]);
  });

  it("sweeps late files of exactly the named items, under old and new keys, and then rows that came back", async () => {
    const late = async (id: string) => {
      for (const key of [`input/${id}`, portraitInputKey(id), `output/${id}/late/original`]) await test.env.PORTRAITS.put(key, png);
      for (const name of ["input", "cover"]) await test.env.STORIES.put(`stories/${id}/${name}`, png);
    };
    for (const id of ["p1", "p2", "s1", "s2", "kept"]) await late(id);
    await test.story("back", "owner"); await test.story("theirs", "other");
    await handlePurgeMessage(test.env, { ...purge, sweep: { portraits: ["p1", "p2"], stories: ["s1", "s2"] } });
    const owners = async (bucket: R2Bucket) => [...new Set((await test.keysIn(bucket)).map(key => key.split("/")[1]))].sort();
    expect(await owners(test.env.PORTRAITS)).toEqual(["kept", "s1", "s2"]);
    expect(await owners(test.env.STORIES)).toEqual(["kept", "p1", "p2", "theirs"]);
    expect(await items()).toEqual(["theirs"]);
  });

  describe("without a binding", () => {
    beforeEach(async () => {
      await test.portrait(uuid(1), "owner"); await test.story("s1", "owner");
      await addCredits("owner");
    });

    it("purges portraits, then stories, then credits, and stops at the first it has no storage for", async () => {
      const credit = await ledger();
      await expect(handlePurgeMessage({ ...test.env, PORTRAITS: undefined }, purge)).rejects.toThrow("portrait_storage_unavailable");
      expect([await items(), await stored(), await ledger()]).toEqual([[uuid(1), "s1"], [uuid(1), "s1"], credit]);
      await expect(handlePurgeMessage({ ...test.env, STORIES: undefined }, purge)).rejects.toThrow("story_storage_unavailable");
      expect([await items(), await stored(), await ledger()]).toEqual([["s1"], ["s1"], credit]);
    });

    it("keeps a single item it has no storage for", async () => {
      await expect(deletePortrait({ ...test.env, PORTRAITS: undefined }, "owner", uuid(1))).rejects.toThrow("portrait_storage_unavailable");
      await expect(deleteStory({ ...test.env, STORIES: undefined }, "owner", "s1")).rejects.toThrow("story_storage_unavailable");
      expect([await items(), await stored()]).toEqual([[uuid(1), "s1"], [uuid(1), "s1"]]);
    });

    it("skips the portrait sweep quietly and refuses the story sweep", async () => {
      await deletePortrait(test.env, "owner", uuid(1));
      await test.env.STORIES.put("stories/late/cover", png);
      await handlePurgeMessage({ ...test.env, PORTRAITS: undefined }, { ...purge, sweep: { portraits: ["gone"], stories: ["late"] } });
      expect([await items(), await stored(), await ledger()]).toEqual([[], [], []]);
      await test.env.PORTRAITS.put("input/late", png);
      await expect(handlePurgeMessage({ ...test.env, STORIES: undefined }, { ...purge, sweep: { portraits: ["late"], stories: ["late"] } })).rejects.toThrow("story_storage_unavailable");
      expect(await stored()).toEqual([]); // The portraits were swept before.
    });

    it("needs the queue only when something is left to do", async () => {
      const env = { ...test.env, GENERATION_QUEUE: undefined };
      await handlePurgeMessage(env, purge);
      expect([await items(), await ledger()]).toEqual([[], []]);
      await test.portrait(uuid(2), "owner", "queued");
      await expect(handlePurgeMessage(env, purge)).rejects.toThrow("purge_queue_unavailable");
      await test.story("s2", "owner", "pending");
      await expect(handlePurgeMessage(env, purge)).rejects.toThrow("purge_queue_unavailable");
      for (let index = 0; index < PURGE_BATCH; index++) await test.story(`many-${index}`, "owner");
      await expect(handlePurgeMessage(env, purge)).rejects.toThrow("purge_queue_unavailable");
    });
  });

  describe("when it is interrupted", () => {
    const planted = new Error("D1_ERROR: planted");
    /** The environment with D1 or R2 operation number `failing` refused, or done with its answer lost. */
    const interrupted = (failing: number, done: boolean) => {
      let count = 0;
      const step = async (run: () => Promise<unknown>) => {
        if (count++ !== failing) return run();
        if (done) await run();
        throw planted;
      };
      const watch = <T extends object>(target: T, operations: string[]) => new Proxy(target, { get(object, name) {
        const value = Reflect.get(object, name);
        if (typeof value !== "function") return value;
        return operations.includes(String(name)) ? (...args: unknown[]) => step(async () => value.apply(object, args)) : value.bind(object);
      } });
      const DB = watch(interceptD1(test.env.DB, sql => !sql.startsWith("delete from credit_"), step), ["batch"]); // The credits are deleted in a batch.
      const [PORTRAITS, STORIES] = [test.env.PORTRAITS, test.env.STORIES].map(bucket => watch(bucket, ["list", "delete"]));
      return { env: { ...test.env, DB, PORTRAITS, STORIES }, get count() { return count; } };
    };
    const account = async () => {
      for (const table of ["portrait_generations", "story_jobs", "credit_reservations", "credit_periods"]) await test.env.DB.prepare(`DELETE FROM ${table}`).run();
      await test.portrait(uuid(1), "owner"); await test.story("s1", "owner");
      await test.portrait(uuid(2), "other"); await test.story("s2", "other");
      await addCredits("owner"); await addCredits("other");
    };
    const others = { items: [uuid(2), "s2"], stored: [uuid(2), "s2"], ledger: ["2026-12", "other-committed", "other-released", "other-reserved"].map(entry => ({ user_id: "other", entry })) };

    for (const done of [false, true]) it(`can be repeated after any operation that ${done ? "lost its answer" : "was refused"}`, async () => {
      const actions: [string, number, (env: DeletionEnv) => Promise<unknown>][] = [
        ["portrait", 5, env => deletePortrait(env, "owner", uuid(1))],
        ["story", 4, env => deleteStory(env, "owner", "s1")],
        ["purge", 9, env => handlePurgeMessage(env, purge)],
      ];
      for (const [name, operations, act] of actions) for (let failing = 0; failing < operations; failing++) {
        await account();
        const before = await ledger();
        const run = interrupted(failing, done);
        const error = await act(run.env).then(() => undefined, (reason: unknown) => reason);
        expect([name, failing, run.count, error]).toEqual([name, failing, failing + 1, planted]); // D1's own error, without the values that were sent.
        // Whatever still has files still has its row, and the credits go last.
        const rows = await items();
        expect((await stored()).filter(id => !rows.includes(id))).toEqual([]);
        if (rows.length > 2) expect(await ledger()).toEqual(before);
        const last = interrupted(-1, false);
        await act(last.env);
        if (failing === 0) expect([name, last.count]).toEqual([name, operations]);
        if (name === "purge") expect({ items: await items(), stored: await stored(), ledger: await ledger() }).toEqual(others);
        else expect([await items(), await stored(), await ledger()]).toEqual([...Array(2).fill(name === "story" ? [uuid(1), uuid(2), "s2"] : [uuid(2), "s1", "s2"]), before]);
      }
    }, 20_000);

    it("deletes both parts of the credit records or neither", async () => {
      await account();
      const before = await ledger();
      await test.env.DB.prepare("CREATE TRIGGER test_fail BEFORE DELETE ON credit_periods BEGIN SELECT RAISE(ABORT, 'planted'); END").run();
      await expect(handlePurgeMessage(test.env, purge)).rejects.toThrow("planted");
      expect(await ledger()).toEqual(before);
      await test.env.DB.prepare("DROP TRIGGER test_fail").run();
      await handlePurgeMessage(test.env, purge);
      expect(await ledger()).toEqual(others.ledger);
    });

    /** Delivers one message to the Worker's queue handler and returns what it did with it. */
    const deliver = async (env: DeletionEnv, body: PurgeMessage) => {
      const calls: unknown[] = [];
      await worker.queue({ messages: [{ body, ack() { calls.push("ack"); }, retry(options: object) { calls.push(options); } }] } as never, env as never);
      return calls;
    };

    for (const kind of ["sweep", "follow-up"] as const) it(`reports a ${kind} message that the queue did not accept`, async () => {
      const refusing = { async send(body: PurgeMessage) { if (Boolean(body.sweep) === (kind === "sweep")) throw new Error("queue unavailable"); } } as unknown as DeletionEnv["GENERATION_QUEUE"];
      const env = { ...test.env, GENERATION_QUEUE: refusing };
      const add = async (round: string) => {
        if (kind === "sweep") await test.story(round, "owner", "processing");
        else for (let index = 0; index < PURGE_BATCH; index++) await test.story(`${round}-${index}`, "owner");
      };
      const spy = spyOn(console, "error").mockImplementation(() => {});
      try {
        const body = JSON.stringify({ type: "user.deleted", data: { id: "owner" } });
        await add("webhook");
        const response = await app.request("/api/webhooks/clerk", { method: "POST", headers: await signed(body), body }, env);
        expect([response.status, await response.json()]).toEqual([503, { error: "purge_failed" }]);
        await add("queue");
        expect(await deliver(env, purge)).toEqual([{ delaySeconds: 60 }]);
        expect(spy.mock.calls).toEqual(Array(2).fill([{ event: "account_purge_failed" }]));
      } finally { spy.mockRestore(); }
    });

    for (const [kind, operations] of [["portrait", 3], ["story", 2]] as const) it(`returns a ${kind} sweep to the queue when R2 fails, and finishes it on the next delivery`, async () => {
      const spy = spyOn(console, "error").mockImplementation(() => {});
      try {
        const message: PurgeMessage = { ...purge, sweep: { portraits: kind === "portrait" ? ["late"] : [], stories: kind === "story" ? ["late"] : [] } };
        for (let failing = 0; failing < operations; failing++) { // The bucket's calls come first: list and delete.
          if (kind === "story") await test.env.STORIES.put("stories/late/cover", png);
          else for (const key of ["input/late", "output/late/t/original"]) await test.env.PORTRAITS.put(key, png);
          const run = interrupted(failing, false);
          expect([failing, await deliver(run.env, message), run.count]).toEqual([failing, [{ delaySeconds: 60 }], failing + 1]);
          expect(await stored()).toEqual(["late"]);
          expect(await deliver(test.env, message)).toEqual(["ack"]);
          expect(await stored()).toEqual([]);
        }
        expect(spy.mock.calls).toEqual(Array(operations).fill([{ event: "account_purge_failed" }]));
      } finally { spy.mockRestore(); }
    });

    it("answers the webhook and returns the message to the queue without saying whose account it was", async () => {
      await account();
      const logged: unknown[][] = [], spies = (["error", "info"] as const).map(name => spyOn(console, name).mockImplementation((...args) => { logged.push(args); }));
      try {
        const body = JSON.stringify({ type: "user.deleted", data: { id: "owner" } });
        for (let failing = 0; failing < 9; failing++) {
          await account();
          const response = await app.request("/api/webhooks/clerk", { method: "POST", headers: await signed(body), body }, interrupted(failing, false).env);
          expect([failing, response.status, await response.json()]).toEqual([failing, 503, { error: "purge_failed" }]);
          await account();
          const calls: unknown[] = [];
          await worker.queue({ messages: [{ body: purge, ack() { calls.push("ack"); }, retry(options: object) { calls.push(options); } }] } as never, interrupted(failing, false).env as never);
          expect(calls).toEqual([{ delaySeconds: 60 }]);
        }
        expect(logged).toEqual(Array(18).fill([{ event: "account_purge_failed" }]));
      } finally { for (const spy of spies) spy.mockRestore(); }
    }, 20_000);
  });
});

describe("story thumbnails", () => {
  it("serves a ready story's cover or first film frame to its owner only", async () => {
    const { mf, env, routes, story } = await setup();
    try {
      await story("book", "owner"); await story("busy", "owner", "processing");
      await story("film", "owner", "ready", "motionStory");
      const frame = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 42]);
      await env.STORIES.put("stories/film/split", storedZip("frame-0.png", frame));
      const get = (id: string, user = "owner") => routes.request(`/api/stories/${id}/thumbnail`, { headers: { "X-Test-User": user } }, env);
      const cover = await get("book");
      expect(cover.status).toBe(200);
      expect(cover.headers.get("cache-control")).toBe("private, no-store");
      expect(cover.headers.get("x-content-type-options")).toBe("nosniff");
      expect(cover.headers.get("content-type")).toBe("image/png");
      expect((await get("book", "stranger")).status).toBe(404);
      expect((await get("busy")).status).toBe(404);
      const film = await get("film");
      expect([...new Uint8Array(await film.arrayBuffer())]).toEqual([...frame]);
    } finally { await mf.dispose(); }
  });
});

async function signed(body: string, secret = SECRET, timestamp = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret.slice(6)), c => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`msg_1.${timestamp}.${body}`)))));
  return { "svix-id": "msg_1", "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}`, "Content-Type": "application/json" };
}

describe("Clerk account deletion webhook", () => {
  it("rejects unsigned, mis-signed and stale requests", async () => {
    const { mf, env } = await setup();
    try {
      const body = JSON.stringify({ type: "user.deleted", data: { id: "owner" } });
      const post = (headers: Record<string, string>) => app.request("/api/webhooks/clerk", { method: "POST", headers, body }, env);
      expect((await post({})).status).toBe(401);
      expect((await post(await signed(body, `whsec_${btoa("another-secret-another-secret!!")}`))).status).toBe(401);
      expect((await post(await signed(body, SECRET, Math.floor(Date.now() / 1000) - 3600))).status).toBe(401);
      expect(await verifySvix(SECRET, { id: "msg_1", timestamp: "1", signature: "v1,AAAA" }, body, 1)).toBe(false);
    } finally { await mf.dispose(); }
  });

  it("purges the deleted user's portraits, stories and credits, leaves others, and is idempotent", async () => {
    const { mf, env, sent, portrait, story, keysIn, reserve } = await setup();
    try {
      await portrait(uuid(1), "owner"); await portrait(uuid(2), "owner", "processing"); await portrait(uuid(3), "other");
      await story("s1", "owner"); await story("s2", "other");
      await reserve("owner", uuid(1)); await reserve("other", uuid(3));
      const body = JSON.stringify({ type: "user.deleted", data: { id: "owner" } });
      const response = await app.request("/api/webhooks/clerk", { method: "POST", headers: await signed(body), body }, env);
      expect(response.status).toBe(200);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(1)}/`)).toEqual([]);
      expect(await keysIn(env.PORTRAITS, `input/${uuid(2)}`)).toEqual([]);
      expect(await keysIn(env.STORIES, "stories/s1/")).toEqual([]);
      expect(await keysIn(env.STORIES, "stories/s2/")).toHaveLength(5);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(3)}/`)).toHaveLength(2);
      const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;
      expect(await count("SELECT COUNT(*) AS n FROM portrait_generations WHERE user_id='owner'")).toBe(0);
      expect(await count("SELECT COUNT(*) AS n FROM story_jobs WHERE user_id='owner'")).toBe(0);
      expect(await count("SELECT COUNT(*) AS n FROM credit_reservations WHERE user_id='owner'")).toBe(0);
      expect(await count("SELECT COUNT(*) AS n FROM credit_periods WHERE user_id='owner'")).toBe(0);
      expect(await count("SELECT COUNT(*) AS n FROM credit_reservations WHERE user_id='other'")).toBe(1);
      // The portrait that was processing is swept again later in case a worker writes one more object.
      expect(sent).toEqual([{ body: { id: "owner", kind: "purge", sweep: { portraits: [uuid(2)], stories: [] } }, delaySeconds: 900 }]);
      await env.PORTRAITS.put(`output/${uuid(2)}/late/original`, png);
      await env.PORTRAITS.put(`input/${uuid(2)}`, png);
      await env.PORTRAITS.put(portraitInputKey(uuid(2)), png, { customMetadata: { prompt: "Snapshot" } });
      await handlePurgeMessage(env, sent[0]!.body);
      expect(await keysIn(env.PORTRAITS, `output/${uuid(2)}/`)).toEqual([]);
      expect(await keysIn(env.PORTRAITS, `input/${uuid(2)}`)).toEqual([]);
      const again = await app.request("/api/webhooks/clerk", { method: "POST", headers: await signed(body), body }, env);
      expect(again.status).toBe(200);
    } finally { await mf.dispose(); }
  });

  it("sweeps every item again that was in progress when its account was purged, whatever step it was at", async () => {
    const { mf, env, sent, portrait, story } = await setup();
    try {
      const portraits = ["uploading", "queued", "submitting", "processing", "completed", "failed", "unknown", "expired"];
      for (const [index, status] of portraits.entries()) await portrait(uuid(index), "owner", status);
      for (const status of ["uploading", "pending", "submitting", "processing", "ready", "failed", "unknown"]) await story(status, "owner", status);
      await handlePurgeMessage(env, { id: "owner", kind: "purge" });
      expect(sent).toEqual([{ body: { id: "owner", kind: "purge", sweep: { portraits: expect.any(Array), stories: expect.any(Array) } }, delaySeconds: 900 }]);
      const { sweep } = sent[0]!.body;
      expect(sweep!.portraits.toSorted()).toEqual([0, 1, 2, 3].map(uuid));
      expect(sweep!.stories.toSorted()).toEqual(["pending", "processing", "submitting", "uploading"]);
    } finally { await mf.dispose(); }
  });

  it("continues a large purge through the queue", async () => {
    const { mf, env, sent, story } = await setup();
    try {
      for (let index = 0; index < PURGE_BATCH + 3; index++) await story(`many-${index}`, "owner");
      await handlePurgeMessage(env, { id: "owner", kind: "purge" });
      expect(sent.map(item => item.body)).toEqual([{ id: "owner", kind: "purge" }]);
      await handlePurgeMessage(env, sent[0]!.body);
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM story_jobs").first<{ n: number }>())!.n).toBe(0);
      expect(sent).toHaveLength(1);
    } finally { await mf.dispose(); }
  });
});
