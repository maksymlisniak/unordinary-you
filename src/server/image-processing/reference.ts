import type { ImagesBinding, ReadableStream as WorkerStream } from "@cloudflare/workers-types";

export type ReferenceImageOptions = {
  format: "image/jpeg" | "image/png" | "image/webp";
  maxWidth: number;
  maxHeight: number;
  quality: number;
};

/** Preserve the complete photo and never upscale; the returned bytes match contentType. */
export async function prepareReferenceImage(images: ImagesBinding, input: ArrayBuffer, options: ReferenceImageOptions) {
  if (!images) throw new Error("images_binding_not_configured");
  const body = new Response(input).body;
  if (!body) throw new Error("reference_input_unavailable");
  const transformed = await images.input(body as unknown as WorkerStream<Uint8Array>)
    .transform({ width: options.maxWidth, height: options.maxHeight, fit: "scale-down", background: "#ffffff" })
    .output({ format: options.format, quality: options.quality, anim: false });
  const response = transformed.response();
  if (!response.ok) throw new Error("reference_transform_failed");
  const image = await response.arrayBuffer();
  if (!image.byteLength) throw new Error("reference_transform_empty");
  return { image, contentType: options.format };
}
