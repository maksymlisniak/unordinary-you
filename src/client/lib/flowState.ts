import { useEffect, useRef, useState } from "react";
import { clearFlowDraft, readFlowDraft, type DraftFlow, type FlowDraft } from "./signInDraft";

/**
 * Shared addressing for the creation flows. Both use the same URL shape on their own page:
 *   /story    ?format=<format>&step=<step>[&result=<id>]   (`?view=library` redirects to /library)
 *   /portrait ?style=<slug>&step=<step>[&result=<id>]
 * Formats and styles are chosen on the landing page (`/`), so a flow URL without a valid selection returns there
 * (`/` for stories, `/#portrait` for portraits). A selection without `step` opens the step after it.
 * `step=result` needs `result=<id>`; without it the flow opens the last input step.
 */
export type Flow = "story" | "portrait";
export type FlowLocation = { selection?: string; step?: string; result?: string; view?: "library" };
const flows = { story: { path: "/story", param: "format" }, portrait: { path: "/portrait", param: "style" } } as const;

export function readFlowLocation(flow: Flow, search = typeof window === "undefined" ? "" : window.location.search): FlowLocation {
  const params = new URLSearchParams(search);
  const get = (name: string) => params.get(name) || undefined;
  return { selection: get(flows[flow].param), step: get("step"), result: get("result"), view: params.get("view") === "library" ? "library" : undefined };
}

export const landingHref = (flow: Flow) => flow === "story" ? "/" : "/#portrait";

export function flowHref(flow: Flow, { selection, step, result, view }: FlowLocation) {
  const params = new URLSearchParams();
  if (selection) params.set(flows[flow].param, selection);
  if (selection && step) params.set("step", step);
  if (selection && result) params.set("result", result);
  if (view) params.set("view", view);
  const query = params.toString();
  return query ? `${flows[flow].path}?${query}` : landingHref(flow);
}

/**
 * Keeps the URL in step with the flow's state. User navigation pushes a history entry; call the returned
 * `replaceNext` before a state change that should replace the entry instead (restoring, normalizing, results).
 * Browser back/forward calls `apply` with the location read from the URL.
 */
export function useFlowUrl(flow: Flow, location: FlowLocation, apply: (location: FlowLocation) => void) {
  const replace = useRef(true);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const href = flowHref(flow, location);
  useEffect(() => {
    const { pathname, search } = window.location;
    if (href !== pathname + search && !href.includes("#")) window.history[replace.current ? "replaceState" : "pushState"](null, "", href);
    replace.current = false;
  });
  useEffect(() => {
    const onPop = () => { replace.current = true; applyRef.current(readFlowLocation(flow)); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [flow]);
  const [replaceNext] = useState(() => () => { replace.current = true; });
  return replaceNext;
}

/**
 * The shared sign-in draft lifecycle: restore once on mount (unless the account changed), then clear the draft as
 * soon as the user is signed in and the restore has run. Flows also clear it after starting and on reset.
 */
export function useSignInDraft<V extends Record<string, unknown>>(flow: DraftFlow, { restore, isSignedIn, apply }: {
  restore: boolean; isSignedIn?: boolean; apply: (draft: FlowDraft<Partial<V>>) => void;
}) {
  const [loaded, setLoaded] = useState(!restore);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (!restore) return;
    let cancelled = false;
    void readFlowDraft<V>(flow).then(draft => { if (draft && !cancelled) applyRef.current(draft); })
      .catch(() => undefined).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [flow, restore]);
  useEffect(() => {
    if (isSignedIn && loaded) void clearFlowDraft(flow).catch(() => undefined);
  }, [flow, isSignedIn, loaded]);
}

/** Counts account switches: a new revision remounts the flow without restoring a draft saved for someone else. */
export function useAccountRevision(userId: string | null | undefined, isLoaded: boolean) {
  const [identity, setIdentity] = useState({ userId, revision: 0 });
  if (isLoaded && userId !== identity.userId) setIdentity({ userId, revision: identity.revision + (identity.userId ? 1 : 0) });
  return identity.revision;
}
