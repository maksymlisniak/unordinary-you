import { useEffect, useRef, useState } from "react";
import type { portraitQuiz } from "../../server/styles/quiz";
import { ArrowLeft, ArrowRight, Upload, X } from "lucide-react";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import type { PublicStyle } from "../lib/styles";
import { AuthAction } from "./AuthAction";

type QuizData = typeof portraitQuiz;
type Mood = keyof QuizData["directions"];

export default function QuizLanding() {
  const studio = usePortraitStudio();
  const [quiz, setQuiz] = useState<QuizData | null>(null);
  const [quizError, setQuizError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/portrait-quiz", { signal: controller.signal }).then((response) => {
      if (!response.ok) throw new Error("quiz_unavailable");
      return response.json() as Promise<QuizData>;
    }).then(setQuiz).catch(() => { if (!controller.signal.aborted) setQuizError(true); });
    return () => controller.abort();
  }, []);
  const [subject, setSubject] = useState<"woman" | "man" | null>(null);
  const exampleFor = (style: PublicStyle) => style.examples?.find((pair) => pair.subject === subject);
  const [mood, setMood] = useState<Mood | null>(null);
  const [chosenSlug, setChosenSlug] = useState<string | null>(null);
  const selected = studio.styles.find((style) => style.slug === chosenSlug);
  const pair = selected ? exampleFor(selected) : undefined;
  const step = chosenSlug ? 3 : mood ? 2 : 1;
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "instant" : "smooth" });
  }, [step]);
  const reset = () => { setMood(null); setChosenSlug(null); setSubject(null); };

  return <div className="min-h-screen bg-[#f5efe4] text-[#181513]">
    <header className="mx-auto flex max-w-7xl items-center justify-between border-b border-[#181513]/20 px-5 py-5 sm:px-8">
      <a href="/" className="font-display-zine text-lg font-extrabold tracking-tight">Unordinary You</a>
      <AuthAction buttonClassName="border border-[#181513] px-4 py-2 text-xs font-semibold hover:bg-[#181513] hover:text-white" />
    </header>
    <main className="mx-auto max-w-7xl px-5 pb-24 pt-12 sm:px-8 lg:pt-20">
      {step === 1 && <div className="grid gap-8 border-b border-[#181513]/20 pb-10 lg:grid-cols-[1fr_auto] lg:items-end">
        <div><p className="font-mono-label text-xs uppercase tracking-[0.18em] text-[#7a1c24]">A portrait, in your own words</p>
          <h1 className="font-display-zine mt-5 max-w-[13ch] text-[clamp(2.6rem,6.2vw,5.8rem)] font-extrabold leading-[0.92] tracking-[-0.045em]">Find your kind of portrait.</h1>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-[#524a42] sm:text-lg">Two little questions. One unexpected way to see yourself.</p></div>
        <p className="font-mono-label text-xs uppercase tracking-widest text-[#6d6055]">An independent portrait studio<br />Made for the wonderfully individual</p>
      </div>}
      <section className="py-10" aria-label="Find your portrait style">
        <div className="mb-7 flex items-center justify-between gap-4"><p className="font-mono-label text-xs uppercase tracking-[0.16em] text-[#7a1c24]">{step === 3 ? "Your recommendation" : `Question 0${step} / 02`}</p>
          {step > 1 && <button type="button" onClick={() => chosenSlug ? setChosenSlug(null) : setMood(null)} className="inline-flex items-center gap-2 text-sm font-semibold underline underline-offset-4"><ArrowLeft size={16} /> Back</button>}</div>
        {(studio.isLoadingStyles || (!quiz && !quizError)) && <p role="status">Loading portrait styles…</p>}
        {(studio.stylesError || quizError) && <p role="alert" className="text-[#7a1c24]">Styles are temporarily unavailable. Please try again later.</p>}
        {!studio.isLoadingStyles && !studio.stylesError && quiz && !mood && <><h2 className="font-display-zine text-3xl font-bold tracking-tight sm:text-4xl">What mood feels like you?</h2><p className="mt-3 text-[#62564d]">Choose the feeling you want your portrait to have.</p>
          <div className="mt-8 grid gap-3 md:grid-cols-3">{quiz.moods.map((item) => {
            return <button key={item.id} type="button" onClick={() => { setSubject(Math.random() < 0.5 ? "woman" : "man"); setMood(item.id); }} className="group flex flex-col border border-[#181513]/25 bg-[#fcf8f0] p-3 text-left transition-colors hover:border-[#7a1c24] hover:bg-[#eee3d7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">
              <img src={item.previewImage} alt="" width={720} height={720} className="h-auto w-full" />
              <span className="flex w-full flex-1 flex-col px-2 pb-3 pt-5"><span className="font-mono-label text-xs text-[#8d7a6a]">{item.number} / 03</span><span className="font-display-zine mt-3 block text-3xl font-bold">{item.name}</span><span className="mt-2 block text-sm text-[#62564d]">{item.detail}</span><ArrowRight className="mt-4 self-end text-[#7a1c24] transition-transform group-hover:translate-x-1" size={20} /></span>
            </button>;
          })}</div></>}
        {!studio.isLoadingStyles && !studio.stylesError && quiz && mood && !chosenSlug && <><h2 className="font-display-zine text-3xl font-bold tracking-tight sm:text-4xl">What kind of image draws you in?</h2><p className="mt-3 text-[#62564d]">Pick the direction that feels right.</p>
          <div className="mt-8 grid gap-3 md:grid-cols-3">{quiz.directions[mood].map((item, index) => { const style = studio.styles.find((entry) => entry.slug === item.slug); const example = style ? exampleFor(style) : undefined; return <button key={item.slug} type="button" disabled={!style} onClick={() => setChosenSlug(item.slug)} className="group border border-[#181513]/25 bg-[#fcf8f0] p-3 text-left hover:border-[#7a1c24] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">
            {example ? <img src={example.after} alt="" className="h-auto w-full" /> : <div className="aspect-[4/3] bg-[#e8dfd1]" />}
            <div className="px-2 pb-3 pt-5"><p className="font-mono-label text-xs text-[#8d7a6a]">0{index + 1} / 03</p><p className="font-display-zine mt-3 text-2xl font-bold">{item.name}</p><p className="mt-2 text-sm text-[#62564d]">{style ? item.detail : "Coming soon"}</p></div></button>; })}</div></>}
        {chosenSlug && !selected && <p role="alert">This style is not available. Please choose another direction.</p>}
        {selected && <div className="grid gap-10 lg:grid-cols-[1.2fr_0.8fr]"><div><h2 className="font-display-zine text-4xl font-extrabold sm:text-5xl">{selected.name}</h2><p className="mt-4 max-w-lg leading-relaxed text-[#62564d]">{selected.description}</p>
          {pair ? <div className="mt-7 grid grid-cols-2 gap-3"><figure><img src={pair.before} alt="Original sample portrait" className="h-auto w-full" /><figcaption className="mt-2 font-mono-label text-xs uppercase">Before</figcaption></figure><figure><img src={pair.after} alt={`${selected.name} example`} className="h-auto w-full" /><figcaption className="mt-2 font-mono-label text-xs uppercase">After</figcaption></figure></div> : <p className="mt-7 text-sm">Example images are coming soon.</p>}
          <button type="button" onClick={reset} className="mt-6 text-sm font-semibold underline underline-offset-4">Start over</button></div>
          <div className="border border-[#181513]/20 bg-[#fcf8f0] p-5 sm:p-6"><h3 className="font-display-zine text-xl font-bold">Your reference portrait</h3><p className="mt-2 text-sm leading-relaxed text-[#62564d]">Choose a clear photo of yourself to get started.</p>
            <input ref={studio.fileInputRef} type="file" accept="image/*" onChange={studio.handleInputChange} aria-label="Upload reference portrait" className="sr-only" />
            <div onDragOver={studio.handleDragOver} onDragLeave={studio.handleDragLeave} onDrop={studio.handleDrop} className={`mt-5 bg-white p-3 pb-5 shadow-sm ${studio.isDragging ? "ring-2 ring-[#7a1c24]" : ""}`}>
              {studio.isCustomPhoto ? <img src={studio.photoSrc} alt="Your uploaded reference portrait" className="h-auto w-full" /> : <button type="button" onClick={studio.openFilePicker} className="flex aspect-square w-full flex-col items-center justify-center gap-3 border border-dashed border-[#9d8e7c] bg-[#efe6d6] p-6 text-center"><Upload className="text-[#7a1c24]" /><span className="font-display-zine text-xl font-bold">Add your photo</span><span className="text-sm text-[#62564d]">Choose a portrait or drag it here</span></button>}
              <div className="mt-4 flex items-center justify-between gap-2 text-xs text-[#62564d]"><span className="truncate">{studio.isCustomPhoto ? studio.photoLabel : "Your portrait starts here"}</span>{studio.isCustomPhoto && <button type="button" onClick={studio.resetPhoto} className="inline-flex items-center gap-1 underline"><X size={14} /> Remove</button>}</div>
            </div>{studio.uploadError && <p role="alert" className="mt-2 text-sm text-[#7a1c24]">{studio.uploadError}</p>}
            <p className="mt-5 border-t border-[#181513]/15 pt-5 text-sm leading-relaxed text-[#62564d]">Portrait generation is coming soon. Your photo stays in your browser in this preview.</p>
          </div></div>}
      </section>
    </main>
  </div>;
}
