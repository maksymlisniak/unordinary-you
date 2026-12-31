import { useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { storyFormats, storyLength, storyPhotoTypes, storyThemeLimit, type StoryFormat } from "../../../shared/story";
import { sceneArtwork, storyThemes, themeArtwork } from "../../lib/story-artwork";
import { copy, startLine } from "./copy";
import { steps, type StepProps, type StoryFlow } from "./flow";
import { Fill } from "./Pictures";

/** Every input step is a form, so Enter and the browser's own validation order keep working. */
export function StepForm({ flow, step, className, children }: { flow: StoryFlow; step: number; className?: string; children: ReactNode }) {
  function submit(event: FormEvent) {
    if (step === 4) { flow.create(event); return; }
    event.preventDefault();
    if (step === 1 ? flow.themeValid : step === 3 ? flow.storyValid : true) flow.go(step + 1);
  }
  return <form className={className} onSubmit={submit} aria-label={steps[step - 1]}>{children}</form>;
}

const headings = ["", "What’s the theme?", "Choose a visual mood", "Tell your story"];
export function StepHeading({ flow, step }: { flow: StoryFlow; step: number }) {
  const { mood, story, photo } = copy[flow.format];
  const lead = ["", "", mood, story, photo[1]][step];
  return <div className="sw-head"><h1 tabIndex={-1}>{step === 4 ? photo[0] : headings[step]}</h1>{lead && <p>{lead}</p>}</div>;
}

export function FormatSwitch({ flow }: { flow: StoryFlow }) {
  return <div className="sw-formats" role="group" aria-label="Format">
    {(Object.keys(storyFormats) as StoryFormat[]).map(key =>
      <button type="button" key={key} aria-pressed={flow.format === key} onClick={() => flow.selectFormat(key)}>{storyFormats[key].label}</button>)}
  </div>;
}

export function ThemeField({ flow }: { flow: StoryFlow }) {
  return <div className="sw-theme-field">
    <label htmlFor="story-theme">Start with a short idea <span>(optional)</span></label>
    <input id="story-theme" autoComplete="off" placeholder="A secret door in the city" value={flow.theme} onInput={event => flow.setTheme(event.currentTarget.value)} />
    {storyLength(flow.theme) > storyThemeLimit && <p className="sw-error" role="alert">Keep the theme under 120 characters.</p>}
  </div>;
}

export function ThemeChoices({ flow }: { flow: StoryFlow }) {
  return <div className="sw-themes" role="group" aria-label="Theme ideas">
    {storyThemes.map(({ id, label }) => <button type="button" key={id} className="sw-choice" aria-pressed={flow.theme === label} onClick={() => flow.setTheme(label)}>
      <span className="sw-choice-picture"><Fill src={themeArtwork(flow.format, id)} /></span><b>{label}</b>
    </button>)}
  </div>;
}

/** `listed`: the same choice is offered in words elsewhere, so the pictures are for the pointer only. */
export function MoodChoices({ flow, listed }: { flow: StoryFlow; listed?: boolean }) {
  return <div className="sw-moods" role="group" aria-label="Mood" aria-hidden={listed}>
    {Object.entries(storyFormats[flow.format].moods).map(([id, label]) => <button type="button" key={id} tabIndex={listed ? -1 : undefined} className="sw-choice" aria-pressed={flow.mood === id} onClick={() => flow.setMood(id)}>
      <span className="sw-choice-picture"><Fill src={sceneArtwork(id, "door")} /></span><b>{label}</b>
    </button>)}
  </div>;
}

export function StoryField({ flow }: { flow: StoryFlow }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const { placeholder, starters } = copy[flow.format];
  function start(text: string) {
    flushSync(() => flow.setStory(startLine(flow.story, starters, text)));
    // Go on writing right behind it.
    const element = field.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
    element.scrollTop = element.scrollHeight;
  }
  return <>
    <label className="sr-only" htmlFor="story-text">Your story</label>
    <textarea ref={field} id="story-text" placeholder={placeholder} value={flow.story} aria-describedby="story-length" onInput={event => flow.setStory(event.currentTarget.value)} />
    <div className="sw-starters" role="group" aria-label="Start a line">
      {starters.map(([label, text]) => <button type="button" key={label} onClick={() => start(text)}>{label}</button>)}
    </div>
  </>;
}

/** The place in the picture that waits for a photo. All of it can be pressed or dropped on. */
export function PhotoSlot({ flow, choosePhoto, className, children, label = true }: Pick<StepProps, "flow" | "choosePhoto"> & { className: string; children: ReactNode; label?: boolean }) {
  const [dragging, setDragging] = useState(false);
  const text = flow.photo ? "Change photo" : "Choose a photo";
  function drop(event: DragEvent) {
    event.preventDefault(); setDragging(false);
    if (!flow.busy) flow.selectPhoto(event.dataTransfer.files[0]);
  }
  return <button type="button" className={className} disabled={flow.busy} data-photo={Boolean(flow.photoUrl)} data-dragging={dragging} aria-label={text} onClick={choosePhoto}
    onDragOver={event => { event.preventDefault(); if (!flow.busy) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
    {children}
    {label && <b>{text}</b>}
  </button>;
}
export const Photo = ({ flow }: { flow: StoryFlow }) => flow.photoUrl ? <img key={flow.photoUrl} className="sw-face" src={flow.photoUrl} alt="Your reference photo" /> : null;

/** Under the slot: how to take the photo away, what files work, and what went wrong. */
export function PhotoNotes({ flow }: { flow: StoryFlow }) {
  return <div className="sw-photo-notes">
    {flow.photoError && <p className="sw-error" role="alert">{flow.photoError}</p>}
    {flow.photo ? <button type="button" className="sw-link" disabled={flow.busy} onClick={flow.removePhoto}>Remove photo</button>
      : !flow.photoError && <p>JPG, PNG or WebP, up to 8 MB</p>}
    <span className="sr-only" role="status">{flow.photo ? "Photo added" : ""}</span>
  </div>;
}

const day = (time: number) => new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(time));

/** What the story costs and what is left, right where it is spent. */
function Cost({ flow }: { flow: StoryFlow }) {
  const { balance, cost } = flow;
  if (!flow.isSignedIn) return null;
  if (!balance) return <p className="sw-cost" role="status">{balance === null ? "Credits are temporarily unavailable." : "Checking credits…"}</p>;
  const short = balance.available < cost;
  return <div className="sw-cost">
    <p role="status"><strong>Uses {cost} credits.</strong> {balance.available} of {balance.allowance} available{balance.reserved > 0 ? ` · ${balance.reserved} reserved` : ""}.{!short && !flow.anotherActive && <> <span>Returned if we can’t finish it.</span></>}</p>
    {short && <p className="sw-error" role="alert">You need {cost} credits for a story. Your credits refresh {day(balance.resetsAt)}.</p>}
    {flow.anotherActive && <p role="status">One story is already in progress. You can follow it in <a href="/library">My creations</a>.</p>}
  </div>;
}

function Forward({ flow, step }: { flow: StoryFlow; step: number }) {
  if (step === 4) {
    if (!flow.isSignedIn) return <span className="sw-signin">{flow.signIn("Sign in to create")}</span>;
    const { balance } = flow;
    return <button className="sw-next" disabled={flow.busy || flow.anotherActive || !balance || balance.available < flow.cost}>
      {flow.busy ? "Starting…" : flow.photo ? "Create story" : "Create without a photo"} <ArrowRight size={18} aria-hidden="true" /></button>;
  }
  return <button className="sw-next" disabled={step === 1 ? !flow.themeValid : step === 3 && !flow.storyValid}>
    {step === 1 && !flow.theme.trim() ? "Skip" : "Continue"} <ArrowRight size={18} aria-hidden="true" /></button>;
}

export function Foot({ flow, step }: { flow: StoryFlow; step: number }) {
  const { min, max } = storyFormats[flow.format];
  return <div className="sw-foot">
    {step === 4 && <Cost flow={flow} />}
    {step === 4 && flow.message && <p role="alert" className="sw-error">{flow.message}</p>}
    <div>
      <button type="button" className="sw-back" disabled={flow.busy} onClick={() => flow.go(step - 1)}><ArrowLeft size={17} aria-hidden="true" /> Back</button>
      {step === 3 && <span id="story-length" className={flow.count > max ? "sw-error" : undefined}>{flow.count < min ? `${min - flow.count} more to go` : flow.count > max ? `${flow.count - max} too many` : `${flow.count} / ${max}`}</span>}
      <Forward flow={flow} step={step} />
    </div>
  </div>;
}

export const photoTypes = storyPhotoTypes.join(",");
