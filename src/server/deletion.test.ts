import { portraitInputKey } from "./portrait/storage";
import { portraitRepository } from "./portrait/repository";
import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { migrate } from "drizzle-orm/d1/migrator";
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { getDb } from "./db/db";
import { seedPortraitStyles } from "./db/seed";
import type { AppEnv } from "./middlewares/auth";
import { app } from "./index";
import { createPortraitRoutes } from "./portrait/routes";
import { storyRoutes } from "./story/routes";
import { credits } from "./credits";
import { handlePurgeMessage, PURGE_BATCH, type DeletionEnv, type PurgeMessage } from "./deletion";
import { verifySvix } from "./webhooks/clerk";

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
