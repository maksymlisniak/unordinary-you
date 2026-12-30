import { expect, it } from "bun:test";
import { readLimited } from "./read-limited";

/** A body of the given chunks that notes whether its reader let go of it. */
function body(chunks: number[][], end: "close" | "stay open" | Error = "close") {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(new Uint8Array(chunk));
      else if (end === "close") controller.close();
      else if (end !== "stay open") controller.error(end);
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, cancelled: () => cancelled };
}

it("returns every byte of a body that is exactly as large as allowed, in order", async () => {
  const blob = await readLimited(body([[1, 2], [3], [4, 5]]).stream, 5);
  expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
});

it("stops at the first byte too many, without waiting for the rest", async () => {
  const { stream, cancelled } = body([[1, 2], [3], [4, 5, 6]], "stay open");
  expect(await readLimited(stream, 5)).toBeUndefined();
  expect(cancelled()).toBe(true);
});

it("returns an empty result without a body", async () => {
  expect((await readLimited(null, 5))?.size).toBe(0);
});

it("passes on the error of a body that breaks", async () => {
  const error = new Error("connection lost");
  expect(await readLimited(body([[1]], error).stream, 5).catch((reason: unknown) => reason)).toBe(error);
});
