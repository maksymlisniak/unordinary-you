import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { StoryFormat } from "../../../shared/story";
import { loadArtwork } from "../../lib/story-artwork";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Starts an animation, or answers `undefined` when the visitor prefers no motion or the browser has none. */
export function play(element: Element | null | undefined, keyframes: PropertyIndexedKeyframes | Keyframe[], options: KeyframeAnimationOptions) {
  if (!element?.animate || calm()) return;
  return element.animate(keyframes, { fill: "both", easing: "cubic-bezier(.45,.05,.3,1)", ...options });
}

/** Whether the picture sits above the page instead of beside it. It never changes under a visitor who is typing: an opening keyboard only changes the height. */
export function useStacked(format: StoryFormat) {
  const measure = useCallback(() => {
    const ratio = window.innerWidth / Math.max(1, window.innerHeight - 100);
    return format === "motionStory" ? window.innerWidth < 1000 || ratio < 1.36 : window.innerWidth < 760 || ratio < 1.25;
  }, [format]);
  const [stacked, setStacked] = useState(measure);
  useLayoutEffect(() => {
    let width = window.innerWidth;
    const update = () => {
      const typing = document.activeElement?.matches("textarea, input:not([type=file])");
      if (typing && window.innerWidth === width) return;
      width = window.innerWidth;
      setStacked(measure());
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("focusout", update);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("focusout", update); };
  }, [measure]);
  return stacked;
}

export type Turn = { from: HTMLElement; to: HTMLElement; forward: boolean; stacked: boolean };
export type TurnAnimation = (turn: Turn) => (Animation | undefined)[];

/**
 * Follows the flow's step, one turn at a time. The next step opens only once its pictures are decoded; until then the current one stays.
 * Both are on the page during a turn, and `finish` ends it at once.
 */
export function useTurns({ format, step, artwork, animate, stage, stacked }: {
  format: StoryFormat; step: number; artwork: string[]; animate: Record<StoryFormat, TurnAnimation>; stage: RefObject<HTMLElement | null>; stacked: boolean;
}) {
  const [view, setView] = useState<{ format: StoryFormat; step: number; from?: number }>({ format, step });
  const running = useRef<() => void>(undefined);
  /** When the current step appeared, for telling a double tap from a decision. */
  const shownAt = useRef(0);
  const waiting = view.format !== format || view.step !== step;

  useLayoutEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    const show = () => {
      if (cancelled) return;
      shownAt.current = performance.now();
      setView(previous => ({ format, step, from: previous.format === format && !calm() ? previous.step : undefined }));
    };
    const loaded = loadArtwork(artwork);
    if (loaded) void loaded.then(show); else show();
    return () => { cancelled = true; };
  }, [format, step, view]);

  useLayoutEffect(() => {
    if (view.from === undefined) return;
    const layer = (at: number) => stage.current?.querySelector<HTMLElement>(`[data-layer="${at}"]`);
    const from = layer(view.from), to = layer(view.step);
    const settle = () => setView(previous => previous === view ? { format: view.format, step: view.step } : previous);
    const animations = from && to ? animate[view.format]({ from, to, forward: view.step > view.from, stacked }).filter(item => item !== undefined) : [];
    if (!animations.length) { settle(); return; }
    running.current = () => flushSync(settle);
    void Promise.all(animations.map(item => item.finished)).then(settle, () => undefined);
    // Animations stand still in a hidden tab; the step must not.
    const timer = setTimeout(settle, 1600);
    return () => { clearTimeout(timer); running.current = undefined; animations.forEach(item => item.cancel()); };
  }, [view]);

  return { view, waiting, shownAt, finish: running };
}

/** Preloads quietly after the current step has settled. */
export function usePreload(sources: string[]) {
  const key = sources.join();
  useEffect(() => {
    const timer = setTimeout(() => { void loadArtwork(key.split(",")); }, 250);
    return () => clearTimeout(timer);
  }, [key]);
}
