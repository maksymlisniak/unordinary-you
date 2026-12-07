import { ArrowUpRight, Check, RotateCcw, Upload } from "lucide-react";

import type { PublicStyle } from "../lib/styles";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { AuthAction } from "./AuthAction";
import { StyleArtwork } from "./StyleArtwork";
import { VariantSwitcher } from "./VariantSwitcher";

export default function ZineLanding({
  initialStyles,
}: {
  initialStyles?: ReadonlyArray<PublicStyle>;
}) {
  const studio = usePortraitStudio(initialStyles);
  const selected = studio.selectedStyle;

  return (
    <div className="min-h-screen bg-[#f5efe4] text-[#181513]">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 border-b border-[#181513]/18 px-5 py-4 sm:px-8">
        <a
          href="/zine"
          className="font-display-zine text-lg font-extrabold tracking-tight text-[#181513] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#7a1c24]"
        >
          Unordinary You
        </a>
        <div className="flex items-center gap-3">
          <VariantSwitcher active="zine" tone="light" />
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

        <section className="grid border-b border-[#181513]/18 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.2fr)_minmax(0,0.95fr)] lg:divide-x lg:divide-[#181513]/18">
          <div className="min-w-0 py-6 lg:pr-6">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="font-display-zine text-sm font-bold uppercase tracking-wider text-[#524a42]">
                Style index
              </h2>
              <span className="font-mono-label tabular-nums text-xs text-[#524a42]">
                {studio.styles.length} styles
              </span>
            </div>

            {studio.styles.length === 0 ? (
              <p className="py-6 text-sm text-[#524a42]">
                No portrait styles available yet.
              </p>
            ) : (
              <div
                role="listbox"
                aria-label="Portrait styles"
                className="divide-y divide-[#181513]/12 border-y border-[#181513]/12"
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
                      className={`flex w-full min-w-0 items-center gap-3.5 px-2.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#7a1c24] ${
                        isSelected
                          ? "bg-[#7a1c24] text-[#fcf8f0]"
                          : "hover:bg-[#ebe2d2]"
                      }`}
                    >
                      <div className="h-12 w-12 shrink-0 overflow-hidden border border-[#181513]/20 bg-[#fcf8f0]">
                        <StyleArtwork
                          slug={style.slug}
                          name={style.name}
                          imageUrl={style.imageUrl}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display-zine text-base font-bold">
                          {style.name}
                        </p>
                        <p
                          className={`truncate text-xs ${
                            isSelected ? "text-[#f2dce0]" : "text-[#524a42]"
                          }`}
                        >
                          {style.description}
                        </p>
                      </div>
                      {isSelected && (
                        <Check
                          className="h-4 w-4 shrink-0 text-[#fcf8f0]"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="min-w-0 border-t border-[#181513]/18 py-6 lg:border-t-0 lg:px-7">
            {selected ? (
              <div className="flex flex-col gap-4">
                <div className="aspect-square w-full overflow-hidden border border-[#181513]/22 bg-[#fcf8f0] p-2">
                  <div className="h-full w-full overflow-hidden">
                    <StyleArtwork
                      slug={selected.slug}
                      name={selected.name}
                      imageUrl={selected.imageUrl}
                    />
                  </div>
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
                <div className="aspect-[4/3] w-full overflow-hidden border border-[#181513]/15 bg-[#efe6d6]">
                  <img
                    src={studio.photoSrc}
                    alt="Selected reference portrait"
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-xs font-medium text-[#524a42]">
                    {studio.photoLabel}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    {studio.isCustomPhoto && (
                      <button
                        type="button"
                        onClick={studio.resetPhoto}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#524a42] underline underline-offset-4 hover:text-[#181513] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={studio.openFilePicker}
                      className="inline-flex items-center gap-1.5 border border-[#181513]/30 bg-[#f5efe4] px-2.5 py-1 text-xs font-semibold text-[#181513] transition-colors hover:border-[#7a1c24] hover:text-[#7a1c24] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Replace</span>
                    </button>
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
                    onClick={studio.startGeneration}
                    className="flex w-full items-center justify-between bg-[#7a1c24] px-5 py-4 text-sm font-bold text-[#fcf8f0] transition-colors hover:bg-[#61151c] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24]"
                  >
                    <span>Generate {selected.name}</span>
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="pt-12">
          <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display-zine text-2xl font-extrabold text-[#181513]">
              Complete specimen sheet
            </h2>
            <span className="text-xs font-medium text-[#524a42]">
              Click any plate to load it on the press
            </span>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
            {studio.styles.map((style) => {
              const isSelected = style.slug === selected?.slug;
              return (
                <button
                  key={style.slug}
                  type="button"
                  onClick={() => studio.selectStyle(style.slug)}
                  className={`flex min-w-0 flex-col border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a1c24] ${
                    isSelected
                      ? "border-[#7a1c24] bg-[#fcf8f0]"
                      : "border-[#181513]/15 bg-[#fcf8f0]/70 hover:border-[#181513]/40"
                  }`}
                >
                  <div className="aspect-square w-full overflow-hidden border border-[#181513]/10">
                    <StyleArtwork
                      slug={style.slug}
                      name={style.name}
                      imageUrl={style.imageUrl}
                    />
                  </div>
                  <p className="mt-3 font-display-zine text-sm font-bold text-[#181513]">
                    {style.name}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#524a42]">
                    {style.description}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
