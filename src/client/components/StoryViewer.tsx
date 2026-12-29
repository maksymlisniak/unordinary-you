import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { balloonWidth, overlap, placeStrips, readFrames, type Line } from "./comic-strips";

type Page = { kind: "cover" } | { kind: "comic"; balloons: Line[] } | { kind: "book"; text: string };
type Manifest = { format: string; title: string; language: string; pages: Page[] };
type Turn = { from: number; forward: boolean };

/** Largest font size in cqw (2.8–4.6) whose wrapped lines, including the breaks between speakers, fit under the picture. The PDF renderer mirrors it. */
export function proseFit(text: string) {
  for (let tenths = 46; tenths > 28; tenths--) {
    const size = tenths / 10;
    const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length * size * .52 / 86)), 0);
    if (lines * size * 1.42 <= 43) return size;
  }
  return 2.8;
}

/** The balloon's tail. CSS aims it with `--at`: a wedge towards a visible speaker, a bolt for a hidden voice, and a wedge out over the picture's edge for a voice outside it. */
const Tail = ({ line }: { line: Line }) => line.outside
  ? <svg className="viewer-tail" viewBox="0 0 28 22" aria-hidden="true"><path d="M22 4L1 20.5L26 14L31 9L28 1Z" /><path d="M21 4L0 21L26.5 14" /></svg>
  : line.hidden ? <svg className="viewer-tail" viewBox="0 0 24 20" aria-hidden="true"><path d="M6 0L11 10L6 11L21 25L16 11L21 9L18 0" /></svg>
  : <i className="viewer-tail" aria-hidden="true" />;
/** Distance of the tail's target from the balloon's own edge of the strip, in percent of the strip's width. */
const tailAt = ({ at, side }: Line) => at === undefined ? undefined : Math.round((side === "left" ? at : 1 - at) * 100);
/** Drawn heads drift from the plan mostly towards the middle, so a wedge leans that way and its line still crosses the head. */
const lean = (line: Line) => { const at = tailAt(line); return at === undefined || line.hidden ? undefined : Math.sign(50 - at); };

type Art = { url: string; cut?: Awaited<ReturnType<typeof readFrames>> };

function Balloon({ line, balloons, style }: { line: Line; balloons: Line[]; style: CSSProperties }) {
  return <span dir="auto" style={{ ...style, maxWidth: `${balloonWidth(line, balloons)}%`, "--at": tailAt(line), "--lean": lean(line) } as CSSProperties}
    className={`viewer-balloon ${line.side}${line.outside ? " outside" : line.hidden ? " hidden-voice" : ""}${line.at === undefined ? "" : " aimed"}`}>{line.text}<Tail line={line} /></span>;
}

/** A comic page: strips cut out below their balloons, or the page as drawn with the balloons on top when its gutters aren't clear. */
function Comic({ art, alt, balloons }: { art: Art; alt: string; balloons: Line[] }) {
  if (!art.cut) return <><img src={art.url} alt={alt} />{balloons.map(line =>
    <Balloon key={`${line.panel}${line.side}`} line={line} balloons={balloons} style={{ top: `${(line.panel - 1) * 100 / 3 - .7}%` }} />)}</>;
  const { frames, ratio } = art.cut;
  return placeStrips(frames, balloons, ratio).map((strip, index) => {
    const frame = frames[index], width = strip.width / (frame.right - frame.left), height = width * ratio;
    return <div key={index} className="viewer-strip" style={{ left: `${strip.left}cqw`, top: `${strip.top}cqw`, width: `${strip.width}cqw`, height: `${strip.height}cqw`, "--unit": `${strip.width / 100}cqw` } as CSSProperties}>
      <div><img src={art.url} alt={index ? "" : alt} style={{ width: `${width}cqw`, height: `${height}cqw`, left: `${-frame.left * width}cqw`, top: `${-frame.top * height}cqw` }} /></div>
      {balloons.filter(line => line.panel === index + 1).map(line => <Balloon key={line.side} line={line} balloons={balloons} style={{ bottom: `calc(100% - ${overlap}cqw)` }} />)}
    </div>;
  });
}

