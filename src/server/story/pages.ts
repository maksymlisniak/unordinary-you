import type { StoryFormat } from "../../shared/story";
import { storyKey, type StoryBindings } from "./jobs";
import { errorFields, logFailure } from "../log";
import type { Plan } from "./pipeline";

export type StoryPage = { kind: "cover" } | { kind: "comic"; balloons: { panel: number; side: "left" | "right"; text: string; at?: number; hidden?: true; outside?: true }[] } | { kind: "book"; text: string };
export type StoryManifest = { format: StoryFormat; title: string; language: string; pages: StoryPage[] };

const bookFormats = ["comicBook", "childrensBook"];
async function readyBook(env: StoryBindings, user: string, id: string) {
  const job = await env.DB?.prepare("SELECT format FROM story_jobs WHERE id=? AND user_id=? AND status='ready'")
    .bind(id, user).first<{ format: StoryFormat }>();
  return job && bookFormats.includes(job.format) ? job.format : undefined;
}

/** Only reader-facing text leaves the plan; visual, visualIdentity, cover and music are private prompt material. */
export async function getStoryPages(env: StoryBindings, user: string, id: string): Promise<StoryManifest | undefined> {
  const format = await readyBook(env, user, id);
  if (!format) return;
  const file = await env.STORIES?.get(storyKey(id, "plan"));
  if (!file) return void logFailure("story_artifact_missing", { jobId: id, artifact: "plan" });
  const plan = JSON.parse(await file.text()) as Plan;
  const pages: StoryPage[] = [{ kind: "cover" }, ...plan.scenes.map((scene): StoryPage => format === "comicBook"
    ? { kind: "comic", balloons: (scene.lettering ?? []).map(({ panel, side, text, at, voice }) => ({ panel, side: side === "right" ? "right" : "left", text, ...(typeof at === "number" ? { at } : {}), ...(voice ? { [voice]: true } : {}) })) }
    : { kind: "book", text: String(scene.text ?? "") })];
  return { format, title: String(plan.title), language: String(plan.language), pages };
}

const imageType = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png"
  : bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg"
  : bytes[0] === 0x52 && bytes[8] === 0x57 && bytes[9] === 0x45 ? "image/webp" : undefined;

/** Reads one entry from the renderer's frames.zip (stored or deflated) without unpacking the rest. */
export async function zipEntry(archive: ArrayBuffer, name: string) {
  const view = new DataView(archive);
  let end = archive.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return;
  const total = view.getUint16(end + 10, true);
  const decoder = new TextDecoder();
  for (let at = view.getUint32(end + 16, true), i = 0; i < total && at + 46 <= archive.byteLength; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) return;
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), length = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const entry = decoder.decode(new Uint8Array(archive, at + 46, length));
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (entry !== name) continue;
    if (view.getUint32(local, true) !== 0x04034b50) return;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + size > archive.byteLength) return;
    const data = new Uint8Array(archive, start, size);
    if (method === 0) return data;
    if (method !== 8) return;
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
}

export async function getStoryPage(env: StoryBindings, user: string, id: string, index: number) {
  const format = await readyBook(env, user, id);
  if (!format || !Number.isInteger(index) || index < 0 || index > (format === "comicBook" ? 2 : 4)) return;
  const name = index === 0 ? "cover" : format === "comicBook" ? `page-${index}` : "split";
  const file = await env.STORIES?.get(storyKey(id, name));
  if (!file) return void logFailure("story_artifact_missing", { jobId: id, artifact: name });
  const bytes = name === "split" ? await zipEntry(await file.arrayBuffer(), `frame-${index - 1}.png`) : new Uint8Array(await file.arrayBuffer());
  const type = bytes && imageType(bytes);
  if (!type) return void logFailure("story_artifact_invalid", { jobId: id, artifact: name });
  return { body: bytes, type };
}

const THUMBNAIL_WIDTH = 240;

/**
 * A small image for My creations, ready stories only: the cover of a book or comic, or the first frame of a motion story.
 * Resized to WebP through the Images binding when available; otherwise the original image is returned.
 */
export async function getStoryThumbnail(env: StoryBindings, user: string, id: string) {
  const job = await env.DB?.prepare("SELECT format FROM story_jobs WHERE id=? AND user_id=? AND status='ready'")
    .bind(id, user).first<{ format: StoryFormat }>();
  if (!job) return;
  const motion = job.format === "motionStory";
  const artifact = motion ? "split" : "cover";
  const file = await env.STORIES?.get(storyKey(id, artifact));
  if (!file) return void logFailure("story_artifact_missing", { jobId: id, artifact });
  const bytes = motion ? await zipEntry(await file.arrayBuffer(), "frame-0.png") : new Uint8Array(await file.arrayBuffer());
  const type = bytes && imageType(bytes);
  if (!bytes || !type) return void logFailure("story_artifact_invalid", { jobId: id, artifact });
  if (env.IMAGES) {
    try {
      const body = new Response(bytes).body as unknown as Parameters<typeof env.IMAGES.input>[0];
      const result = await env.IMAGES.input(body).transform({ width: THUMBNAIL_WIDTH, fit: "scale-down" }).output({ format: "image/webp", quality: 80 });
      const response = result.response();
      const image = response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
      if (image?.byteLength) return { body: image, type: "image/webp" };
      logFailure("story_thumbnail_fallback", { jobId: id, errorCode: "thumbnail_transform_failed" });
    } catch (error) { logFailure("story_thumbnail_fallback", { jobId: id, ...errorFields(error) }); } // the original is served below
  }
  return { body: bytes, type };
}
