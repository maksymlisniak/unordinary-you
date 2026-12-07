import type { ImagesBinding } from "@cloudflare/workers-types";

/** A pass-through adapter for lifecycle tests; transformation is tested separately. */
export function testImagesBinding(): ImagesBinding {
  return {
    input(stream: ReadableStream<Uint8Array>) {
      const handle = {
        transform() { return handle; },
        async output() { return { response: () => new Response(stream) }; },
      };
      return handle;
    },
  } as unknown as ImagesBinding;
}
