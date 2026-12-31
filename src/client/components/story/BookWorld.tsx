import { useState, type CSSProperties, type ReactNode } from "react";
import { sceneArtwork, storyThemes, themeArtwork, worldArtwork } from "../../lib/story-artwork";
import type { StepProps, StoryFlow } from "./flow";
import { play, type TurnAnimation } from "./motion";
import { ChangingPicture, Fill, InkedPicture } from "./Pictures";
import { Reader } from "./Reader";
import { ResultText, storyProgress } from "./ResultParts";
import { Foot, MoodChoices, Photo, PhotoNotes, PhotoSlot, StepForm, StepHeading, StoryField, ThemeChoices, ThemeField } from "./StepParts";

/** The open book on a felt table, or on a phone one page of it. */
export const BookScene = ({ stacked, children }: { stacked: boolean; children: ReactNode }) => stacked ? <>{children}</>
  : <div className="bk-table"><Fill src={worldArtwork("book")} className="bk-book" /><div className="bk-spread">{children}</div></div>;

/**
 * Desktop: one sheet turns about the spine. Its front is the right page of the earlier step and its back the picture of the later one; they turn together, each hidden while it faces away.
 * Phone: the page is drawn aside from the next one lying under it.
 */
export const turnPage: TurnAnimation = ({ from, to, forward, stacked }) => {
  if (stacked) {
    const [top, under] = forward ? [from, to] : [to, from];
    const way = (keyframes: string[]) => ({ transform: forward ? keyframes : [...keyframes].reverse() });
    top.dataset.turning = "top"; under.dataset.turning = "under";
    const options = { duration: 460 };
    return [play(top, way(["none", "translateX(calc(-100% - 36px))"]), options), play(under, way(["translateX(16%)", "none"]), options)].map(clearing(top, under));
  }
  const half = (layer: HTMLElement, side: string) => layer.querySelector<HTMLElement>(`.bk-${side}`)!;
  const front = half(forward ? from : to, "right"), back = half(forward ? to : from, "left");
  const under = [half(forward ? to : from, "right"), half(forward ? from : to, "left")];
  front.dataset.turning = back.dataset.turning = "top";
  under.forEach(item => { item.dataset.turning = "under"; });
  const options = { duration: 950 };
  // Upright, half-way through, the sheet shows its other side.
  const side = (start: string, end: string, seenFirst: boolean) => {
    const frames = [{ transform: start, opacity: seenFirst ? 1 : 0 }, { opacity: seenFirst ? 1 : 0, offset: .5 }, { opacity: seenFirst ? 0 : 1, offset: .5 }, { transform: end, opacity: seenFirst ? 0 : 1 }];
    return forward ? frames : frames.reverse();
  };
  return [play(front, side("rotateY(0deg)", "rotateY(-180deg)", true), options), play(back, side("rotateY(180deg)", "rotateY(0deg)", false), options)].map(clearing(front, back, ...under));
};
/** Takes the turning marks off when an animation ends, however it ends. */
const clearing = (...elements: HTMLElement[]) => (animation: Animation | undefined) => {
  const clear = () => elements.forEach(element => { delete element.dataset.turning; });
  if (animation) void animation.finished.then(clear, clear); else clear();
  return animation;
};

/** The valley glows as the story grows, and on the tall page its lanterns light up one by one. */
function Lights({ flow, stacked }: { flow: StoryFlow; stacked: boolean }) {
  return <span className="bk-lights" style={{ "--glow": Math.min(1, flow.count / 400) } as CSSProperties}>
    {!stacked && [[43, 25], [69, 31], [55, 16], [78, 20]].map(([left, top], index) => <i key={left} data-on={flow.count > 60 + index * 90} style={{ left: `${left}%`, top: `${top}%` }} />)}
  </span>;
}

/** The book's title page: the chosen theme, set like a title. */
function TitlePage({ flow }: { flow: StoryFlow }) {
  const chosen = storyThemes.find(({ label }) => label === flow.theme);
  // The visitor's own words keep the last picture they chose, or the first.
  const [last, setLast] = useState(chosen?.id ?? storyThemes[2].id);
  if (chosen && chosen.id !== last) setLast(chosen.id);
  return <div className="bk-title"><span className="bk-picture"><ChangingPicture change="repaint" src={themeArtwork(flow.format, last)} /></span><p>{flow.theme.trim() || "Your story"}</p></div>;
}

function Picture({ flow, step, stacked }: Pick<StepProps, "flow" | "step" | "stacked">) {
  const cut = stacked ? undefined : "page";
  if (step === 1) return <TitlePage flow={flow} />;
  if (step === 5) {
    const progress = storyProgress(flow);
    return <span className="bk-picture">{flow.resultState === "active"
      ? <InkedPicture mood={flow.mood} scene="voyage" cut={cut} amount={progress ?? 0} /> : <Fill src={sceneArtwork(flow.mood, "voyage", cut)} />}</span>;
  }
  return <span className="bk-picture">
    {step === 2 ? <ChangingPicture change="repaint" src={sceneArtwork(flow.mood, "door", cut)} /> : <Fill src={sceneArtwork(flow.mood, step === 3 ? "valley" : "voyage", cut)} />}
    {step === 3 && <Lights flow={flow} stacked={stacked} />}
  </span>;
}

/** The cleared table with the finished book. Made just now, it takes the place of the open book gently; opened later, it is simply there. */
function Finished({ flow, children }: { flow: StoryFlow; children: ReactNode }) {
  const [justMade] = useState(flow.resultState === "ready");
  return <div className="bk-finished" data-just-made={justMade || undefined}><Fill src={worldArtwork("table")} /><ResultText flow={flow} />{children}</div>;
}

export function BookStep({ flow, step, stacked, choosePhoto }: StepProps) {
  // A finished book is a book of its own: it lies on the table in place of the one it was made in. On a phone it lies on the page.
  if (step === 5 && (flow.resultState === "loading" || flow.resultState === "ready")) {
    const reader = <Reader flow={flow} drawing={sceneArtwork("garden-watercolor", "voyage", "page")} />;
    return stacked ? <div className="bk-right"><div className="bk-page"><ResultText flow={flow}>{reader}</ResultText></div></div>
      : <Finished flow={flow}>{reader}</Finished>;
  }
  // Beside the page on a desktop; on a phone inside it, and only where the page has no picture of its own.
  const inside = stacked && (step === 3 || step === 5) ? <div className="bk-band"><Picture flow={flow} step={step} stacked /></div> : null;
  return <>
    {!stacked && <div className="bk-left"><Picture flow={flow} step={step} stacked={false} /></div>}
    <div className="bk-right">{step === 5 ? <div className="bk-page">{inside}<ResultText flow={flow} /></div>
      : <StepForm flow={flow} step={step} className="bk-page">
        <StepHeading flow={flow} step={step} />
        {inside}
        {step === 1 && <><ThemeField flow={flow} /><ThemeChoices flow={flow} /></>}
        {step === 2 && <MoodChoices flow={flow} />}
        {step === 3 && <StoryField flow={flow} />}
        {step === 4 && <div className="bk-hero">
          <PhotoSlot flow={flow} choosePhoto={choosePhoto} className="bk-portrait">
            <span><span className="bk-picture"><Photo flow={flow} /><img className="bk-sketch" src={worldArtwork("sketch")} alt="" /></span><i /><i /></span>
          </PhotoSlot>
          <PhotoNotes flow={flow} />
        </div>}
        <Foot flow={flow} step={step} />
      </StepForm>}</div>
  </>;
}
export const bookFont = "Literata:opsz,wght@7..72,400;7..72,500";
