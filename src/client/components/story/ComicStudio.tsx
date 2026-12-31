import type { ReactNode } from "react";
import { sceneArtwork, scenes, studioArtwork } from "../../lib/story-artwork";
import { copy } from "./copy";
import type { StepProps, StoryFlow } from "./flow";
import { play, type TurnAnimation } from "./motion";
import { Reader } from "./Reader";
import { Fill, InkedPicture } from "./Pictures";
import { ResultText, storyProgress } from "./ResultParts";
import { Foot, MoodChoices, Photo, PhotoNotes, PhotoSlot, StepForm, StepHeading, StoryField, ThemeChoices, ThemeField } from "./StepParts";

/** Reduces a photo to a few flat inks, so it looks printed into its panel. */
const PrintFilter = () => <svg width="0" height="0" className="absolute" aria-hidden="true"><filter id="cm-print" colorInterpolationFilters="sRGB">
  <feGaussianBlur stdDeviation=".7" />
  <feComponentTransfer><feFuncR type="gamma" exponent=".8" /><feFuncG type="gamma" exponent=".85" /><feFuncB type="gamma" exponent=".85" /></feComponentTransfer>
  <feComponentTransfer><feFuncR type="discrete" tableValues=".07 .27 .48 .68 .86 .98" /><feFuncG type="discrete" tableValues=".06 .24 .45 .66 .84 .95" /><feFuncB type="discrete" tableValues=".13 .3 .46 .62 .77 .86" /></feComponentTransfer>
</filter></svg>;

export const ComicScene = ({ children }: { children: ReactNode }) => <><PrintFilter />{children}</>;

/** The page pans to the next row of panels, which land one after another. */
export const panPage: TurnAnimation = ({ from, to, forward }) => {
  const way = forward ? 1 : -1, options = { duration: 700, easing: "cubic-bezier(.65,0,.15,1)" };
  const panels = [...to.querySelectorAll(".cm-panel, .cm-talk, .sw-choice")].map((panel, index) => play(panel,
    [{ transform: `translateX(${90 * way}px) scale(.93)` }, { transform: "none" }], { duration: 480, delay: 200 + index * 80, fill: "backwards", easing: "cubic-bezier(.2,1.3,.4,1)" }));
  return [play(from, { transform: ["none", `translateX(${-100 * way}%)`] }, options), play(to, { transform: [`translateX(${100 * way}%)`, "none"] }, options), ...panels];
};

const Panel = ({ name, children }: { name: string; children: ReactNode }) => <div className={`cm-panel cm-${name}`}><span className="cm-in">{children}</span></div>;

/** Colour follows the writing, panel by panel. */
function inked({ format, count }: StoryFlow, panel: number) {
  const marks = [0, ...copy[format].marks];
  return (count - marks[panel]) / (marks[panel + 1] - marks[panel]);
}

const names = ["one", "two", "three"];
function Panels({ flow, amount }: { flow: StoryFlow; amount: (panel: number) => number }) {
  return <>{scenes.map((scene, index) => <Panel key={scene} name={names[index]}><InkedPicture mood={flow.mood} scene={scene} amount={amount(index)} /></Panel>)}</>;
}

/** The balloon's tail: towards the first panel, which is beside it or above it. */
const Tail = ({ stacked }: { stacked: boolean }) => stacked
  ? <svg viewBox="0 0 46 47" aria-hidden="true"><path d="M14 46C14 30 10 16 2 6C20 14 34 28 38 46" /></svg>
  : <svg viewBox="0 0 90 62" aria-hidden="true"><path d="M89 8C60 14 30 14 4 6C26 28 58 40 89 46" /></svg>;

export function ComicStep({ flow, step, stacked, choosePhoto }: StepProps) {
  if (step === 5) {
    const opened = flow.resultState === "ready";
    const progress = storyProgress(flow) ?? 0;
    const made = flow.resultState === "active" ? progress * 3 : 3;
    return <div key={opened ? "opened" : "making"} className={`cm-sheet cm-s5 ${opened ? "cm-opened" : ""}`}>
      <ResultText flow={flow}>{stacked && opened && <Reader flow={flow} drawing={sceneArtwork("newsprint-pop", "voyage", "pencil")} />}</ResultText>
      {opened ? !stacked && <Reader flow={flow} drawing={sceneArtwork("newsprint-pop", "voyage", "pencil")} /> : <Panels flow={flow} amount={index => made - index} />}
    </div>;
  }
  return <StepForm flow={flow} step={step} className={`cm-sheet cm-s${step}`}>
    <StepHeading flow={flow} step={step} />
    {step === 1 && <><ThemeField flow={flow} /><ThemeChoices flow={flow} /></>}
    {step === 2 && <MoodChoices flow={flow} />}
    {step === 3 && <><div className="cm-talk"><Tail stacked={stacked} /><StoryField flow={flow} /></div><Panels flow={flow} amount={index => inked(flow, index)} /></>}
    {step === 4 && <>
      <PhotoSlot flow={flow} choosePhoto={choosePhoto} className="cm-panel cm-hero"><span className="cm-in"><Fill src={studioArtwork("hero-pencil")} /><span className="cm-print"><Photo flow={flow} /></span></span></PhotoSlot>
      <Panel name="next"><Fill src={sceneArtwork(flow.mood, "voyage")} /></Panel>
      <PhotoNotes flow={flow} />
    </>}
    <Foot flow={flow} step={step} />
  </StepForm>;
}
export const comicFont = "Comic+Neue:wght@700";
