import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ImagesBinding } from "@cloudflare/workers-types";
import { useTestDatabase } from "../../../test/database";
import { storyKey, type StoryBindings } from "../story/jobs";
import { getStoryThumbnail } from "../story/pages";
import { resizeToWebp } from "./thumbnail";

const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 7]);

/** Records what Images is asked for; `steps` replaces single steps to make them fail. */
function fakeImages(steps: { transform?: () => never; output?: () => Promise<{ response: () => Response }> } = {}) {
  const calls: unknown[] = [];
  const handle = {
    transform(options: unknown) { calls.push(options); steps.transform?.(); return handle; },
    async output(options: unknown) { calls.push(options); return steps.output?.() ?? { response: () => new Response(webp) }; },
  };
  const images = {
    input(stream: ReadableStream) { calls.push(new Response(stream).bytes()); return handle; },
  } as unknown as ImagesBinding;
  return { images, calls: () => Promise.all(calls) };
}
const failures = {
  "the transform throws": { steps: { transform() { throw new TypeError("private detail"); } }, log: { errorType: "TypeError", errorCode: "unexpected_error" } },
  "the output rejects": { steps: { async output() { throw new TypeError("private detail"); } }, log: { errorType: "TypeError", errorCode: "unexpected_error" } },
  "Images answers with an error": { steps: { output: async () => ({ response: () => new Response("error", { status: 500 }) }) }, log: { errorCode: "thumbnail_transform_failed" } },
  "the result is empty": { steps: { output: async () => ({ response: () => new Response(new Uint8Array()) }) }, log: { errorCode: "thumbnail_transform_failed" } },
};

describe("resizeToWebp", () => {
  const original = new Uint8Array([1, 2, 3]), size = { width: 100, quality: 55 };

  it("asks for the given width and quality and returns the WebP bytes", async () => {
    const { images, calls } = fakeImages();
    expect(await resizeToWebp(images, original, size)).toEqual(webp);
    expect(await calls()).toEqual([original, { width: 100, fit: "scale-down" }, { format: "image/webp", quality: 55 }]);
  });

  it("returns nothing for an error answer or an empty result, and passes an exception on", async () => {
    const resize = (name: keyof typeof failures) => resizeToWebp(fakeImages(failures[name].steps).images, original, size);
    expect(await resize("Images answers with an error")).toBeUndefined();
    expect(await resize("the result is empty")).toBeUndefined();
    await expect(resize("the transform throws")).rejects.toThrow(TypeError);
    await expect(resize("the output rejects")).rejects.toThrow(TypeError);
  });
});

describe("story thumbnails", () => {
  const test = useTestDatabase();
  const id = "00000000-0000-4000-8000-000000000001";
  const cover = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
  let errors: ReturnType<typeof spyOn<Console, "error">>;
  beforeEach(async () => {
    errors = spyOn(console, "error").mockImplementation(() => {});
    await test.database.prepare(`INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at)
      VALUES (?,'owner','comicBook','newsprint-pop','ready',4,0,0,0)`).bind(id).run();
  });
  afterEach(() => { errors.mockRestore(); });
  const thumbnail = (images: ImagesBinding) => getStoryThumbnail({
    DB: test.database, IMAGES: images,
    STORIES: { get: async (key: string) => key === storyKey(id, "cover") ? new Response(cover) : null },
  } as unknown as StoryBindings, "owner", id);

  it("are the cover as WebP, at most 240 px wide and never enlarged", async () => {
    const { images, calls } = fakeImages();
    expect(await thumbnail(images)).toEqual({ body: webp, type: "image/webp" });
    expect(await calls()).toEqual([cover, { width: 640, fit: "scale-down" }, { format: "image/webp", quality: 80 }]);
    expect(errors).not.toHaveBeenCalled();
  });

  for (const [name, { steps, log }] of Object.entries(failures)) it(`are the original cover, with a log, when ${name}`, async () => {
    expect(await thumbnail(fakeImages(steps).images)).toEqual({ body: cover, type: "image/png" });
    expect(errors.mock.calls).toEqual([[{ event: "story_thumbnail_fallback", jobId: id, ...log }]]);
  });
});
