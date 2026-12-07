import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, RotateCcw, Upload } from "lucide-react";

import type { PublicStyle } from "../lib/styles";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { AuthAction } from "./AuthAction";
import { StyleArtwork } from "./StyleArtwork";

export default function ZineLanding({
  initialStyles,
}: {
  initialStyles?: ReadonlyArray<PublicStyle>;
}) {
  const studio = usePortraitStudio(initialStyles);
  const selected = studio.selectedStyle;
  const previewRef = useRef<HTMLElement>(null);
  const [subjects, setSubjects] = useState<Record<string, "man" | "woman">>({});
  useEffect(() => {
    setSubjects((previous) => {
      const next = { ...previous };
      for (const style of studio.styles) {
        if (!next[style.slug]) next[style.slug] = Math.random() < 0.5 ? "man" : "woman";
      }
      return next;
    });
  }, [studio.styles]);
  const subject = (slug: string) => subjects[slug] ?? "woman";
  const artwork = (slug: string) => `/images/optimized/${subject(slug)}-${slug}.webp`;


  return (
    <div className="min-h-screen bg-[#f5efe4] text-[#181513]">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 border-b border-[#181513]/18 px-5 py-4 sm:px-8">
        <a
          href="/"
          className="font-display-zine text-lg font-extrabold tracking-tight text-[#181513] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#7a1c24]"
        >
          Unordinary You
        </a>
        <div className="flex items-center gap-3">
          <AuthAction buttonClassName="border border-[#181513] bg-transparent px-3.5 py-1.5 text-xs font-semibold text-[#181513] transition-colors hover:bg-[#181513] hover:text-[#fcf8f0] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]" />
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 pb-20 pt-8 sm:px-8 lg:pt-10">
        <section className="border-b border-[#181513]/18 pb-7">
          <h1 className="font-display-zine max-w-[16ch] text-[clamp(2.55rem,5.5vw,4.75rem)] leading-[0.94] font-extrabold tracking-[-0.03em] text-[#181513]">
            Portraits cut from a different cloth.
          </h1>
          <p className="mt-4 max-w-[54ch] text-base leading-relaxed text-[#524a42] sm:text-lg">
            Select a visual direction from the edition index, pair it with your
            reference portrait, and press a new studio print—without touching a
            single prompt.
          </p>
        </section>

        <section className="border-b border-[#181513]/18 py-8">
          <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display-zine text-2xl font-extrabold text-[#181513]">
              Choose your style
            </h2>
            <span className="text-xs font-medium text-[#524a42]">
              Select an edition to preview it below
            </span>
          </div>
          {studio.isLoadingStyles && <p role="status" className="py-4 text-sm text-[#524a42]">Loading styles…</p>}
          {studio.stylesError && <p role="alert" className="py-4 text-sm text-[#7a1c24]">Styles are temporarily unavailable. Please try again later.</p>}
          {!studio.isLoadingStyles && !studio.stylesError && studio.styles.length === 0 && <p className="py-4 text-sm text-[#524a42]">No portrait styles available yet.</p>}
          <div className="grid gap-3 pb-3 lg:grid-cols-5 lg:gap-4">
            {studio.styles.map((style) => {
              const isSelected = style.slug === selected?.slug;
              return (
                <button
                  key={style.slug}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    studio.selectStyle(style.slug);
                    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                    previewRef.current?.scrollIntoView({ behavior: reduceMotion ? "instant" : "smooth", block: "start" });
                  }}
                  className={`flex w-full min-w-0 flex-col items-stretch border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24] ${
                    isSelected
                      ? "border-[#7a1c24] bg-[#fcf8f0]"
                      : "border-[#181513]/15 bg-[#fcf8f0]/70 hover:border-[#181513]/40"
                  }`}
                >
                  <div className="aspect-square w-full overflow-hidden border border-[#181513]/10">
                    <StyleArtwork
                      slug={style.slug}
                      name={style.name}
                      imageUrl={artwork(style.slug)}
                    />
                  </div>
                  <div className="min-w-0">
                  <p className="mt-3 font-display-zine text-sm font-bold text-[#181513]">
                    {style.name}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#524a42]">
                    {style.description}
                  </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
        <section ref={previewRef} className="scroll-mt-4 grid border-b border-[#181513]/18 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)] lg:divide-x lg:divide-[#181513]/18">
          <div className="flex min-w-0 flex-col justify-center py-6 lg:pr-7">
            {selected ? (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-2">
                  <figure><img src={`/images/optimized/${subject(selected.slug)}.webp`} alt="Reference portrait before transformation" className="aspect-square w-full object-cover" /><figcaption className="mt-1 text-xs uppercase">Before</figcaption></figure>
                  <figure><div className="aspect-square w-full overflow-hidden">
                    <StyleArtwork
                      slug={selected.slug}
                      name={selected.name}
                      imageUrl={artwork(selected.slug)}
                    />
                  </div><figcaption className="mt-1 text-xs uppercase">After</figcaption></figure>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="font-display-zine text-2xl font-extrabold text-[#181513]">
                      {selected.name}
                    </h2>
                    <p className="mt-1 text-sm leading-relaxed text-[#524a42]">
                      {selected.description}
                    </p>
                  </div>
                  <span className="shrink-0 border border-[#181513]/20 bg-[#fcf8f0] px-2.5 py-1 text-[11px] font-semibold text-[#7a1c24]">
                    Selected
                  </span>
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col justify-between gap-6 border-t border-[#181513]/18 py-6 lg:border-t-0 lg:pl-6">
            <div>
              <h2 className="font-display-zine text-sm font-bold uppercase tracking-wider text-[#524a42]">
                Reference portrait
              </h2>
              <div
                onDragOver={studio.handleDragOver}
                onDragLeave={studio.handleDragLeave}
                onDrop={studio.handleDrop}
                className={`mt-3 border p-3 transition-colors ${
                  studio.isDragging
                    ? "border-[#7a1c24] bg-[#efe2d8]"
                    : "border-[#181513]/20 bg-[#fcf8f0]"
                }`}
              >
                <input
                  ref={studio.fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={studio.handleInputChange}
                  className="sr-only"
                  aria-label="Upload reference portrait"
                />
                <div className="bg-[#fffdf8] p-3 pb-5 shadow-[0_6px_18px_rgba(24,21,19,0.12)]">
                  {studio.isCustomPhoto ? (
                    <img
                      src={studio.photoSrc}
                      alt="Your uploaded reference portrait"
                      className="aspect-square w-full object-cover"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={studio.openFilePicker}
                      className="flex aspect-square w-full flex-col items-center justify-center gap-3 border border-dashed border-[#9d8e7c] bg-[#efe6d6] p-5 text-center text-[#524a42] transition-colors hover:bg-[#e9ddcc] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]"
                    >
                      <Upload className="h-7 w-7 text-[#7a1c24]" aria-hidden="true" />
                      <span className="font-display-zine text-lg font-bold text-[#181513]">Add your photo</span>
                      <span className="text-xs leading-relaxed">Choose a portrait or drag it here</span>
                    </button>
                  )}
                  <div className="mt-4 flex min-h-8 items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-xs font-medium text-[#524a42]">
                      {studio.isCustomPhoto ? studio.photoLabel : "Your portrait starts here"}
                    </p>
                    {studio.isCustomPhoto && (
                      <div className="flex shrink-0 items-center gap-2">
                        <button type="button" onClick={studio.resetPhoto} className="inline-flex items-center gap-1 text-xs font-medium text-[#524a42] underline underline-offset-4 hover:text-[#181513] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">
                          <RotateCcw className="h-3 w-3" aria-hidden="true" /> Remove
                        </button>
                        <button type="button" onClick={studio.openFilePicker} className="border border-[#181513]/30 px-2.5 py-1 text-xs font-semibold hover:border-[#7a1c24] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]">Replace</button>
                      </div>
                    )}
                  </div>
                </div>
                {studio.uploadError && (
                  <p role="alert" className="mt-2 text-xs text-[#9c1c24]">
                    {studio.uploadError}
                  </p>
                )}
              </div>
            </div>

            {selected && (
              <div className="space-y-3">
                {studio.generation.status === "queued" ? (
                  <div
                    role="status"
                    className="border border-[#7a1c24] bg-[#fcf8f0] p-4"
                  >
                    <p className="font-display-zine text-sm font-bold text-[#7a1c24]">
                      Edition queued · #{studio.generation.jobId}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#524a42]">
                      Ready to press in{" "}
                      <strong className="text-[#181513]">
                        {studio.generation.styleName}
                      </strong>
                      . Connect the generation worker to render your final
                      plate.
                    </p>
                    <button
                      type="button"
                      onClick={studio.clearGeneration}
                      className="mt-2.5 text-xs font-semibold text-[#7a1c24] underline underline-offset-4"
                    >
                      Pick another edition
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={studio.isCustomPhoto ? studio.startGeneration : studio.openFilePicker}
                    className="flex w-full items-center justify-between bg-[#7a1c24] px-5 py-4 text-sm font-bold text-[#fcf8f0] transition-colors hover:bg-[#61151c] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]"
                  >
                    <span>{studio.isCustomPhoto ? `Generate ${selected.name}` : "Upload a photo to begin"}</span>
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

      </main>
    </div>
  );
}