function Sheet({ manifest, page, index, image }: { manifest: Manifest; page: Page; index: number; image?: Art }) {
  const alt = page.kind === "cover" ? `Cover of ${manifest.title}` : `${manifest.format === "comicBook" ? "Comic page" : "Illustration for page"} ${index}`;
  const missing = <span className="viewer-missing">Image unavailable</span>;
  const art = image ? <img src={image.url} alt={alt} /> : missing;
  if (page.kind === "cover") return <div className="viewer-sheet viewer-cover">{art}<div><b>Unordinary You</b><h3>{manifest.title}</h3></div></div>;
  return <div className={`viewer-sheet viewer-${page.kind}`}>
    {page.kind === "comic" ? <div className="viewer-comic">{image ? <Comic art={image} alt={alt} balloons={page.balloons} /> : missing}</div>
      : <>{art}<p dir="auto" style={{ "--prose-fit": `${proseFit(page.text)}cqw` } as CSSProperties}>{page.text}</p></>}
    <footer>Unordinary You</footer>
  </div>;
}

export function StoryViewer({ id, getToken }: { id: string; getToken: () => Promise<string | null> }) {
  const [manifest, setManifest] = useState<Manifest>();
  const [images, setImages] = useState<(Art | undefined)[]>([]);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const [turn, setTurn] = useState<Turn>();
  const touch = useRef<number>(undefined);
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    setManifest(undefined); setImages([]); setFailed(false); setIndex(0); setTurn(undefined);
    void (async () => {
      try {
        const token = await getToken();
        if (!token) throw new Error("Please sign in again.");
        const get = (path: string) => fetch(`/api/stories/${id}/${path}`, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        const response = await get("pages");
        if (!response.ok) throw new Error("Pages unavailable");
        const value = await response.json() as Manifest;
        if (controller.signal.aborted) return;
        setManifest(value);
        setImages(await Promise.all(value.pages.map(async (_, page) => {
          const file = await get(`pages/${page}`).catch(() => undefined);
          if (!file?.ok || controller.signal.aborted) return;
          const url = URL.createObjectURL(await file.blob());
          urls.push(url);
          return { url, cut: value.pages[page].kind === "comic" ? await readFrames(url) : undefined };
        })));
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => { controller.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [id, getToken]);

  useEffect(() => {
    if (!turn) return;
    const timer = setTimeout(() => setTurn(undefined), 700);
    return () => clearTimeout(timer);
  }, [turn]);

  if (failed) return <p className="studio-error" role="alert">The pages could not load. Download the PDF to read your story.</p>;
  if (!manifest) return <p>Loading pages…</p>;
  const total = manifest.pages.length;
  function go(step: number) {
    const target = index + step;
    if (target < 0 || target >= total) return;
    setTurn({ from: index, forward: step > 0 });
    setIndex(target);
    const edge = target === 0 ? prev.current : target === total - 1 ? next.current : null;
    if (edge && document.activeElement === edge) (step > 0 ? prev : next).current?.focus();
  }
  function key(event: KeyboardEvent) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); go(event.key === "ArrowRight" ? 1 : -1); }
  }
  const sheet = (page: number) => <Sheet manifest={manifest} page={manifest.pages[page]} index={page} image={images[page]} />;

  return <div className="story-viewer" lang={manifest.language} role="region" aria-roledescription="book" aria-label={manifest.title} tabIndex={0} onKeyDown={key}
    onTouchStart={event => { touch.current = event.touches[0]?.clientX; }}
    onTouchEnd={event => {
      const start = touch.current, end = event.changedTouches[0]?.clientX;
      touch.current = undefined;
      if (start !== undefined && end !== undefined && Math.abs(end - start) > 40) go(end < start ? 1 : -1);
    }}>
    <div className="viewer-stage">
      {turn && !turn.forward && <div className="viewer-page viewer-under" key={`under-${turn.from}-${index}`} aria-hidden="true">{sheet(turn.from)}</div>}
      <div className={`viewer-page${turn && !turn.forward ? " viewer-turn back" : ""}`} key={index} aria-roledescription="page"
        onAnimationEnd={turn && !turn.forward ? () => setTurn(undefined) : undefined}>{sheet(index)}</div>
      {turn?.forward && <div className="viewer-page viewer-turn forward" key={`turn-${turn.from}-${index}`} aria-hidden="true"
        onAnimationEnd={() => setTurn(undefined)}>{sheet(turn.from)}</div>}
    </div>
    <div className="viewer-controls" lang="en">
      <button ref={prev} type="button" aria-label="Previous page" disabled={index === 0} onClick={() => go(-1)}><ChevronLeft size={20} /></button>
      <p aria-live="polite" aria-atomic="true">{index === 0 ? "Cover" : `Page ${index}`} <span>· {index + 1} of {total}</span></p>
      <button ref={next} type="button" aria-label="Next page" disabled={index === total - 1} onClick={() => go(1)}><ChevronRight size={20} /></button>
    </div>
  </div>;
}
