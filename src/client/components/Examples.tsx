import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { storyFormats, type StoryFormat } from "../../shared/story";
import { exampleStories, type ExampleStory } from "../lib/example-stories";
import { flowHref } from "../lib/flowState";
import { readFrames } from "./comic-strips";
import { PreservedSignIn } from "./PreservedSignIn";
import { SiteHeader } from "./SiteHeader";
import { StoryPages, type Art, type Manifest } from "./StoryPages";

const sections: { format: StoryFormat; detail: string; create: string }[] = [
  { format: "comicBook", detail: "A cover and two comic pages", create: "Create a comic book" },
  { format: "childrensBook", detail: "A cover and four illustrated pages", create: "Create a children’s book" },
  { format: "motionStory", detail: "A 12-second film with music", create: "Create a motion story" },
];

/** A finished comic or book in the product's viewer. Its files load once `near`, and it holds the viewer's place until they have. */
function ExamplePages({ slug, near }: { slug: string; near: boolean }) {
  const [story, setStory] = useState<{ manifest: Manifest; images: (Art | undefined)[] }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!near) return;
    const controller = new AbortController();
    const urls: string[] = [];
    const get = (file: string) => fetch(`/examples/${slug}/${file}`, { signal: controller.signal });
    void (async () => {
      try {
        const response = await get("pages.json");
        if (!response.ok) throw new Error("Pages unavailable");
        const manifest = await response.json() as Manifest;
        const images = await Promise.all(manifest.pages.map(async ({ kind }, page) => {
          const file = await get(`${page}.webp`).catch(() => undefined);
          if (!file?.ok) return;
          const url = URL.createObjectURL(await file.blob());
          urls.push(url);
          return { url, cut: kind === "comic" ? await readFrames(url) : undefined };
        }));
        if (!controller.signal.aborted) setStory({ manifest, images });
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => { controller.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [slug, near]);

  if (story) return <StoryPages {...story} />;
  return <div className="story-viewer example-waiting">
    <div className="viewer-stage" />
    <div className="viewer-controls">{failed ? <p role="alert">The pages could not load. Reload the page to try again.</p> : <p>Loading pages…</p>}</div>
  </div>;
}

function pauseOthers({ currentTarget }: SyntheticEvent<HTMLVideoElement>) {
  document.querySelectorAll("video").forEach(film => { if (film !== currentTarget) film.pause(); });
}

/** Workers static assets ignore byte ranges, and Safari may refuse to stream a film without them. It then gets the whole file instead. */
async function playWhole({ currentTarget: film }: SyntheticEvent<HTMLVideoElement>) {
  if (film.src.startsWith("blob:")) return;
  try {
    const response = await fetch(film.getAttribute("src")!);
    if (!response.ok) return;
    film.src = URL.createObjectURL(await response.blob());
    await film.play();
  } catch { /* Offline, or the browser wants another press on Play: its own controls show either. */ }
}

function Example({ slug, format, mood, title, story, near }: ExampleStory & { near: boolean }) {
  const moods: Record<string, string> = storyFormats[format].moods;
  return <li className="example-card">
    {format === "motionStory"
      ? <video controls preload="none" playsInline width={1280} height={720} poster={`/examples/${slug}/poster.webp`} src={`/examples/${slug}/film.mp4`} aria-label={title} onPlay={pauseOthers} onError={playWhole} />
      : <ExamplePages slug={slug} near={near} />}
    <div className="example-copy"><h3>{title}</h3><p className="example-mood">{moods[mood]}</p></div>
    <details>
      <summary>The story it was made from<ChevronDown size={18} aria-hidden="true" /></summary>
      <div className="example-source" tabIndex={0} role="region" aria-label={`${title}: story text`}>{story.split(/\n+/).map(line => <p key={line}>{line}</p>)}</div>
    </details>
  </li>;
}

function ExampleSection({ format, detail, create }: typeof sections[number]) {
  const section = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); setNear(true); }
    }, { rootMargin: "400px" });
    observer.observe(section.current!);
    return () => observer.disconnect();
  }, []);
  return <section ref={section} className="examples-section" aria-labelledby={`${format}-title`}>
    <h2 id={`${format}-title`} className="examples-title">{storyFormats[format].label}</h2>
    <p className="examples-detail">{detail}</p>
    <ul className="examples-grid">{exampleStories.filter(story => story.format === format).map(story => <Example key={story.slug} {...story} near={near} />)}</ul>
    <a className="studio-primary" href={flowHref("story", { selection: format, step: "theme" })}>{create}<ArrowRight size={18} aria-hidden="true" /></a>
  </section>;
}

/** Finished stories anyone can read and watch. Everything comes from static files; the credit balance is left out so that nothing is asked from `/api`. */
export function ExamplesPage({ isSignedIn, authLoading, account, signIn }: { isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode; signIn?: ReactNode }) {
  return <>
    <SiteHeader balance={null} isSignedIn={isSignedIn} authLoading={authLoading} account={account} signIn={signIn} />
    <main>
      <section className="story-studio">
        <div className="studio-toolbar" />
        <div className="examples studio-enter">
          <h1 className="examples-heading">Stories made here<span>.</span></h1>
          <p className="examples-intro">Every one started as a short text.</p>
          {sections.map(section => <ExampleSection key={section.format} {...section} />)}
        </div>
      </section>
    </main>
  </>;
}

function AccountExamples() {
  const { isSignedIn, isLoaded } = useAuth();
  return <ExamplesPage isSignedIn={isSignedIn} authLoading={!isLoaded} account={<UserButton />}
    signIn={<PreservedSignIn prepare={async () => undefined} className="studio-link" disabled={!isLoaded}>Sign in</PreservedSignIn>} />;
}

export default function Examples() {
  const key = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || key === "pk_test_replace_me") return <ExamplesPage
    signIn={<button type="button" className="studio-link" disabled title="Sign-in is currently unavailable">Sign in</button>} />;
  return <ClerkProvider publishableKey={key}><AccountExamples /></ClerkProvider>;
}
