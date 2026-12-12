import type { StoryFormat } from "../../shared/story";

/** A short-lived, per-tab draft used only while navigating through sign-in. */
const DB_NAME = "unordinary-sign-in-drafts";
const STORE = "drafts";
const TAB_KEY = "portrait-sign-in-draft";
const STORY_KEY = "story-sign-in-draft";
const MAX_AGE_MS = 30 * 60 * 1000;

export type SignInDraft = {
  mood: "calm" | "energy" | "mystery" | null;
  subject: "woman" | "man" | null;
  chosenSlug: string | null;
  photo: File | null;
};
export type StorySignInDraft = { format: StoryFormat; mood: string; theme: string; story: string; photo: File | null; step?: number; moodStep?: true };
type StoredDraft<T> = T & { photo: Blob | null; photoName: string | null; photoModified: number; savedAt: number };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error("draft_storage_blocked"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("draft_storage_aborted"));
  });
}

function purgeExpired(store: IDBObjectStore) {
  const cursor = store.openCursor();
  cursor.onsuccess = () => {
    const item = cursor.result;
    if (!item) return;
    const draft = item.value as { savedAt?: number };
    if (typeof draft.savedAt !== "number" || draft.savedAt <= Date.now() - MAX_AGE_MS) item.delete();
    item.continue();
  };
}

async function saveDraft<T extends { photo: File | null }>(key: string, draft: T): Promise<void> {
  const previousId = window.sessionStorage.getItem(key);
  const tabId = crypto.randomUUID();
  // Write the marker first so a failed sessionStorage write cannot strand the photo.
  window.sessionStorage.setItem(key, tabId);
  let db: IDBDatabase | undefined;
  try {
    db = await openDatabase();
    const tx = db.transaction(STORE, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE);
    purgeExpired(store);
    if (previousId) store.delete(previousId);
    const { photo, ...selection } = draft;
    store.put({ ...selection, photo, photoName: photo?.name ?? null, photoModified: photo?.lastModified ?? 0, savedAt: Date.now() }, tabId);
    await done;
    window.setTimeout(() => {
      if (window.sessionStorage.getItem(key) === tabId) void loadDraft(key, true).catch(() => {});
    }, MAX_AGE_MS);
  } catch (error) {
    if (previousId) window.sessionStorage.setItem(key, previousId);
    else window.sessionStorage.removeItem(key);
    throw error;
  } finally { db?.close(); }
}

/** Read a draft without consuming it while sign-in may still redirect the page. */
async function loadDraft<T>(key: string, consume: boolean): Promise<StoredDraft<T> | null> {
  const tabId = window.sessionStorage.getItem(key);
  if (!tabId) return null;
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE);
    const request = store.get(tabId);
    if (consume) store.delete(tabId);
    purgeExpired(store);
    await done;
    const saved = request.result as StoredDraft<T> | undefined;
    const expired = !saved || typeof saved.savedAt !== "number" || saved.savedAt <= Date.now() - MAX_AGE_MS;
    if ((consume || expired) && window.sessionStorage.getItem(key) === tabId) window.sessionStorage.removeItem(key);
    return expired ? null : saved;
  } finally { db.close(); }
}

function restorePhoto(saved: StoredDraft<unknown>) {
  return saved.photo && saved.photoName && ["image/png", "image/jpeg", "image/webp"].includes(saved.photo.type) && saved.photo.size > 0 && saved.photo.size <= 15 * 1024 * 1024
    ? new File([saved.photo], saved.photoName, { type: saved.photo.type, lastModified: saved.photoModified }) : null;
}

export function saveSignInDraft(draft: SignInDraft) {
  return saveDraft(TAB_KEY, draft);
}

async function loadSignInDraft(consume: boolean): Promise<SignInDraft | null> {
  const saved = await loadDraft<Omit<SignInDraft, "photo">>(TAB_KEY, consume);
  if (!saved) return null;
  const mood = saved.mood === "calm" || saved.mood === "energy" || saved.mood === "mystery" ? saved.mood : null;
  const subject = saved.subject === "woman" || saved.subject === "man" ? saved.subject : null;
  const chosenSlug = mood && typeof saved.chosenSlug === "string" && /^[a-z0-9-]+$/.test(saved.chosenSlug) ? saved.chosenSlug : null;
  return { mood, subject, chosenSlug, photo: restorePhoto(saved) };
}

export function saveStorySignInDraft(draft: StorySignInDraft) {
  return saveDraft(STORY_KEY, draft);
}

export async function readStorySignInDraft(): Promise<StorySignInDraft | null> {
  const saved = await loadDraft<Omit<StorySignInDraft, "photo">>(STORY_KEY, false);
  if (!saved) return null;
  const { format, mood, theme, story, step, moodStep } = saved;
  return { format, mood, theme, story, step, moodStep, photo: restorePhoto(saved) };
}

export async function clearStorySignInDraft() {
  await loadDraft(STORY_KEY, true);
}

export async function readSignInDraft(): Promise<SignInDraft | null> {
  return loadSignInDraft(false);
}

export async function takeSignInDraft(): Promise<SignInDraft | null> {
  return loadSignInDraft(true);
}

export async function clearSignInDraft(): Promise<void> {
  await takeSignInDraft();
}
