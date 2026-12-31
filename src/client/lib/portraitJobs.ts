/**
 * The portrait flow remembers its job per tab, so it can resume after a reload:
 * `portrait-job:<user>:style:<style id>`, or `portrait-job:<user>` for jobs saved by older versions.
 */
const PREFIX = "portrait-job:";
export const portraitJobKey = (userId: string) => `${PREFIX}${userId}`;

/** Forgets these jobs, so opening the portrait flow for their style starts at the photo step instead of reopening them. */
export function forgetPortraitJobs(ids: readonly string[]) {
  try {
    const storage = window.sessionStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)!);
    for (const key of keys) if (key.startsWith(PREFIX) && ids.includes(storage.getItem(key)!)) storage.removeItem(key);
  } catch { /* Storage can be blocked; the flow then has nothing to resume either. */ }
}
