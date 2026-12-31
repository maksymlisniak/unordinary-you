import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { sceneArtwork, type Scene } from "../../lib/story-artwork";
import { play } from "./motion";

export const Fill = ({ src, className = "" }: { src: string; className?: string }) => <img className={`sw-fill ${className}`} src={src} alt="" draggable={false} />;

const changes = {
  /** Colour spreads over the old picture from its middle. */
  repaint: { enter: () => ({ clipPath: ["circle(0% at 58% 55%)", "circle(112% at 58% 55%)"] }), leave: undefined, options: { duration: 620, easing: "cubic-bezier(.45,0,.35,1)" } },
  /** The film moves one frame on, or back. */
  roll: {
    enter: (d: number) => ({ transform: [`translateY(${103 * d}%)`, "none"] }), leave: (d: number) => ({ transform: ["none", `translateY(${-103 * d}%)`] }),
    options: { duration: 520, easing: "cubic-bezier(.7,0,.2,1)" },
  },
};

/** One picture that changes to another in place. `order` tells which way a film rolls. A change during a change starts from the newest picture. */
export function ChangingPicture({ src, change, order = 0 }: { src: string; change: keyof typeof changes; order?: number }) {
  const [shown, setShown] = useState<{ src: string; order: number; old?: string; direction: number }>({ src, order, direction: 1 });
  const current = useRef<HTMLSpanElement>(null);
  const old = useRef<HTMLSpanElement>(null);
  if (shown.src !== src) setShown({ src, order, old: shown.src, direction: order < shown.order ? -1 : 1 });
  useLayoutEffect(() => {
    if (!shown.old) return;
    const { enter, leave, options } = changes[change];
    const settle = () => setShown(previous => previous === shown ? { ...shown, old: undefined } : previous);
    const animation = play(current.current, enter(shown.direction), options);
    if (!animation) { settle(); return; }
    const leaving = leave && play(old.current, leave(shown.direction), options);
    void animation.finished.then(settle, () => undefined);
    return () => { animation.cancel(); leaving?.cancel(); };
  }, [shown, change]);
  return <>
    {shown.old && <span key={shown.old} ref={old} className="sw-shot"><Fill src={shown.old} /></span>}
    <span key={shown.src} ref={current} className="sw-shot"><Fill src={shown.src} /></span>
  </>;
}

/** A drawing that gets its colour from left to right. `amount` runs from 0 to 1. */
export function InkedPicture({ mood, scene, amount, cut }: { mood: string; scene: Scene; amount: number; cut?: "page" }) {
  const comic = mood === "newsprint-pop" || mood === "ligne-claire";
  return <>
    <Fill src={sceneArtwork(mood, scene, comic ? "pencil" : cut)} className={comic ? "" : "sw-undrawn"} />
    <span className="sw-ink" style={{ "--ink": Math.max(0, Math.min(1, amount)) * 120 - 10 } as CSSProperties}><Fill src={sceneArtwork(mood, scene, cut)} /></span>
  </>;
}
