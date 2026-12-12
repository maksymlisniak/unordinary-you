import type { R2Bucket, Queue } from "@cloudflare/workers-types";

/** Older jobs use input/<id> and have no prompt snapshot. */
export const portraitInputKey = (id: string) => `input/${id}/reference`;

/** Private objects remain addressed by generation ID and, for outputs, lease token. */
export function generationStorage(bucket: R2Bucket) {
  return {
    put(key: string, value: ArrayBuffer, contentType: string, customMetadata?: Record<string, string>) {
      return bucket.put(key, value, { httpMetadata: { contentType }, customMetadata });
    },
    get(key: string) { return bucket.get(key); },
    delete(key: string) { return bucket.delete(key); },
    list(prefix: string, cursor?: string) { return bucket.list({ prefix, cursor, limit: 100 }); },
  };
}

export function generationQueue(queue: Queue<{ id: string }>) {
  return { enqueue(id: string, delaySeconds = 0) { return queue.send({ id }, { delaySeconds }); } };
}
