import type { ImagesBinding, ReadableStream as WorkerStream } from "@cloudflare/workers-types";

/** Bricolage Grotesque ExtraBold (wght 800, opsz 96) — the site's `font-display-zine` wordmark face. */
const BRAND_FONT = "https://fonts.gstatic.com/s/bricolagegrotesque/v10/3y9U6as8bTXq_nANBjzKo3IeZx8z6up5BeSl5jBNz_19PpZJMnuECpwUxJBOm_OJWiaaD30YfKfjZZoLvZvlyM0.ttf";
export const WORDMARK = "Unordinary You";
/** Rendered wordmark width in ems for this face (measured: ~7.3em). */
const WORDMARK_EM_WIDTH = 7.3;
/** Target wordmark width as a fraction of image width (~20%). */
const WORDMARK_WIDTH_RATIO = 0.2;
/** Margin from right and bottom edges as a fraction of image width. */
const MARGIN_RATIO = 0.035;

export interface WatermarkLayout { size: number; right: number; bottom: number; shadowOffset: number }

/** Relative layout so the single mark scales with any output size/aspect (e.g. 3:4 portraits). */
export function watermarkLayout(width: number, height: number): WatermarkLayout {
  const base = Math.min(width, height * 1.5);
  const size = Math.max(10, Math.round((base * WORDMARK_WIDTH_RATIO) / WORDMARK_EM_WIDTH));
  const margin = Math.round(base * MARGIN_RATIO);
  return { size, right: margin, bottom: margin, shadowOffset: Math.max(1, Math.round(size * 0.06)) };
}

function imageStream(original: ArrayBuffer): WorkerStream<Uint8Array> {
  const body = new Response(original).body;
  if (!body) throw new Error("watermark_input_unavailable");
  return body as unknown as WorkerStream<Uint8Array>;
}

/**
 * Produces a separate preview with one bottom-right brand wordmark: a soft dark shadow pass under a
 * near-opaque white pass, so it stays legible on both light and dark corners.
 * Never substitutes the unmarked original on failure.
 */
export async function watermarkPortrait(images: ImagesBinding, original: ArrayBuffer): Promise<ArrayBuffer> {
  const info = await images.info(imageStream(original));
  if (!("width" in info) || !info.width || !info.height) throw new Error("watermark_invalid_dimensions");
  const { size, right, bottom, shadowOffset } = watermarkLayout(info.width, info.height);
  const font = { url: BRAND_FONT };
  const shadow = images.text(WORDMARK, { font, size, color: "#000000" });
  const mark = images.text(WORDMARK, { font, size, color: "#ffffff" });
  const output = await images.input(imageStream(original))
    .draw(shadow, { right: right - shadowOffset, bottom: bottom - shadowOffset, opacity: 0.45 })
    .draw(mark, { right, bottom, opacity: 0.92 })
    .output({ format: "image/webp", quality: 85 });
  const response = output.response();
  if (!response.ok) throw new Error("watermark_transform_failed");
  const result = await response.arrayBuffer();
  if (!result.byteLength) throw new Error("watermark_empty_result");
  return result;
}
