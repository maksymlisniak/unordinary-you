import { Aperture, ArrowRight, Check, RotateCcw, Upload } from "lucide-react";

import type { PublicStyle } from "../lib/styles";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { AuthAction } from "./AuthAction";
import { StyleArtwork } from "./StyleArtwork";
import { VariantSwitcher } from "./VariantSwitcher";

export default function DarkroomLanding({
  initialStyles,
}: {
  initialStyles?: ReadonlyArray<PublicStyle>;
}) {
  const studio = usePortraitStudio(initialStyles);
  const selected = studio.selectedStyle;

  return (
    <div className="min-h-screen bg-[#11100f] text-[#f3ede2]">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 border-b border-[#2a2520] px-5 py-4 sm:px-8">
        <a
          href="/"
          className="flex items-center gap-2.5 text-sm font-semibold tracking-wide text-[#f3ede2] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#e5a243]"
        >
          <Aperture className="h-4 w-4 text-[#e5a243]" aria-hidden="true" />
          <span>Unordinary You</span>
        </a>
        <div className="flex items-center gap-3">
          <VariantSwitcher active="darkroom" tone="dark" />
          <AuthAction buttonClassName="rounded-full border border-[#3a332b] px-4 py-1.5 text-xs font-medium text-[#f3ede2] transition-colors hover:border-[#e5a243] hover:text-[#e5a243] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243]" />
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 pb-20 pt-8 sm:px-8 lg:pt-10">
        <section className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start lg:gap-12">
          <div className="flex min-w-0 flex-col gap-6">
            <div className="space-y-4">
              <h1 className="font-display-darkroom text-[clamp(2.6rem,4.5vw,4.2rem)] leading-[0.98] font-semibold tracking-[-0.025em] text-[#f3ede2]">
                Step out of the ordinary frame.
              </h1>
              <p className="max-w-[46ch] text-base leading-relaxed text-[#b5ab9c] sm:text-[17px]">
                Bring one everyday photograph. Choose an art-directed portrait
                edition below to preview the direction and queue your studio
                render.
              </p>
            </div>

            <div
              onDragOver={studio.handleDragOver}
              onDragLeave={studio.handleDragLeave}
              onDrop={studio.handleDrop}
              className={`rounded-2xl border p-4 transition-colors ${
                studio.isDragging
                  ? "border-[#e5a243] bg-[#1e1a15]"
                  : "border-[#2a2520] bg-[#171513]"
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
              <div className="flex items-center gap-4">
                <img
                  src={studio.photoSrc}
                  alt="Selected reference portrait"
                  className="h-18 w-18 shrink-0 rounded-xl border border-[#322c25] object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#b5ab9c]">
                    Reference photograph
                  </p>
                  <p className="truncate text-sm font-medium text-[#f3ede2]">
                    {studio.photoLabel}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={studio.openFilePicker}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a332b] bg-[#211e1a] px-3 py-1.5 text-xs font-medium text-[#f3ede2] transition-colors hover:border-[#e5a243] hover:text-[#e5a243] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243]"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Upload photo</span>
                    </button>
                    {studio.isCustomPhoto && (
                      <button
                        type="button"
                        onClick={studio.resetPhoto}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#b5ab9c] transition-colors hover:text-[#f3ede2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Use sample</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
              {studio.uploadError && (
                <p role="alert" className="mt-3 text-xs text-[#f28b7d]">
                  {studio.uploadError}
                </p>
              )}
            </div>

            {selected ? (
              <div className="rounded-2xl border border-[#2a2520] bg-[#171513] p-5">
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-[#e5a243]">
                    Selected edition
                  </p>
                  <h2 className="font-display-darkroom text-2xl font-semibold text-[#f3ede2]">
                    {selected.name}
                  </h2>
                  <p className="max-w-[44ch] text-sm leading-relaxed text-[#b5ab9c]">
                    {selected.description}
                  </p>
                </div>

                {studio.generation.status === "queued" ? (
                  <div
                    role="status"
                    className="mt-5 rounded-xl border border-[#e5a243]/40 bg-[#201a12] p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#f3ede2]">
                        <Check
                          className="h-4 w-4 text-[#e5a243]"
                          aria-hidden="true"
                        />
                        <span>Prepared for {studio.generation.styleName}</span>
                      </div>
                      <span className="font-mono-label tabular-nums text-xs text-[#e5a243]">
                        #{studio.generation.jobId}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#b5ab9c]">
                      Your reference photograph and edition choice are locked.
                      Studio rendering starts as soon as generation workers are
                      connected.
                    </p>
                    <button
                      type="button"
                      onClick={studio.clearGeneration}
                      className="mt-3 text-xs font-medium text-[#e5a243] underline underline-offset-4 hover:text-[#f6c478] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243]"
                    >
                      Adjust selection
                    </button>
                  </div>
                ) : (
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={studio.startGeneration}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#e5a243] px-5 py-3.5 text-sm font-semibold text-[#16120c] transition-colors hover:bg-[#f0b45d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243]"
                    >
                      <span>Generate {selected.name}</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-[#2a2520] bg-[#171513] p-5 text-sm text-[#b5ab9c]">
                No portrait styles are currently active.
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-5">
            {selected && (
              <div className="relative overflow-hidden rounded-2xl border border-[#2d2822] bg-[#181614] p-3 sm:p-4">
                <div className="relative mx-auto aspect-square max-h-[430px] w-full overflow-hidden rounded-xl border border-[#2e2923] bg-[#0f0e0d]">
                  <StyleArtwork
                    slug={selected.slug}
                    name={selected.name}
                    imageUrl={selected.imageUrl}
                  />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#11100f]/90 via-[#11100f]/45 to-transparent" />
                  <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between gap-3">
                    <div className="flex items-center gap-2.5 rounded-xl border border-[#3a332b]/80 bg-[#151311]/90 p-1.5 pr-3 backdrop-blur-sm">
                      <img
                        src={studio.photoSrc}
                        alt=""
                        className="h-11 w-11 rounded-lg object-cover"
                      />
                      <div>
                        <p className="text-[11px] text-[#b5ab9c]">Input</p>
                        <p className="max-w-[16ch] truncate text-xs font-medium text-[#f3ede2]">
                          {studio.photoLabel}
                        </p>
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#3a332b]/80 bg-[#151311]/90 px-3 py-1.5 text-right backdrop-blur-sm">
                      <p className="font-mono-label text-[11px] uppercase tracking-wider text-[#e5a243]">
                        Style preview
                      </p>
                      <p className="text-xs font-semibold text-[#f3ede2]">
                        {selected.name}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div>
              <div className="mb-3 flex items-center justify-between">
                <p className="text-xs font-medium text-[#b5ab9c]">
                  Choose a portrait style
                </p>
                <span className="font-mono-label tabular-nums text-xs text-[#b5ab9c]">
                  {studio.styles.length} editions
                </span>
              </div>

              <div
                role="listbox"
                aria-label="Portrait styles"
                className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5"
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
                      className={`group flex flex-col overflow-hidden rounded-xl border p-1.5 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5a243] ${
                        isSelected
                          ? "border-[#e5a243] bg-[#211c15] shadow-[0_12px_28px_-14px_rgba(229,162,67,0.45)]"
                          : "border-[#2a2520] bg-[#171513] hover:border-[#4b4237]"
                      }`}
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-[#0f0e0d]">
                        <StyleArtwork
                          slug={style.slug}
                          name={style.name}
                          imageUrl={style.imageUrl}
                          className="transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                        {isSelected && (
                          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#e5a243] text-[#16120c]">
                            <Check className="h-3 w-3" aria-hidden="true" />
                          </span>
                        )}
                      </div>
                      <span
                        className={`mt-2 px-1 pb-0.5 text-xs leading-tight font-medium ${
                          isSelected ? "text-[#e5a243]" : "text-[#f3ede2]"
                        }`}
                      >
                        {style.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="mt-16 border-t border-[#26221d] pt-10">
          <div className="grid gap-8 md:grid-cols-3">
            <div className="space-y-2">
              <h3 className="font-display-darkroom text-xl font-semibold text-[#f3ede2]">
                Identity preserved
              </h3>
              <p className="text-sm leading-relaxed text-[#b5ab9c]">
                Every edition keeps your likeness, gaze, and facial proportions
                anchored while shifting medium, paper grain, light, and color.
              </p>
            </div>
            <div className="space-y-2">
              <h3 className="font-display-darkroom text-xl font-semibold text-[#f3ede2]">
                Zero prompt guesswork
              </h3>
              <p className="text-sm leading-relaxed text-[#b5ab9c]">
                Each style carries a calibrated studio recipe behind the scenes.
                Pick a direction by sight and name, never by writing prompts.
              </p>
            </div>
            <div className="space-y-2">
              <h3 className="font-display-darkroom text-xl font-semibold text-[#f3ede2]">
                Print-ready square frame
              </h3>
              <p className="text-sm leading-relaxed text-[#b5ab9c]">
                Composed in a balanced square format built for avatars, album
                sleeves, portfolios, and archival fine-art prints.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
