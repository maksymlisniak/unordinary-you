import { expect, it } from "bun:test";
import type { ImagesBinding, ImageTransformer } from "@cloudflare/workers-types";
import { watermarkLayout, watermarkPortrait, WORDMARK } from "./index";

function fakeImages(width: number, height: number) {
  const draws: { overlay: unknown; options: Record<string, number> }[] = [];
  const texts: { text: string; options: { size: number; color: string; font: { url: string } } }[] = [];
  const handle = {
    draw(overlay: unknown, options: Record<string, number>) { draws.push({ overlay, options }); return handle; },
    async output(options: unknown) { expect(options).toEqual({ format: "image/webp", quality: 85 }); return { response: () => new Response(new Uint8Array([4, 5])) }; },
  };
  const images = {
    async info() { return { format: "image/webp", width, height, fileSize: 2 }; },
    text(text: string, options: (typeof texts)[number]["options"]) { const t = { text, options }; texts.push(t); return t as unknown as ImageTransformer; },
    input() { return handle; },
  } as unknown as ImagesBinding;
  return { images, draws, texts };
}

it("draws one bottom-right brand wordmark (shadow + white pass) and emits a separate WebP", async () => {
  const { images, draws, texts } = fakeImages(768, 1024);
  const result = await watermarkPortrait(images, new Uint8Array([1, 2]).buffer);
  expect(texts.map((t) => t.text)).toEqual([WORDMARK, WORDMARK]);
  expect(texts.every((t) => t.options.font.url.includes("bricolagegrotesque"))).toBe(true);
  expect(texts.map((t) => t.options.color)).toEqual(["#000000", "#ffffff"]);
  const layout = watermarkLayout(768, 1024);
  expect(draws.map((d) => d.options)).toEqual([
    { right: layout.right - layout.shadowOffset, bottom: layout.bottom - layout.shadowOffset, opacity: 0.45 },
    { right: layout.right, bottom: layout.bottom, opacity: 0.92 },
  ]);
  for (const d of draws) { expect(d.options.left).toBeUndefined(); expect(d.options.top).toBeUndefined(); }
  expect(Array.from(new Uint8Array(result))).toEqual([4, 5]);
});

it("scales the wordmark to ~20% width with a ~3.5% margin, independent of aspect", () => {
  for (const [w, h] of [[768, 1024], [1024, 1024], [1536, 2048], [384, 512]]) {
    const { size, right, bottom } = watermarkLayout(w, h);
    const ratio = (size * 7.3) / w;
    expect(ratio).toBeGreaterThanOrEqual(0.18);
    expect(ratio).toBeLessThanOrEqual(0.22);
    expect(right).toBe(bottom);
    expect(right / w).toBeGreaterThanOrEqual(0.03);
    expect(right / w).toBeLessThanOrEqual(0.04);
  }
  expect(watermarkLayout(1536, 2048).size).toBe(2 * watermarkLayout(768, 1024).size);
});

it("rejects missing dimensions without returning the original", async () => {
  const { images } = fakeImages(0, 0);
  await expect(watermarkPortrait(images, new Uint8Array([1]).buffer)).rejects.toThrow("watermark_invalid_dimensions");
});
