import { afterEach, beforeEach, expect, it } from "bun:test";
import type { R2Bucket } from "@cloudflare/workers-types";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { deletePrefix } from "./delete-prefix";

/** Writes the objects inside the Worker runtime, because a call for each of them from the test would be slow. */
const fill = `export default { async fetch(request, env) {
  await Promise.all((await request.json()).map(key => env.FILES.put(key, "x")));
  return new Response("ok");
} }`;
let miniflare: Miniflare, bucket: R2Bucket;

beforeEach(async () => {
  miniflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: fill, r2Buckets: ["FILES"], compatibilityDate: "2026-12-05" }));
  bucket = await miniflare.getR2Bucket("FILES") as unknown as R2Bucket;
});
afterEach(async () => { await miniflare.dispose(); });

it("deletes every object of a full page of 1,000 and of the next page, and nothing else", async () => {
  const keys = Array.from({ length: 1003 }, (_, index) => `item/${index}`);
  const response = await fetch(await miniflare.ready, { method: "POST", body: JSON.stringify([...keys, "item-2/0"]) });
  expect(await response.text()).toBe("ok");
  expect((await bucket.list({ prefix: "item/", limit: 1000 })).truncated).toBe(true);
  await deletePrefix(bucket, "item/");
  expect((await bucket.list()).objects.map(object => object.key)).toEqual(["item-2/0"]);
});
