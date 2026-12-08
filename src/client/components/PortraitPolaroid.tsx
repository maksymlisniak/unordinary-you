import { Upload, X } from "lucide-react";
import type { usePortraitStudio } from "../lib/usePortraitStudio";

type Studio = ReturnType<typeof usePortraitStudio>;
type Props = {
  studio: Studio;
  phase: "reference" | "developing" | "ready";
  preview?: string | null;
  caption?: string;
};

export function PortraitPolaroid({ studio, phase, preview, caption }: Props) {
  const reference = phase === "reference";
  return <div className={`portrait-polaroid mx-auto mt-5 w-full max-w-[360px] ${phase === "developing" ? "portrait-polaroid-enter" : ""}`}>
    <input ref={studio.fileInputRef} type="file" disabled={!reference} accept="image/png,image/jpeg,image/webp" onChange={studio.handleInputChange} aria-label="Upload reference portrait" className="sr-only" />
    <div
      onDragOver={reference ? studio.handleDragOver : undefined}
      onDragLeave={reference ? studio.handleDragLeave : undefined}
      onDrop={reference ? studio.handleDrop : undefined}
      className={`portrait-polaroid-image ${studio.isDragging && reference ? "ring-2 ring-[#7a1c24]" : ""}`}
    >
      {phase === "developing" ? <div className="portrait-darkroom" aria-hidden="true"><span className="portrait-darkroom-glow" /></div>
        : phase === "ready" && preview ? <img className="portrait-develop" src={preview} alt="Your generated portrait with an Unordinary You watermark" />
        : studio.isCustomPhoto ? <img src={studio.photoSrc} alt="Your uploaded reference portrait" />
        : <button type="button" onClick={studio.openFilePicker} className="portrait-upload"><Upload size={27} aria-hidden="true" /><span className="font-display-zine text-xl font-bold">Add your photo</span><span className="text-sm text-[#62564d]">Choose a portrait or drag it here</span></button>}
    </div>
    <div className="portrait-polaroid-caption">
      <span className="min-w-0 truncate">{phase === "ready" ? (caption || "Your portrait") : phase === "developing" ? "Developing your profile picture" : studio.isCustomPhoto ? studio.photoLabel : "Your profile picture starts here"}</span>
      {reference && studio.isCustomPhoto && <span className="flex shrink-0 items-center gap-3"><button type="button" onClick={studio.openFilePicker} className="underline underline-offset-2">Replace</button><button type="button" onClick={studio.resetPhoto} className="inline-flex items-center gap-1 underline underline-offset-2"><X size={14} /> Remove</button></span>}
    </div>
    {reference && studio.uploadError && <p role="alert" className="mt-2 text-sm text-[#7a1c24]">{studio.uploadError}</p>}
  </div>;
}
