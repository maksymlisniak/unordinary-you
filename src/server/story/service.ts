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
import { storyRepository, storyReservationId } from "./repository";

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
  const { id, mood } = input;
  const findRequest = () => storyRepository(env.DB).findRequest(id, user);
  const reservationId = storyReservationId(id);
  // Also a reservation without a story: its story was deleted, and an ID is charged only once.
  const findConflict = async () => await storyRepository(env.DB).hasConflict(id, user) || await credits(env.DB).hasReservation(reservationId);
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
    if (!await storyRepository(env.DB).queueUploaded(id, user, Date.now())) {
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
    const repo = storyRepository(env.DB);
    const created = await credits(env.DB, env.MONTHLY_CREDITS).reserveWith({
      userId: user, reservationId, amount: generationCostsFromEnv(env)[format], timestamp,
      guard: repo.noConflictCondition(id, user),
      statement: repo.insertStatement({
        id, userId: user, format, mood, status: "uploading", stage: 0, attempts: 0, providerId: null, leaseId: null,
        dueAt: timestamp + 180_000, createdAt: timestamp, theme: snapshot.theme ?? null,
        storyPreview: storyPreview(story), hasPhoto: Boolean(snapshot.photo),
      }, reservationId),
    });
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

const withTotal = <T extends { format: StoryFormat }>(job: T) => ({ ...job, total: stages[job.format].length });

export async function listStories(env: StoryBindings, user: string, page: PageQuery = { limit: DEFAULT_PAGE_SIZE }) {
  if (!env.DB) logFailure("story_list_unavailable", { errorCode: "not_configured" });
  const rows = env.DB ? await storyRepository(env.DB).listPage(user, page) : [];
  const { items, nextCursor } = toPage(rows, page.limit);
  return { jobs: items.map(withTotal), nextCursor };
}

/** One of the user's own stories, also when it is older than the listed page. */
export async function getStory(env: StoryBindings, user: string, id: string) {
  const job = await storyRepository(env.DB).owned(id, user);
  return job && withTotal(job);
}

export async function getStoryFile(env: StoryBindings, user: string, id: string) {
  const format = env.DB && await storyRepository(env.DB).readyFormat(id, user);
  if (!format) return;
  const file = await env.STORIES?.get(storyKey(id, "export"));
  if (!file) return void logFailure("story_artifact_missing", { jobId: id, artifact: "export" });
  return { body: await file.arrayBuffer(), type: format === "motionStory" ? "video/mp4" : "application/pdf" };
}
