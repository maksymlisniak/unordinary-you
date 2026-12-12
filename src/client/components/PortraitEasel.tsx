import { Upload, X } from "lucide-react";
import type { usePortraitStudio } from "../lib/usePortraitStudio";
import { EaselCanvas } from "./Easel";

type Studio = ReturnType<typeof usePortraitStudio>;
type Props = { studio: Studio; phase: "reference" | "loading" | "developing" | "ready"; preview?: string | null };

/** One easel follows the portrait from upload through the work in progress to the finished, watermarked picture. */
export function PortraitEasel({ studio, phase, preview }: Props) {
  const reference = phase === "reference";
  return <div className="portrait-easel-stage mx-auto mt-5 w-full max-w-[380px]">
    <input ref={studio.fileInputRef} type="file" disabled={!reference} accept="image/png,image/jpeg,image/webp" onChange={studio.handleInputChange} aria-label="Upload reference portrait" className="sr-only" />
    <EaselCanvas className={studio.isDragging && reference ? "ring-2 ring-[#7a1c24]" : ""}
      onDragOver={reference ? studio.handleDragOver : undefined} onDragLeave={reference ? studio.handleDragLeave : undefined} onDrop={reference ? studio.handleDrop : undefined}>
      {phase === "loading" ? <div className="portrait-easel-loading" role="img" aria-label="Loading your portrait" />
        : phase === "developing" ? <PortraitSketch />
        : phase === "ready" && preview ? <><PortraitSketch hidden /><img className="portrait-reveal" src={preview} alt="Your generated portrait with an Unordinary You watermark" /></>
        : studio.isCustomPhoto ? <img src={studio.photoSrc} alt="Your uploaded reference portrait" />
        : <button type="button" onClick={studio.openFilePicker} className="portrait-upload"><Upload size={24} aria-hidden="true" /><span className="font-display-zine text-lg font-bold">Add your photo</span><span className="text-xs text-[#62564d]">Choose a portrait or drag it here</span></button>}
    </EaselCanvas>
    {reference && studio.isCustomPhoto && <p className="mt-3 flex items-center justify-center gap-4 text-sm"><button type="button" onClick={studio.openFilePicker} className="underline underline-offset-2">Replace photo</button><button type="button" onClick={studio.resetPhoto} className="inline-flex items-center gap-1 underline underline-offset-2"><X size={14} aria-hidden="true" /> Remove</button></p>}
    {reference && studio.uploadError && <p role="alert" className="mt-2 text-sm text-[#7a1c24]">{studio.uploadError}</p>}
  </div>;
}

/** Loose pencil lines of a head and shoulders drawn onto a primed canvas, then soft washes; loops gently while the portrait is made. */
function PortraitSketch({ hidden = false }: { hidden?: boolean }) {
  return <div className="portrait-sketch" role={hidden ? undefined : "img"} aria-label={hidden ? undefined : "Your portrait is being drawn on the canvas"} aria-hidden={hidden || undefined}>
    <svg viewBox="0 -14 100 133" focusable="false" aria-hidden="true">
      <g className="portrait-sketch-wash">
        <ellipse cx="50" cy="42" rx="15" ry="18" fill="#e9c9a8" />
        <path d="M14 119 C16 82 32 70 50 70 C68 70 84 82 86 119 Z" fill="#b9c7cf" />
        <path d="M34 38 C33 22 42 18 50 18 C60 18 68 23 66 38 C62 30 56 27 48 28 C42 29 37 33 34 38 Z" fill="#8e6a52" />
      </g>
      <g className="portrait-sketch-lines" fill="none" stroke="#5b4a3d" strokeLinecap="round" strokeLinejoin="round">
        <path pathLength="1" style={{ ["--d" as string]: "0s" }} d="M50 23 C61 23 66 32 65.5 43 C65 54 58 61 50 61 C42 61 35 54 34.5 43 C34 32 39 23 50 23" />
        <path pathLength="1" style={{ ["--d" as string]: ".5s" }} d="M33.5 39 C32 22 43 16 51 17 C61 18 69 25 66.5 40" />
        <path pathLength="1" style={{ ["--d" as string]: ".9s" }} d="M45 60 L44.5 69 M55 60 L55.5 69" />
        <path pathLength="1" style={{ ["--d" as string]: "1.2s" }} d="M13 119 C15 84 31 72 44.5 69 M55.5 69 C69 72 85 84 87 119" />
        <path pathLength="1" style={{ ["--d" as string]: "1.6s" }} d="M43 42 h3 M54 42 h3 M50 45 L49 50 L51 50 M46 54 C48 55.5 52 55.5 54 54" />
      </g>
    </svg>
  </div>;
}
