/**
 * One short-lived, per-tab draft store shared by every creation flow, used only while navigating through sign-in.
 * Each flow keeps one draft: its step, its choices and an optional photo. IndexedDB holds the data; sessionStorage
 * holds only the per-tab pointer, so another tab never restores it. Drafts expire after 30 minutes.
 */
const DB_NAME = "unordinary-sign-in-drafts";
const STORE = "drafts";
const MAX_AGE_MS = 30 * 60 * 1000;

export type DraftFlow = "story" | "portrait" | "quiz";
export type FlowDraft<V> = { step: string; values: V; photo: File | null };
const draftKey = (flow: DraftFlow) => `sign-in-draft:${flow}`;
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

/** Save the flow's step, choices and photo right before sign-in opens. Replaces the tab's previous draft for that flow. */
export function saveFlowDraft<V extends Record<string, unknown>>(flow: DraftFlow, draft: FlowDraft<V>) {
  return saveDraft(draftKey(flow), draft);
}

/** Read without consuming: sign-in may still redirect the page. Values are unvalidated; each flow checks them. */
export async function readFlowDraft<V extends Record<string, unknown>>(flow: DraftFlow): Promise<FlowDraft<Partial<V>> | null> {
  const saved = await loadDraft<FlowDraft<V>>(draftKey(flow), false);
  if (!saved || typeof saved.step !== "string") return null;
  return { step: saved.step, values: (saved.values && typeof saved.values === "object" ? saved.values : {}) as Partial<V>, photo: restorePhoto(saved) };
}

export async function clearFlowDraft(flow: DraftFlow) {
  await loadDraft(draftKey(flow), true);
}

/** Quiz landing (gated experiment): the same store under its own flow key. */
export type SignInDraft = { mood: "calm" | "energy" | "mystery" | null; subject: "woman" | "man" | null; chosenSlug: string | null; photo: File | null };
export function saveSignInDraft({ photo, ...values }: SignInDraft) {
  return saveFlowDraft("quiz", { step: "style", values, photo });
}
export async function readSignInDraft(): Promise<SignInDraft | null> {
  const saved = await readFlowDraft<Omit<SignInDraft, "photo">>("quiz");
  if (!saved) return null;
  const { values } = saved;
  const mood = values.mood === "calm" || values.mood === "energy" || values.mood === "mystery" ? values.mood : null;
  const subject = values.subject === "woman" || values.subject === "man" ? values.subject : null;
  const chosenSlug = mood && typeof values.chosenSlug === "string" && /^[a-z0-9-]+$/.test(values.chosenSlug) ? values.chosenSlug : null;
  return { mood, subject, chosenSlug, photo: saved.photo };
}
export async function takeSignInDraft() {
  const draft = await readSignInDraft();
  await clearFlowDraft("quiz");
  return draft;
}
export const clearSignInDraft = () => clearFlowDraft("quiz");
