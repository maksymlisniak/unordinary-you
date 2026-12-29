import { storyFormats, storyLength, storyPhotoLimit, storyPhotoTypes, storyThemeLimit, type StoryFormat } from "../../shared/story";
import { errorFields, logFailure, requestJobId } from "../log";
import { StoryError } from "./log";
import { snapshotPrompts } from "./registry";
import { loadPromptRegistry } from "../prompts/registry";
import { nudgeStory, storyKey, type StoryBindings } from "./jobs";
import { credits } from "../credits";
import { generationCostsFromEnv } from "../credits/config";
import { prepareReferenceImage } from "../image-processing/reference";
import { createProviders } from "../providers";
import { requiredModels, stages, type StoryInput } from "./pipeline";
import { DEFAULT_PAGE_SIZE, toPage, type PageQuery } from "../pagination";

type StoryRequest = { story?: unknown; format?: unknown; mood?: unknown; id?: unknown; theme?: unknown; photo?: unknown } | null;

export async function createStory(env: StoryBindings, user: string, input: StoryRequest) {
  if (!env.DB || !env.STORIES || !env.GENERATION_QUEUE
    || !env.STORY_RENDERER_URL || !env.STORY_RENDERER_TOKEN || !requiredModels(input?.format).every(model => createProviders(env).isConfigured(model))) {
    logFailure("story_create_unavailable", { jobId: requestJobId(input?.id), errorCode: "not_configured" });
    return { body: { error: "Story generation is unavailable." }, status: 503 as const };
  }
  if (!input || typeof input.story !== "string" || typeof input.format !== "string"
    || !Object.hasOwn(storyFormats, input.format) || typeof input.mood !== "string"
    || typeof input.id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(input.id)) {
    return { body: { error: "Invalid story request." }, status: 400 as const };
  }
  if (input.theme != null && (typeof input.theme !== "string" || storyLength(input.theme) > storyThemeLimit)) {
    return { body: { error: "The theme is too long." }, status: 400 as const };
  }
  const photo = input.photo;
  if (photo != null && (!(photo instanceof File) || !storyPhotoTypes.includes(photo.type) || !photo.size || photo.size > storyPhotoLimit)) {
    return { body: { error: "Choose a JPG, PNG, or WebP photo up to 8 MB." }, status: 400 as const };
  }
  const format = input.format as StoryFormat;
  const { min, max, moods } = storyFormats[format];
  // Browsers send multipart line breaks as CRLF; count and store them as LF, like the form does.
  const story = input.story.replace(/\r\n?/g, "\n").trim();
  if (storyLength(story) < min || storyLength(story) > max || !Object.hasOwn(moods, input.mood)) {
    return { body: { error: `Choose a mood and enter ${min}–${max} characters.` }, status: 400 as const };
  }
  const id = input.id;
  const findRequest = () => env.DB.prepare("SELECT id,status,format,mood FROM story_jobs WHERE id=? AND user_id=?")
    .bind(id, user).first<{ id: string; status: string; format: string; mood: string }>();
  const findConflict = () => env.DB.prepare(`SELECT id FROM story_jobs WHERE id=? OR
    (user_id=? AND status IN ('uploading','pending','submitting','processing'))
    UNION ALL SELECT generation_id FROM credit_reservations WHERE generation_id=? LIMIT 1`)
    .bind(id, user, `story:${id}`).first();
  let existing = await findRequest();
  if (!existing && await findConflict()) {
    // Another attempt at this request can create the row between the two reads.
    existing = await findRequest();
    if (!existing) return { body: { error: "An active story or duplicate request already exists." }, status: 409 as const };
  }
  if (existing && (existing.format !== format || existing.mood !== input.mood)) {
    return { body: { error: "Story request already exists." }, status: 409 as const };
  }
  if (existing && existing.status !== "uploading") return { body: { id: existing.id }, status: 202 as const };
  const queueUploadedStory = async () => {
    const queued = await env.DB.prepare("UPDATE story_jobs SET status='pending', due_at=? WHERE id=? AND user_id=? AND status='uploading'")
      .bind(Date.now(), id, user).run();
    if (!queued.meta.changes) {
      const current = await findRequest();
      if (!current || current.status === "failed") {
        return { body: { error: "The upload expired. Go back and start a new request." }, status: 409 as const };
      }
    }
    await nudgeStory(env, id);
    return { body: { id }, status: 202 as const };
  };
  if (existing && await env.STORIES.head(storyKey(id, "input"))) return queueUploadedStory();
  let registry;
  try {
    const url = new URL(env.STORY_RENDERER_URL);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new StoryError("Renderer requires TLS");
    registry = snapshotPrompts(await loadPromptRegistry(env.STORIES), format, input.mood);
  }
  catch (error) {
    logFailure("story_create_unavailable", { jobId: id, ...errorFields(error) });
    return { body: { error: "Story generation is unavailable." }, status: 503 as const };
  }
  const snapshot: StoryInput = { story, registry };
  if (typeof input.theme === "string" && input.theme.trim()) snapshot.theme = input.theme.trim();
  if (photo instanceof File) {
    if (!env.IMAGES) {
      logFailure("story_create_unavailable", { jobId: id, errorCode: "images_binding_not_configured" });
      return { body: { error: "Photo uploads are temporarily unavailable." }, status: 503 as const };
    }
    try {
      const prepared = await prepareReferenceImage(env.IMAGES, await photo.arrayBuffer(), {
        format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82,
      });
      if (prepared.image.byteLength > 1_500_000) throw new StoryError("Reference photo is too large");
      snapshot.photo = `data:${prepared.contentType};base64,${new Uint8Array(prepared.image).toBase64()}`;
    } catch (error) {
      logFailure("story_photo_failed", { jobId: id, ...errorFields(error) });
      return { body: { error: "We couldn’t read that photo. Try a different image." }, status: 422 as const };
    }
  }
  if (!existing) {
    const timestamp = Date.now();
    const created = await credits(env.DB, env.MONTHLY_CREDITS).reserveForStory(
      user, id, timestamp, generationCostsFromEnv(env)[format],
      reservationId => env.DB.prepare(`INSERT INTO story_jobs (id,user_id,format,mood,status,stage,attempts,due_at,created_at,theme,story_preview,has_photo)
        SELECT ?,?,?,?,'uploading',0,0,?,?,?,?,? WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM credit_reservations WHERE generation_id=? AND user_id=? AND status='reserved')`)
        .bind(id, user, format, input.mood, timestamp + 180_000, timestamp, snapshot.theme ?? null,
          storyPreview(story), snapshot.photo ? 1 : 0, reservationId, user),
    );
    if (!created) {
      const match = await findRequest();
      if (match?.format === format && match.mood === input.mood) {
        if (match.status !== "uploading") return { body: { id: match.id }, status: 202 as const };
      } else if (match || await findConflict()) {
        return { body: { error: "An active story or duplicate request already exists." }, status: 409 as const };
      } else {
        return { body: { error: "insufficient_credits" }, status: 402 as const };
      }
    }
  }
  await env.STORIES.put(storyKey(id, "input"), JSON.stringify(snapshot), { onlyIf: { etagDoesNotMatch: "*" } });
  return queueUploadedStory();
}

