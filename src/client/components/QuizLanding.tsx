import { useEffect, useRef, useState } from "react";
import type { portraitQuiz } from "../../server/styles/quiz";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import type { PublicStyle } from "../lib/styles";
import { ClerkProvider } from "@clerk/react";
import { clearSignInDraft, readSignInDraft, saveSignInDraft } from "../lib/signInDraft";
import { GenerationPanel } from "./GenerationPanel";
import { AuthAction } from "./AuthAction";

type QuizData = typeof portraitQuiz;
type Mood = keyof QuizData["directions"];
type QuizHistory = { mood: Mood | null; chosenSlug: string | null; subject: "woman" | "man" | null };

function saveQuizHistory(value: QuizHistory, replace = false) {
  const state = { ...window.history.state, portraitQuiz: value };
  if (replace) window.history.replaceState(state, "");
  else window.history.pushState(state, "");
}

function AnimatedStyleExample({ before, after, styleName }: { before: string; after: string; styleName: string }) {
  const [beforeLoaded, setBeforeLoaded] = useState(false);
  const [beforeFailed, setBeforeFailed] = useState(false);
  const [afterLoaded, setAfterLoaded] = useState(false);
  return <figure className="mt-7 max-w-[520px]">
    <div className="relative">
      <img src={after} alt={`${styleName} example`} onLoad={() => setAfterLoaded(true)} className="h-auto w-full" />
      <img src={before} alt="" aria-hidden="true" data-before-example onLoad={() => setBeforeLoaded(true)} onError={() => setBeforeFailed(true)} className={`absolute inset-0 h-full w-full object-contain ${beforeFailed ? "hidden" : ""} ${beforeLoaded && afterLoaded ? "style-example-transition" : ""}`} />
    </div>
    <figcaption className="mt-2 font-mono-label text-xs uppercase">Before → After</figcaption>
  </figure>;
}

export default function QuizLanding() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  const configured = Boolean(key && key !== "pk_test_replace_me");
  return configured ? <ClerkProvider publishableKey={key}><QuizContent authConfigured /></ClerkProvider> : <QuizContent authConfigured={false} />;
}

