import { useEffect, useState } from "react";
import { storyActive, type StoryJob } from "../components/CreationCard";

const pollEvery = 5000;

/** Reads `path` with the session token while enabled, again every few seconds until `handle` answers false. */
function usePolling(getToken: () => Promise<string | null>, enabled: boolean, path: string, handle: (response: Response, active: () => boolean) => Promise<boolean>) {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let again = true;
      try {
        const token = await getToken();
        if (!token || controller.signal.aborted) return;
        const response = await fetch(path, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        again = await handle(response, () => !controller.signal.aborted);
      } catch { /* The next poll can recover. */ }
      finally { if (again && !controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, pollEvery); }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [getToken, enabled, path]);
}

/**
 * The signed-in user's stories, polled, and the one that is open. The list holds only the newest page, so an open story
 * that is not in it is read by its id. `opening` lasts until the server has answered: a failed request is retried and never
 * reported as a missing story.
 */
export function useStoryJobs({ getToken, isSignedIn, target }: { getToken: () => Promise<string | null>; isSignedIn?: boolean; target?: StoryJob }) {
  const [jobs, setJobs] = useState<StoryJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [single, setSingle] = useState<{ id: string; job?: StoryJob }>();
  const targetId = target?.id;
  const listed = targetId ? jobs.find(job => job.id === targetId) : undefined;
  const answer = targetId && single?.id === targetId ? single : undefined;

  usePolling(getToken, Boolean(isSignedIn), "/api/stories", async (response, active) => {
    if (response.ok) {
      const value = await response.json() as { jobs: StoryJob[] };
      if (active()) { setJobs(value.jobs); setLoaded(true); }
    }
    return true;
  });
  usePolling(getToken, Boolean(isSignedIn && loaded && targetId && !listed), `/api/stories/${encodeURIComponent(targetId ?? "")}`, async (response, active) => {
    if (response.status === 404) { if (active()) setSingle({ id: targetId! }); return false; }
    if (!response.ok) return true;
    const { job } = await response.json() as { job: StoryJob };
    if (active()) setSingle({ id: targetId!, job });
    return storyActive(job);
  });

  const known = listed ?? answer?.job;
  const missing = Boolean(target && loaded && !listed && answer && !answer.job);
  return {
    jobs,
    /** The open story as the server knows it, or as it was opened while the answer is on its way. */
    result: target && !missing ? known ?? target : undefined,
    opening: Boolean(target && !known && !missing),
    missing,
    /** Shows a story that was just started, before the next poll. */
    add: (job: StoryJob) => setJobs(previous => previous.some(item => item.id === job.id) ? previous : [job, ...previous]),
  };
}