/** The first 300 characters (by code point) of the story, kept in D1 so the list never reads R2. */
export const storyPreview = (story: string) => { const chars = [...story.trim()]; return chars.length > 300 ? `${chars.slice(0, 300).join("").trimEnd()}…` : chars.join(""); };

export async function listStories(env: StoryBindings, user: string, page: PageQuery = { limit: DEFAULT_PAGE_SIZE }) {
  if (!env.DB) logFailure("story_list_unavailable", { errorCode: "not_configured" });
  const after = page.cursor ? " AND (created_at < ? OR (created_at = ? AND id < ?))" : "";
  const binds: (string | number)[] = page.cursor ? [user, page.cursor.createdAt, page.cursor.createdAt, page.cursor.id, page.limit + 1] : [user, page.limit + 1];
  const rows = await env.DB?.prepare(`SELECT id,format,mood,status,stage,created_at AS createdAt,theme,story_preview AS storyPreview,has_photo AS hasPhoto FROM story_jobs WHERE user_id=?${after} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(...binds).all<{ id: string; format: StoryFormat; mood: string; status: string; stage: number; createdAt: number; theme: string | null; storyPreview: string | null; hasPhoto: number | null }>();
  const { items, nextCursor } = toPage(rows?.results ?? [], page.limit);
  return { jobs: items.map(({ hasPhoto, ...job }) => ({ ...job, hasPhoto: hasPhoto === null ? null : Boolean(hasPhoto), total: stages[job.format].length })), nextCursor };
}

export async function getStoryFile(env: StoryBindings, user: string, id: string) {
  const job = await env.DB?.prepare("SELECT format FROM story_jobs WHERE id=? AND user_id=? AND status='ready'")
    .bind(id, user).first<{ format: StoryFormat }>();
  if (!job) return;
  const file = await env.STORIES?.get(storyKey(id, "export"));
  if (!file) return void logFailure("story_artifact_missing", { jobId: id, artifact: "export" });
  return { body: await file.arrayBuffer(), type: job.format === "motionStory" ? "video/mp4" : "application/pdf" };
}