function QuizContent({ authConfigured }: { authConfigured: boolean }) {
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
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState(false);
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const url = new URL(window.location.href);
    if (url.searchParams.get("start") === "over") {
      saveQuizHistory({ mood: null, chosenSlug: null, subject: null }, true);
      void clearSignInDraft().catch(() => setRestoreError(true)).finally(() => {
        url.searchParams.delete("start");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
        setRestoring(false);
      });
      return;
    }
    void readSignInDraft().then((draft) => {
      if (!draft) { saveQuizHistory({ mood: null, chosenSlug: null, subject: null }, true); return; }
      saveQuizHistory({ mood: null, chosenSlug: null, subject: null }, true);
      if (draft.mood) saveQuizHistory({ mood: draft.mood, chosenSlug: null, subject: draft.subject });
      if (draft.mood && draft.chosenSlug) saveQuizHistory({ mood: draft.mood, chosenSlug: draft.chosenSlug, subject: draft.subject });
      setMood(draft.mood); setChosenSlug(draft.chosenSlug); setSubject(draft.subject);
      if (draft.photo) studio.handleFileChange(draft.photo);
    }).catch(() => { saveQuizHistory({ mood: null, chosenSlug: null, subject: null }, true); setRestoreError(true); }).finally(() => setRestoring(false));
  }, []);
  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      const state = event.state?.portraitQuiz as QuizHistory | undefined;
      if (!state) return;
      void clearSignInDraft().catch(() => {});
      setMood(state.mood); setChosenSlug(state.chosenSlug); setSubject(state.subject);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  useEffect(() => {
    if (!quiz || !mood || !subject) return;
    const urls = quiz.directions[mood].map((direction) => { const style = studio.styles.find((entry) => entry.slug === direction.slug); return style ? exampleFor(style)?.after : undefined; }).filter((url): url is string => Boolean(url));
    const images = urls.map((url) => { const image = new window.Image(); image.src = url; return image; });
    return () => { images.forEach((image) => { image.onload = null; }); };
  }, [quiz, mood, subject, studio.styles]);
  const prepareSignIn = () => saveSignInDraft({ mood, chosenSlug, subject, photo: studio.photoFile });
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
  const clearDraft = () => { void clearSignInDraft().catch(() => {}); };
  const reset = () => { clearDraft(); saveQuizHistory({ mood: null, chosenSlug: null, subject: null }); setMood(null); setChosenSlug(null); setSubject(null); };
  const photoStudio = {
    ...studio,
    handleInputChange: (event: Parameters<typeof studio.handleInputChange>[0]) => { clearDraft(); studio.handleInputChange(event); },
    handleDrop: (event: Parameters<typeof studio.handleDrop>[0]) => { clearDraft(); studio.handleDrop(event); },
    resetPhoto: () => { clearDraft(); studio.resetPhoto(); },
  };

  return <div className="min-h-screen bg-[#f5efe4] text-[#181513]">
    <header className="mx-auto flex max-w-7xl items-center justify-between border-b border-[#181513]/20 px-5 py-5 sm:px-8">
      <a href="/?start=over" className="font-display-zine text-lg font-extrabold tracking-tight">Unordinary You</a>
      <AuthAction insideProvider={authConfigured} prepareSignIn={prepareSignIn} buttonClassName="border border-[#181513] px-4 py-2 text-xs font-semibold hover:bg-[#181513] hover:text-white" />
    </header>
    <main className="mx-auto max-w-7xl px-5 pb-24 pt-12 sm:px-8 lg:pt-20">
      {step === 1 && <div className="grid gap-8 border-b border-[#181513]/20 pb-10 lg:grid-cols-[1fr_auto] lg:items-end">
        <div><p className="font-mono-label text-xs uppercase tracking-[0.18em] text-[#7a1c24]">Your profile, in your own style</p>
          <h1 className="font-display-zine mt-5 max-w-[13ch] text-[clamp(2.6rem,6.2vw,5.8rem)] font-extrabold leading-[0.92] tracking-[-0.045em]">A profile picture that feels like you.</h1>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-[#524a42] sm:text-lg">Answer two questions and turn your photo into a profile picture for your social accounts.</p></div>
        <p className="font-mono-label text-xs uppercase tracking-widest text-[#6d6055]">Made for your social profiles<br />And your wonderfully individual self</p>
      </div>}
      {restoreError && <p role="alert" className="mt-5 text-sm text-[#7a1c24]">We couldn't restore your photo. Check your browser's storage settings and try again.</p>}
      {restoring ? <p role="status" className="py-10">Loading your portrait…</p> : <section className="py-10" aria-label="Find your portrait style">
        <div className="mb-7 flex items-center justify-between gap-4"><p className="font-mono-label text-xs uppercase tracking-[0.16em] text-[#7a1c24]">{step === 3 ? "Your recommendation" : `Question 0${step} / 02`}</p>
          {step > 1 && <button type="button" onClick={() => window.history.back()} className="inline-flex items-center gap-2 text-sm font-semibold underline underline-offset-4"><ArrowLeft size={16} /> Back</button>}</div>
        {(studio.isLoadingStyles || (!quiz && !quizError)) && <p role="status">Loading portrait styles…</p>}
        {(studio.stylesError || quizError) && <p role="alert" className="text-[#7a1c24]">Styles are temporarily unavailable. Please try again later.</p>}
        {!studio.isLoadingStyles && !studio.stylesError && quiz && !mood && <><h2 className="font-display-zine text-3xl font-bold tracking-tight sm:text-4xl">What mood feels like you?</h2><p className="mt-3 text-[#62564d]">Choose the feeling you want your profile picture to have.</p>
          <div className="mt-8 grid gap-3 md:grid-cols-3">{quiz.moods.map((item) => {
            return <button key={item.id} type="button" onClick={() => { clearDraft(); const nextSubject = Math.random() < 0.5 ? "woman" : "man"; saveQuizHistory({ mood: item.id, chosenSlug: null, subject: nextSubject }); setSubject(nextSubject); setMood(item.id); }} className="group flex flex-col border border-[#181513]/25 bg-[#fcf8f0] p-3 text-left transition-colors hover:border-[#7a1c24] hover:bg-[#eee3d7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">
              <img src={item.previewImage} alt="" width={720} height={720} className="h-auto w-full" />
              <span className="flex w-full flex-1 flex-col px-2 pb-3 pt-5"><span className="font-mono-label text-xs text-[#8d7a6a]">{item.number} / 03</span><span className="font-display-zine mt-3 block text-3xl font-bold">{item.name}</span><span className="mt-2 block text-sm text-[#62564d]">{item.detail}</span><ArrowRight className="mt-4 self-end text-[#7a1c24] transition-transform group-hover:translate-x-1" size={20} /></span>
            </button>;
          })}</div></>}
        {!studio.isLoadingStyles && !studio.stylesError && quiz && mood && !chosenSlug && <><h2 className="font-display-zine text-3xl font-bold tracking-tight sm:text-4xl">What kind of image draws you in?</h2><p className="mt-3 text-[#62564d]">Choose a look for your profile picture.</p>
          <div className="mt-8 grid gap-3 md:grid-cols-3">{quiz.directions[mood].map((item, index) => { const style = studio.styles.find((entry) => entry.slug === item.slug); const example = style ? exampleFor(style) : undefined; return <button key={item.slug} type="button" disabled={!style} onClick={() => { clearDraft(); saveQuizHistory({ mood, chosenSlug: item.slug, subject }); setChosenSlug(item.slug); }} className="group border border-[#181513]/25 bg-[#fcf8f0] p-3 text-left hover:border-[#7a1c24] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">
            {example ? <img src={example.after} alt="" className="h-auto w-full" /> : <div className="aspect-[4/3] bg-[#e8dfd1]" />}
            <div className="px-2 pb-3 pt-5"><p className="font-mono-label text-xs text-[#8d7a6a]">0{index + 1} / 03</p><p className="font-display-zine mt-3 text-2xl font-bold">{item.name}</p><p className="mt-2 text-sm text-[#62564d]">{style ? item.detail : "Coming soon"}</p></div></button>; })}</div></>}
        {chosenSlug && !selected && <p role="alert">This style is not available. Please choose another direction.</p>}
        {selected && <div className="grid gap-10 lg:grid-cols-[1.2fr_0.8fr]"><div><h2 className="font-display-zine text-4xl font-extrabold sm:text-5xl">{selected.name}</h2><p className="mt-4 max-w-lg leading-relaxed text-[#62564d]">{selected.description}</p>
          {pair ? <AnimatedStyleExample key={`${pair.before}-${pair.after}`} before={pair.before} after={pair.after} styleName={selected.name} /> : <p className="mt-7 text-sm">Example images are coming soon.</p>}
          <button type="button" onClick={reset} className="mt-6 text-sm font-semibold underline underline-offset-4">Start over</button></div>
          <div className="border border-[#181513]/20 bg-[#fcf8f0] p-5 sm:p-6">
            <GenerationPanel key={`${selected.id}-${studio.photoFile?.name ?? "none"}-${studio.photoFile?.lastModified ?? 0}`} styleId={selected.id} styleName={selected.name} studio={photoStudio} authConfigured={authConfigured} prepareSignIn={prepareSignIn} />
          </div></div>}
      </section>}
    </main>
  </div>;
}
