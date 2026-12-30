import type { HTMLAttributes, ImgHTMLAttributes, ReactNode } from "react";

/** The photographed easel: transparent, with a blank 3:4 canvas on its ledge. The canvas position is set in global.css (.portrait-easel-frame). */
const easelImage: ImgHTMLAttributes<HTMLImageElement> = {
  src: "/images/portrait/easel-v1.webp", width: 760, height: 1221, alt: "", "aria-hidden": true, draggable: false,
  // Without the picture, keep its space but not the browser's broken-image box; the plain canvas stays usable.
  onError: event => { event.currentTarget.style.visibility = "hidden"; },
};

/** The easel holding a 3:4 canvas (the portrait model outputs 960 × 1280) for the photo, the work in progress and the result. */
export function EaselCanvas({ children, className = "", ...events }: { children: ReactNode; className?: string } & Pick<HTMLAttributes<HTMLDivElement>, "onDragOver" | "onDragLeave" | "onDrop">) {
  return <span className="portrait-easel"><span className="portrait-easel-frame">
    <img className="portrait-easel-stand" {...easelImage} />
    <div className={`portrait-easel-canvas ${className}`} {...events}>{children}</div>
    {/* The same picture cut down to its clamp, so the clamp also holds a photo or a result. */}
    <img className="portrait-easel-clamp" {...easelImage} />
  </span></span>;
}
