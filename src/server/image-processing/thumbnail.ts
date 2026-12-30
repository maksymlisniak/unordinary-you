import type { ImagesBinding, ReadableStream as WorkerStream } from "@cloudflare/workers-types";

/** Never upscales. Returns undefined when Images answers with an error or an empty image. */
export async function resizeToWebp(images: ImagesBinding, bytes: Uint8Array<ArrayBuffer>, { width, quality }: { width: number; quality: number }) {
  const body = new Response(bytes).body as unknown as WorkerStream<Uint8Array>;
  const result = await images.input(body).transform({ width, fit: "scale-down" }).output({ format: "image/webp", quality });
  const response = result.response();
  const image = response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
  return image?.byteLength ? image : undefined;
}
