import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { storyFormats } from "../../../shared/story";
import { stepArtwork } from "../../lib/story-artwork";
import { StudioHeader } from "../StudioHeader";
import { BookScene, BookStep, bookFont, turnPage } from "./ChildrensBookStudio";
import { ComicScene, ComicStep, comicFont, panPage } from "./ComicStudio";
import { FilmScene, FilmStep, filmFont, rollFilm } from "./MotionStoryStudio";
import { steps, type StoryFlow } from "./flow";
import { useOpening } from "./opening";
import { Opening } from "./ResultParts";
import { usePreload, useStacked, useTurns } from "./motion";
import { photoTypes } from "./StepParts";

const studios = {
  childrensBook: { name: "book", Scene: BookScene, Step: BookStep, font: bookFont },
  comicBook: { name: "comic", Scene: ComicScene, Step: ComicStep, font: comicFont },
  motionStory: { name: "film", Scene: FilmScene, Step: FilmStep, font: filmFont },
};
const animate = { childrensBook: turnPage, comicBook: panPage, motionStory: rollFilm };

const doubleTap = 300;
/** A second tap of a double tap must never start a paid story: the create button stands where Continue was. */
const beforeSpending = 700;

/** The studio of the chosen format, at the step the flow is at. It shows and turns; the flow itself lives in StoryStudio. */
export function FormatStudio({ flow: current }: { flow: StoryFlow }) {
  const { format, step } = current;
  const stacked = useStacked(format);
  const { opened, ...flow } = useOpening(current, stacked);
  // An opened story is shown in its own mood, which may differ from the draft’s.
  const made = step === 5 ? flow.result?.mood : undefined;
  const mood = made && Object.hasOwn(storyFormats[format].moods, made) ? made : flow.mood;
  const stage = useRef<HTMLElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const art = (at: number) => stepArtwork({ format, step: at, moods: Object.keys(storyFormats[format].moods), mood, stacked });
  const { view, waiting, shownAt, finish } = useTurns({ format, step, artwork: art(step), animate, stage, stacked });
  // The same page for every format, until the story's own studio can come in whole.
  const opening = opened === false || (opened && view.step !== 5);
  usePreload([...art(view.step), ...view.step < 4 ? art(view.step + 1) : view.step === 4 ? art(5) : []]);

  useEffect(() => {
    if (!flow.moved()) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    stage.current?.querySelector<HTMLElement>(`[data-layer="${view.step}"] h1`)?.focus({ preventScroll: true });
  }, [view.format, view.step, opening]);

  // A tap during a turn ends the turn and counts for what is under the finger then.
  const tap = useRef<{ element?: HTMLElement | null; ignored?: boolean }>({});
  function press(event: PointerEvent) {
    tap.current = {};
    const age = performance.now() - shownAt.current;
    if (shownAt.current && age < (view.step === 4 && (event.target as Element).closest(".sw-next, .sw-signin") ? beforeSpending : doubleTap)) { tap.current = { ignored: true }; return; }
    if (view.from === undefined || !finish.current) return;
    finish.current();
    tap.current = { element: document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("button, a, input, textarea") };
  }
  function click(event: MouseEvent) {
    const { element, ignored } = tap.current;
    tap.current = {};
    if (event.detail === 0) return;
    if (ignored) { event.preventDefault(); event.stopPropagation(); return; }
    if (!element || element.contains(event.target as Node)) return;
    event.preventDefault(); event.stopPropagation();
    element.focus(); element.click();
  }

  const { name, Scene, Step, font } = studios[view.format];
  // While another format's pictures load, the shown one keeps a mood of its own.
  const looks = Object.keys(storyFormats[view.format].moods);
  const shownFlow = { ...flow, format: view.format, mood: looks.includes(mood) ? mood : looks[0] };
  const shown = view.from === undefined ? [view.step] : [view.from, view.step];
  const header = <StudioHeader label="Story progress" steps={steps} current={(opening ? step : view.step) - 1} disabled={flow.busy} isSignedIn={flow.isSignedIn} authLoading={flow.authLoading} account={flow.account} signIn={flow.signIn("Sign in")} onStep={!opening && view.step < 5 ? index => flow.go(index + 1) : undefined} />;
  if (opening) return <div className="story-world sw-opening">{header}<main><Opening /></main></div>;
  return <div className={`story-world sw-${name}`} data-opened={opened} data-stacked={stacked} data-turning={view.from !== undefined} aria-busy={waiting} onPointerDownCapture={press} onClickCapture={click}>
    <link rel="stylesheet" href={`https://fonts.googleapis.com/css2?family=${font}&display=swap`} />
    {header}
    <main ref={stage} className="sw-stage">
      <Scene stacked={stacked}>
        {shown.sort().map(at => <div key={`${view.format}-${at}`} className="sw-layer" data-layer={at} inert={at !== view.step} aria-hidden={at !== view.step || undefined}>
          <Step flow={shownFlow} step={at} stacked={stacked} choosePhoto={() => files.current?.click()} />
        </div>)}
      </Scene>
      {view.step === 4 && <input type="file" ref={files} hidden aria-label="Upload a reference photo" accept={photoTypes} disabled={flow.busy}
        onChange={event => { flow.selectPhoto(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />}
    </main>
  </div>;
}
