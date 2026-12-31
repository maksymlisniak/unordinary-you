import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type TouchEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useStoryPages } from "../../lib/useStoryPages";
import { proseFit, type Art, type Manifest } from "../StoryPages";
import { pagesFailed } from "../StoryViewer";
import type { StoryFlow } from "./flow";
import type { TurnAnimation } from "./motion";
import { ResultText } from "./ResultParts";

/** A picture of the story, printed on the paper like every other picture of the book. */
function Print({ art, alt, title, size }: { art?: Art; alt: string; title?: string; size?: string }) {
  return <div className="bk-print" style={{ "--size": size } as CSSProperties} data-cover={title !== undefined || undefined}>
    {art ? <span className="bk-picture"><img src={art.url} alt={alt} decoding="sync" draggable={false} /></span> : <span className="bk-missing">Image unavailable</span>}
    {title !== undefined && <h2 dir="auto">{title}</h2>}
  </div>;
}

/** The picture's height on a phone: the more words, the smaller, so the page and its buttons fit the screen. */
const besides = (text: string) => text.length < 150 ? "46svh" : text.length < 230 ? "38svh" : "31svh";

/**
 * The finished story is the book itself: its picture on the left page and its words on the right, turned like the steps before it.
 * It opens at the cover, beside which are the result's own words and actions. On a phone a page holds both.
 * `resting` is the picture shown until the story's own are here.
 */
export function BookReader({ flow, stacked, resting, turn }: { flow: StoryFlow; stacked: boolean; resting: ReactNode; turn: TurnAnimation }) {
  const { manifest, images, failed } = useStoryPages(flow.result!.id, flow.getToken);
  if (manifest && images.length) return <Spreads flow={flow} stacked={stacked} manifest={manifest} images={images} turn={turn} />;
  const note = failed ? <p className="sw-error" role="alert">{pagesFailed}</p> : <p role="status">Loading pages…</p>;
  return <>
    {!stacked && <div className="bk-left">{resting}</div>}
    <div className="bk-right"><div className="bk-page">{stacked && <div className="bk-band">{resting}</div>}<ResultText flow={flow}>{note}</ResultText></div></div>
  </>;
}

function Spreads({ flow, stacked, manifest, images, turn }: { flow: StoryFlow; stacked: boolean; manifest: Manifest; images: (Art | undefined)[]; turn: TurnAnimation }) {
  const [view, setView] = useState<{ page: number; from?: number }>({ page: 0 });
  const layers = useRef<Record<number, HTMLDivElement | null>>({});
  const focus = useRef<"next" | "back">(undefined);
  const touch = useRef<{ x: number; y: number }>(undefined);
  const last = manifest.pages.length - 1;

  // Kept loaded, so a page never turns up with its picture still missing.
  const loaded = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    loaded.current = images.flatMap(art => art ? [Object.assign(document.createElement("img"), { src: art.url })] : []);
  }, [images]);

  function open(page: number) {
    if (page < 0 || page > last || page === view.page) return;
    // A tap during a turn ends that turn first.
    if (view.from !== undefined) flushSync(() => setView({ page: view.page }));
    if (layers.current[view.page]?.contains(document.activeElement)) focus.current = page > view.page ? "next" : "back";
    if (stacked) window.scrollTo({ top: 0, behavior: "instant" });
    setView({ page, from: view.page });
  }
  useLayoutEffect(() => {
    if (view.from === undefined) return;
    const from = layers.current[view.from], to = layers.current[view.page];
    if (focus.current) {
      const buttons = to?.querySelectorAll<HTMLElement>(".bk-turn button");
      (focus.current === "back" ? buttons?.[0] : buttons?.[buttons.length - 1])?.focus({ preventScroll: true });
      focus.current = undefined;
    }
    const settle = () => setView(previous => previous === view ? { page: view.page } : previous);
    const animations = from && to ? turn({ from, to, forward: view.page > view.from, stacked }).filter(item => item !== undefined) : [];
    if (!animations.length) { settle(); return; }
    void Promise.all(animations.map(item => item.finished)).then(settle, () => undefined);
    // Animations stand still in a hidden tab; the page must not.
    const timer = setTimeout(settle, 1600);
    return () => { clearTimeout(timer); animations.forEach(item => item.cancel()); };
  }, [view]);

  // On the window, because Safari gives a clicked button no focus.
  useEffect(() => {
    function key(event: KeyboardEvent) {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault(); open(view.page + step);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function swipe(event: TouchEvent) {
    const start = touch.current, end = event.changedTouches[0];
    touch.current = undefined;
    if (!start || !end) return;
    const x = end.clientX - start.x, y = end.clientY - start.y;
    if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(y) * 1.5) open(view.page + (x < 0 ? 1 : -1));
  }

  const place = (page: number) => page === 0 ? "Cover" : `Page ${page} of ${last}`;
  const turns = (page: number) => page === 0
    ? last > 0 && <nav className="bk-turn" aria-label="Pages"><button type="button" onClick={() => open(1)}>Open the book <ArrowRight size={17} aria-hidden="true" /></button></nav>
    : <nav className="bk-turn" aria-label="Pages">
      <button type="button" aria-label="Previous page" onClick={() => open(page - 1)}><ArrowLeft size={17} aria-hidden="true" /> Previous</button>
      <span>{place(page)}</span>
      {page < last ? <button type="button" aria-label="Next page" onClick={() => open(page + 1)}>Next <ArrowRight size={17} aria-hidden="true" /></button>
        : <button type="button" onClick={() => open(0)}>To the cover</button>}
    </nav>;

  function spread(index: number) {
    const page = manifest.pages[index];
    const print = <Print art={images[index]} alt={index ? `Illustration for page ${index}` : `Cover of ${manifest.title}`} title={index ? undefined : manifest.title} size={page.kind === "book" ? besides(page.text) : undefined} />;
    return <>
      {!stacked && <div className="bk-left" lang={manifest.language}>{print}</div>}
      <div className="bk-right"><div className="bk-page">
        {index === 0 ? <><ResultText flow={flow}>{stacked && <>{print}{turns(0)}</>}</ResultText>{!stacked && turns(0)}</> : <>
          {stacked && print}
          {page.kind === "book" && <div className="bk-prose" lang={manifest.language}><p dir="auto" style={{ "--fit": proseFit(page.text) } as CSSProperties}>{page.text}</p></div>}
          {turns(index)}
        </>}
      </div></div>
    </>;
  }
  const shown = view.from === undefined ? [view.page] : [view.from, view.page].sort((a, b) => a - b);
  return <div className="bk-reader" role="region" aria-roledescription="book" aria-label={manifest.title}
    onTouchStart={event => { touch.current = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : undefined; }} onTouchEnd={swipe}>
    <p className="sr-only" aria-live="polite">{place(view.page)}</p>
    {shown.map(index => <div key={index} className="sw-layer" ref={element => { layers.current[index] = element; }} inert={index !== view.page} aria-hidden={index !== view.page || undefined}>{spread(index)}</div>)}
  </div>;
}
