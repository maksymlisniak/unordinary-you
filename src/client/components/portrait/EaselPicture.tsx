import { useEffect, useId, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { portraitStyles, type PortraitStyleSlug } from "../../../shared/portrait";
import { usePencilSketch } from "../../lib/pencilSketch";
import { EaselDoodle } from "./EaselDoodle";

/** The size of the easel's canvas in the room picture; every layer uses it. */
const W = 371, H = 530;
/** One long zigzag stroke from the top to the bottom; drawing it uncovers a layer like a hand at work. */
const stroke = (() => {
  let path = "M-30 20";
  for (let i = 0, y = 66; y < 666; i++, y += 46) path += i % 2 ? `L-30 ${y}` : `L400 ${y - 70}`;
  return path;
})();
const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Settles with `work`, or after `limit`: nothing decorative may keep a finished portrait back. */
const atMost = (limit: number, work: Promise<unknown> | undefined) => Promise.race([Promise.resolve(work).then(() => {}, () => {}), new Promise<void>(resolve => setTimeout(resolve, limit))]);

/** Draws the stroke. */
function draw(path: SVGPathElement | null, duration: number) {
  if (!path || typeof path.animate !== "function" || reducedMotion()) return { animation: null, done: Promise.resolve() };
  const animation = path.animate({ strokeDashoffset: [1, 0] }, { duration, easing: "cubic-bezier(.45,.1,.55,.9)", fill: "both" });
  return { animation, done: atMost(duration + 1500, animation.finished) };
}

/** Where a portrait goes on the canvas: it covers it, moved to keep the wordmark near its right edge in view with a margin. */
function cover({ width, height }: { width: number; height: number }) {
  const scale = Math.max(W / width, H / height);
  const w = width * scale, h = height * scale;
  return { x: (W - w) * .75, y: (H - h) / 2, width: w, height: h };
}

/** `rest` shows the photo, if any, without controls; otherwise the blank canvas of the room picture. */
export type EaselView = "photo" | "making" | "result" | "opening" | "rest";
type Props = {
  view: EaselView; style: PortraitStyleSlug;
  /** The person's own photo, when it is on this device and belongs to what is shown. */
  photo: string | null; portrait: string | null;
  dragging?: boolean; onAdd?: () => void; onRemove?: () => void; onRevealed: () => void;
};

/** What stands on the easel: the example of a style, the photo, its pencil sketch while the portrait is made, and the portrait. */
export function EaselPicture({ view, style, photo, portrait, dragging, onAdd, onRemove, onRevealed }: Props) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const example = portraitStyles.find(item => item.slug === style)!;
  const making = view === "making";
  // Without the photo (after a reload) the example of the style is sketched instead, and stays labelled as an example.
  const sketch = usePencilSketch(making ? photo ?? example.image : photo);
  const sketchStroke = useRef<SVGPathElement>(null), portraitStroke = useRef<SVGPathElement>(null);
  const sketching = useRef<ReturnType<typeof draw>>(undefined);
  const [resting, setResting] = useState(false);
  const [revealing, setRevealing] = useState<{ width: number; height: number } | null>(null);
  // A portrait that was opened comes in over the face being drawn meanwhile.
  const [opened, setOpened] = useState<"drawing" | "coming">();
  if (view === "opening" ? opened !== "drawing" : view !== "result" && opened) setOpened(view === "opening" ? "drawing" : undefined);
  const revealed = useRef(onRevealed);
  revealed.current = onRevealed;

  useEffect(() => {
    if (!making || sketch === undefined) return;
    if (sketch === null) { setResting(true); return () => setResting(false); }
    let cancelled = false;
    const current = draw(sketchStroke.current, 4200);
    sketching.current = current;
    void current.done.then(() => { if (!cancelled) setResting(true); });
    return () => { cancelled = true; current.animation?.cancel(); sketching.current = undefined; setResting(false); };
  }, [making, sketch]);

  useEffect(() => {
    if (!making || !portrait) return;
    let cancelled = false, uncover: ReturnType<typeof draw> | undefined;
    void (async () => {
      const image = document.createElement("img");
      image.src = portrait;
      await atMost(3000, image.decode?.()); // An undecodable picture is still handed over; the page then offers the download.
      sketching.current?.animation?.updatePlaybackRate(2.5);
      await sketching.current?.done;
      if (cancelled) return;
      setRevealing({ width: image.naturalWidth || 3, height: image.naturalHeight || 4 });
      uncover = draw(portraitStroke.current, 1700);
      await uncover.done;
    })().catch(() => {}).then(() => { if (!cancelled) revealed.current(); }); // The drawing is a flourish: whatever happens to it, the portrait is shown.
    return () => { cancelled = true; uncover?.animation?.cancel(); setRevealing(null); };
  }, [making, portrait]);

  const showsExample = (view === "photo" || making) && !photo;
  return <div className="scene-canvas" data-view={view} data-over={dragging || undefined}>
    {showsExample && portraitStyles.map(item => <img key={item.slug} className="scene-example" data-shown={item.slug === style || undefined} src={item.image} alt={item.slug === style && !making ? `Example of a ${item.name} portrait` : ""} draggable={false} />)}
    {photo && view !== "result" && <img className="scene-photo" src={photo} alt={making ? "" : "Your uploaded reference portrait"} draggable={false} />}
    {making && <svg className="scene-drawing" data-resting={resting || undefined} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Your portrait is being drawn on the easel">
      <defs>
        {(["sketch", "portrait"] as const).map(layer => <mask key={layer} id={`${id}${layer}`} maskUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
          <path ref={layer === "sketch" ? sketchStroke : portraitStroke} className="scene-stroke" pathLength="1" d={stroke} />
        </mask>)}
      </defs>
      {sketch && <g className="scene-sketch" mask={`url(#${id}sketch)`}><image href={sketch} width={W} height={H} preserveAspectRatio="none" /></g>}
      {portrait && <g mask={`url(#${id}portrait)`}><image href={portrait} {...cover(revealing ?? { width: 3, height: 4 })} preserveAspectRatio="none" /></g>}
    </svg>}
    {making && resting && !revealing && <span className="scene-sheen" />}
    {view === "opening" && <span className="sr-only" role="img" aria-label="Loading your portrait" />}
    {(view === "opening" || opened) && <EaselDoodle />}
    {view === "result" && portrait && <img className="scene-portrait" src={portrait} data-opened={opened}
      onLoad={() => setOpened(value => value && "coming")} onError={() => setOpened(undefined)} onAnimationEnd={() => setOpened(undefined)} alt="Your generated portrait with an Unordinary You watermark" />}
    {showsExample && !revealing && <span className="scene-example-label">Example</span>}
    {view === "photo" && <button type="button" className="scene-drop" data-photo={photo ? "" : undefined} onClick={onAdd}><span><Upload aria-hidden="true" strokeWidth={2.4} />{photo ? "Change photo" : "Add your photo"}</span></button>}
    {view === "photo" && photo && onRemove && <button type="button" className="scene-remove" onClick={onRemove} aria-label="Remove photo"><i><X size={17} strokeWidth={2.4} aria-hidden="true" /></i></button>}
  </div>;
}
