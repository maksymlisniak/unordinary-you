import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

type Page = { kind: "cover" } | { kind: "comic"; balloons: { panel: number; side: "left" | "right"; text: string }[] } | { kind: "book"; text: string };
type Manifest = { format: string; title: string; language: string; pages: Page[] };
type Turn = { from: number; forward: boolean };

function Sheet({ manifest, page, index, image }: { manifest: Manifest; page: Page; index: number; image?: string }) {
  const art = image ? <img src={image} alt={page.kind === "cover" ? `Cover of ${manifest.title}` : `${manifest.format === "comicBook" ? "Comic page" : "Illustration for page"} ${index}`} /> : <span className="viewer-missing">Image unavailable</span>;
  if (page.kind === "cover") return <div className="viewer-sheet viewer-cover">{art}<div><b>Unordinary You</b><h3>{manifest.title}</h3></div></div>;
  return <div className={`viewer-sheet viewer-${page.kind}`}>
    {page.kind === "comic" ? <div className="viewer-comic">{art}{page.balloons.map(line =>
      <span key={`${line.panel}${line.side}`} dir="auto" className={`viewer-balloon ${line.side}`} style={{ top: `${(line.panel - 1) * 100 / 3 + 2}%` }}>{line.text}</span>)}</div>
      : <>{art}<p dir="auto">{page.text}</p></>}
    <footer>Unordinary You</footer>
  </div>;
}

export function StoryViewer({ id, getToken }: { id: string; getToken: () => Promise<string | null> }) {
  const [manifest, setManifest] = useState<Manifest>();
  const [images, setImages] = useState<(string | undefined)[]>([]);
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
          return url;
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
      <div className="viewer-page" key={index} aria-roledescription="page">{sheet(index)}</div>
      {turn && <div className={`viewer-page viewer-turn ${turn.forward ? "forward" : "back"}`} key={`turn-${turn.from}-${index}`} aria-hidden="true"
        onAnimationEnd={() => setTurn(undefined)}>{sheet(turn.from)}</div>}
    </div>
    <div className="viewer-controls" lang="en">
      <button ref={prev} type="button" aria-label="Previous page" disabled={index === 0} onClick={() => go(-1)}><ChevronLeft size={20} /></button>
      <p aria-live="polite" aria-atomic="true">{index === 0 ? "Cover" : `Page ${index}`} <span>· {index + 1} of {total}</span></p>
      <button ref={next} type="button" aria-label="Next page" disabled={index === total - 1} onClick={() => go(1)}><ChevronRight size={20} /></button>
    </div>
  </div>;
}
