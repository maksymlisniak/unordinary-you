import { expect, it } from "bun:test";
import type { ImagesBinding, ImageTransformer } from "@cloudflare/workers-types";
import { watermarkPortrait } from "./index";

it("places six spaced brand marks and emits a separate WebP", async () => {
  const marks: unknown[] = [];
  const handle = {
    draw(_overlay: unknown, options: unknown) { marks.push(options); return handle; },
    async output(options: unknown) { expect(options).toEqual({ format: "image/webp", quality: 85 }); return { response: () => new Response(new Uint8Array([4, 5])) }; },
  };
  const images = {
    async info() { return { format: "image/webp", width: 1000, height: 1000, fileSize: 2 }; },
    text(text: string) { expect(text).toBe("Unordinary You"); return {} as ImageTransformer; },
    input() { return handle; },
  } as unknown as ImagesBinding;
  const result = await watermarkPortrait(images, new Uint8Array([1, 2]).buffer);
  expect(marks).toEqual([
    { left: 60, top: 180, opacity: 0.28 },
    { left: 520, top: 180, opacity: 0.28 },
    { left: 60, top: 480, opacity: 0.28 },
    { left: 520, top: 480, opacity: 0.28 },
    { left: 60, top: 780, opacity: 0.28 },
    { left: 520, top: 780, opacity: 0.28 },
  ]);
  expect(Array.from(new Uint8Array(result))).toEqual([4, 5]);
});
