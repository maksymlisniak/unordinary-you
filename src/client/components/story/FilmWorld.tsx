import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { storyFormats } from "../../../shared/story";
import { sceneArtwork, scenes, worldArtwork } from "../../lib/story-artwork";
import { copy } from "./copy";
import type { StepProps, StoryFlow } from "./flow";
import { play, type TurnAnimation } from "./motion";
import { ChangingPicture, Fill } from "./Pictures";
import { Opened, ResultText, storyProgress } from "./ResultParts";
import { Foot, FormatSwitch, MoodChoices, Photo, PhotoNotes, PhotoSlot, StepForm, StepHeading, StoryField, ThemeChoices, ThemeField } from "./StepParts";

/** A small film studio: a projection screen and a script page. On a phone they share a wall. */
export const FilmScene = ({ stacked, children }: { stacked: boolean; children: ReactNode }) => stacked ? <>{children}</>
  : <div className="fm-room"><Fill src={worldArtwork("studio")} /><div className="fm-dark" />{children}</div>;

/** The film rolls one frame on and the script page changes. On a phone the whole frame rolls. */
export const rollFilm: TurnAnimation = ({ from, to, forward, stacked }) => {
  const way = forward ? 1 : -1, roll = { duration: 520, easing: "cubic-bezier(.7,0,.2,1)" };
  if (stacked) return [play(from, { transform: ["none", `translateY(${-100 * way}%)`] }, roll), play(to, { transform: [`translateY(${100 * way}%)`, "none"] }, roll)];
  const part = (layer: HTMLElement, name: string) => layer.querySelector(`.fm-${name}`);
  return [
    play(part(from, "reel"), { transform: ["none", `translateY(${-103 * way}%)`] }, roll), play(part(to, "reel"), { transform: [`translateY(${103 * way}%)`, "none"] }, roll),
    play(part(from, "script"), { opacity: [1, 0], transform: ["none", `translateY(${-26 * way}px)`] }, { duration: 200 }),
    play(part(to, "script"), { opacity: [0, 1], transform: [`translateY(${26 * way}px)`, "none"] }, { duration: 300, delay: 210 }),
  ];
};

const seconds = 12;
/** The bar under the picture: three shots, and either the length of the film so far or how much of it is made. */
function Timeline({ amount, clock }: { amount: number; clock?: boolean }) {
  const time = String(Math.round(amount * seconds)).padStart(2, "0");
  return <div className="fm-time" aria-hidden="true">
    {scenes.map((scene, index) => <i key={scene} style={{ "--done": Math.max(0, Math.min(1, amount * 3 - index)) } as CSSProperties} />)}
    {clock && <span>0:{time} / 0:{seconds}</span>}
  </div>;
}

/** While the film is made, its example shots play in turn. */
function useShot(playing: boolean) {
  const [shot, setShot] = useState(2);
  useEffect(() => {
    if (!playing || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setShot(value => value + 1), 4500);
    return () => clearInterval(timer);
  }, [playing]);
  return shot;
}

/** Where a photo will be: a test card with a person's outline. */
const TestCard = () => <svg className="sw-fill" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <path d="M-200 125H600M200-200V450" stroke="#5b4c3f" strokeWidth="1.5" /><g fill="none" stroke="#5b4c3f" strokeWidth="3"><circle cx="200" cy="125" r="104" /><circle cx="200" cy="125" r="94" /></g>
  <g fill="#5b4c3f"><path d="M200 66c20 0 33 15 33 36s-14 42-33 42-33-21-33-42 13-36 33-36Z" /><path d="M129 188c8-27 29-36 50-40 6 8 13 12 21 12s15-4 21-12c21 4 42 13 50 40-18 19-43 31-71 31s-53-12-71-31Z" /></g>
</svg>;

function Screen({ flow, step, stacked, choosePhoto }: StepProps) {
  const making = step === 5 && (flow.resultState === "active" || flow.resultState === "loading");
  const shot = useShot(making);
  const written = Math.max(0, copy[flow.format].marks.filter(mark => flow.count >= mark).length - 1);
  if (step === 1) return <ThemeChoices flow={flow} />;
  if (step === 2) return <MoodChoices flow={flow} listed={!stacked} />;
  if (step === 3) return <><ChangingPicture change="roll" order={written} src={sceneArtwork(flow.mood, scenes[written])} /><Timeline clock amount={Math.min(1, flow.count / 330)} /></>;
  if (step === 4) return <PhotoSlot flow={flow} choosePhoto={choosePhoto} className="fm-test" label={false}><TestCard /><Photo flow={flow} /></PhotoSlot>;
  if (flow.resultState === "ready" && flow.preview) return <Opened flow={flow} />;
  return <><ChangingPicture change="roll" order={shot} src={sceneArtwork(flow.mood, scenes[shot % 3])} />{making && <Timeline amount={storyProgress(flow) ?? 0} />}</>;
}

/** On a desktop the moods are listed on the script; the pictures on the screen can be pressed too, but are not announced twice. */
function MoodList({ flow }: { flow: StoryFlow }) {
  return <div className="fm-list" role="group" aria-label="Mood">{Object.entries(storyFormats[flow.format].moods).map(([id, label]) =>
    <button type="button" key={id} aria-pressed={flow.mood === id} onClick={() => flow.setMood(id)}>{label}</button>)}</div>;
}

export function FilmStep({ flow, step, stacked, choosePhoto }: StepProps) {
  const opened = step === 5 && flow.resultState === "ready" && flow.preview;
  return <div className={`fm-layer fm-s${step}${opened ? " fm-opened" : ""}`}>
    <div className="fm-screen"><div className="fm-reel"><Screen flow={flow} step={step} stacked={stacked} choosePhoto={choosePhoto} /></div><i className="fm-grain" /></div>
    <div className="fm-paper">{step === 5 ? <div className="fm-script"><ResultText flow={flow} /></div>
      : <StepForm flow={flow} step={step} className="fm-script">
        <StepHeading flow={flow} step={step} />
        {step === 1 && <><ThemeField flow={flow} /><FormatSwitch flow={flow} /></>}
        {step === 2 && !stacked && <MoodList flow={flow} />}
        {step === 3 && <StoryField flow={flow} />}
        {step === 4 && <div className="fm-photo"><button type="button" className="sw-link" disabled={flow.busy} onClick={choosePhoto}>{flow.photo ? "Change photo" : "Choose a photo"}</button><PhotoNotes flow={flow} /></div>}
        <Foot flow={flow} step={step} />
      </StepForm>}</div>
  </div>;
}
export const filmFont = "Courier+Prime";
