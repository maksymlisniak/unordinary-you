import { expect, it } from "bun:test";
import type { ImagesBinding } from "@cloudflare/workers-types";
import { prepareReferenceImage } from "./reference";

it("uses Images to fit the image without cropping or enlargement and encode JPEG", async () => {
  const calls: unknown[] = [];
  const image = {
    transform(options: unknown) { calls.push(options); return image; },
    async output(options: unknown) { calls.push(options); return { response: () => new Response(new Uint8Array([0xff, 0xd8, 0xff])) }; },
  };
  const binding = { input() { return image; } } as unknown as ImagesBinding;
  const result = await prepareReferenceImage(binding, new Uint8Array([1]).buffer, { format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82 });
  expect(calls).toEqual([
    { width: 1024, height: 1024, fit: "scale-down", background: "#ffffff" },
    { format: "image/jpeg", quality: 82, anim: false },
  ]);
  expect(result.contentType).toBe("image/jpeg");
  expect(Array.from(new Uint8Array(result.image))).toEqual([0xff, 0xd8, 0xff]);
});

it("does not return a reference image if Cloudflare Images fails", async () => {
  const image = { transform() { return image; }, async output() { return { response: () => new Response("error", { status: 500 }) }; } };
  const binding = { input() { return image; } } as unknown as ImagesBinding;
  await expect(prepareReferenceImage(binding, new Uint8Array([1]).buffer, { format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82 })).rejects.toThrow("reference_transform_failed");
});
