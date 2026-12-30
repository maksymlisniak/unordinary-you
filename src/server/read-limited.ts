/** Reads a body of at most `max` bytes, or stops and returns undefined when it is larger. A broken body rejects with its own error. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<Blob | undefined> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const reader = body?.getReader();
  try {
    while (reader) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > max) return undefined;
      chunks.push(new Uint8Array(item.value));
    }
  } finally { await reader?.cancel().catch(() => undefined); } // expected on an already closed or failed stream
  return new Blob(chunks);
}
