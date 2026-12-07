import { ArrowRight, Check, RotateCcw, Upload } from "lucide-react";

import type { PublicStyle } from "../lib/styles";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { AuthAction } from "./AuthAction";
import { StyleArtwork } from "./StyleArtwork";
import { VariantSwitcher } from "./VariantSwitcher";

export default function GalleryLanding({
  initialStyles,
}: {
  initialStyles?: ReadonlyArray<PublicStyle>;
}) {
  const studio = usePortraitStudio(initialStyles);
  const selected = studio.selectedStyle;

  return (
    <div className="min-h-screen bg-[#fafafa] text-[#111113]">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-8">
        <a
          href="/gallery"
          className="font-display-gallery text-sm font-semibold tracking-tight text-[#111113] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#111113]"
        >
          Unordinary You
        </a>
        <div className="flex items-center gap-3">
          <VariantSwitcher active="gallery" tone="light" />
          <AuthAction buttonClassName="rounded-full border border-[#d6d6dc] bg-white px-4 py-1.5 text-xs font-medium text-[#111113] transition-colors hover:border-[#111113] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111113]" />
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 pb-20 pt-6 sm:px-8 lg:pt-8">
        <section className="flex flex-col gap-6 border-b border-[#e4e4e8] pb-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-xl space-y-3">
            <h1 className="font-display-gallery text-[clamp(2.35rem,4.4vw,3.9rem)] leading-[1.02] font-semibold tracking-[-0.03em] text-[#111113]">
              Five visual worlds for one photograph.
            </h1>
            <p className="text-base leading-relaxed text-[#52525b]">
              Choose an exhibition style below, attach your portrait, and start
              generating—no prompts to write or expose.
            </p>
          </div>

          <div
            onDragOver={studio.handleDragOver}
            onDragLeave={studio.handleDragLeave}
            onDrop={studio.handleDrop}
            className={`flex flex-wrap items-center gap-3 rounded-2xl border bg-white p-3 transition-colors ${
              studio.isDragging ? "border-[#111113]" : "border-[#e4e4e8]"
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
            <img
              src={studio.photoSrc}
              alt="Selected reference portrait"
              className="h-12 w-12 rounded-xl border border-[#e4e4e8] object-cover"
            />
            <div className="min-w-0 pr-1">
              <p className="max-w-[16ch] truncate text-xs font-semibold text-[#111113]">
                {studio.photoLabel}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={studio.openFilePicker}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#52525b] underline underline-offset-4 hover:text-[#111113] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111113]"
                >
                  <Upload className="h-3 w-3" aria-hidden="true" />
                  <span>Upload photo</span>
                </button>
                {studio.isCustomPhoto && (
                  <button
                    type="button"
                    onClick={studio.resetPhoto}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#52525b] hover:text-[#111113] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111113]"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>Sample</span>
                  </button>
                )}
              </div>
            </div>

            {selected && (
              <button
                type="button"
                onClick={studio.startGeneration}
                className="inline-flex items-center gap-2 rounded-xl bg-[#111113] px-5 py-3 text-xs font-semibold text-white transition-colors hover:bg-[#27272b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111113]"
              >
                <span>Generate {selected.name}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </section>

        {studio.uploadError && (
          <p role="alert" className="mt-4 text-xs font-medium text-[#b91c1c]">
            {studio.uploadError}
          </p>
        )}

        {studio.generation.status === "queued" && (
          <div
            role="status"
            className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#111113] bg-white px-5 py-4"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#111113] text-white">
                <Check className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-semibold text-[#111113]">
                  Ready to render in {studio.generation.styleName} · #
                  {studio.generation.jobId}
                </p>
                <p className="text-xs text-[#52525b]">
                  Your reference photo is staged for this edition. Connect the
                  generation backend to produce the final portrait.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={studio.clearGeneration}
              className="text-xs font-semibold text-[#111113] underline underline-offset-4"
            >
              Change style
            </button>
          </div>
        )}

        <section className="pt-8">
          {studio.styles.length === 0 ? (
            <p className="py-12 text-center text-sm text-[#52525b]">
              No portrait styles are currently available.
            </p>
          ) : (
            <div
              role="listbox"
              aria-label="Portrait styles"
              className="grid gap-6 sm:grid-cols-2 lg:grid-cols-5"
            >
              {studio.styles.map((style) => {
                const isSelected = style.slug === selected?.slug;
                return (
                  <button
                    key={style.slug}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => studio.selectStyle(style.slug)}
                    className={`group flex min-w-0 flex-col rounded-2xl border bg-white p-3 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111113] ${
                      isSelected
                        ? "-translate-y-1 border-[#111113] ring-1 ring-[#111113] shadow-[0_18px_40px_-16px_rgba(17,17,19,0.2)]"
                        : "border-[#e4e4e8] hover:-translate-y-0.5 hover:border-[#b8b8c2]"
                    }`}
                  >
                    <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-[#f1f1f4]">
                      <StyleArtwork
                        slug={style.slug}
                        name={style.name}
                        imageUrl={style.imageUrl}
                        className="transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                      {isSelected && (
                        <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-[#111113] px-2.5 py-1 text-[11px] font-medium text-white">
                          <Check className="h-3 w-3" aria-hidden="true" />
                          <span>Selected</span>
                        </span>
                      )}
                    </div>
                    <div className="mt-3.5 space-y-1 px-0.5 pb-1">
                      <h2 className="font-display-gallery text-base font-semibold text-[#111113]">
                        {style.name}
                      </h2>
                      <p className="line-clamp-3 text-xs leading-relaxed text-[#52525b]">
                        {style.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
