import type { ImagesBinding, ReadableStream as WorkerStream } from "@cloudflare/workers-types";

const BRAND_FONT = "https://fonts.gstatic.com/s/bricolagegrotesque/v9/3y9U6as8bTXq_nANBjzKo3IeZx8z6up5BeSl5jBNz_19PpbpMXuECpwUxJBOm_OJWiaaD30YfKfjZZoLvfzlyM0.ttf";

function imageStream(original: ArrayBuffer): WorkerStream<Uint8Array> {
  const body = new Response(original).body;
  if (!body) throw new Error("watermark_input_unavailable");
  return body as unknown as WorkerStream<Uint8Array>;
}

/** Produces a separate preview; never substitutes the unmarked original on failure. */
export async function watermarkPortrait(images: ImagesBinding, original: ArrayBuffer): Promise<ArrayBuffer> {
  const info = await images.info(imageStream(original));
  if (!("width" in info) || !info.width || !info.height) throw new Error("watermark_invalid_dimensions");
  const size = Math.max(12, Math.min(48, Math.round(info.width * 0.035)));
  let image = images.input(imageStream(original));
  for (const [x, y] of [[0.06, 0.18], [0.52, 0.18], [0.06, 0.48], [0.52, 0.48], [0.06, 0.78], [0.52, 0.78]]) {
    const watermark = images.text("Unordinary You", { font: { url: BRAND_FONT }, size, color: "#ffffff" });
    image = image.draw(watermark, { left: Math.round(info.width * x), top: Math.round(info.height * y), opacity: 0.28 });
  }
  const output = await image.output({ format: "image/webp", quality: 85 });
  const response = output.response();
  if (!response.ok) throw new Error("watermark_transform_failed");
  const result = await response.arrayBuffer();
  if (!result.byteLength) throw new Error("watermark_empty_result");
  return result;
}
