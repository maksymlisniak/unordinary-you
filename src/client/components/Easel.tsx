import { useId, type HTMLAttributes, type ReactNode } from "react";

/** Wooden A-frame easel in a 100×150 box: rear leg, two splayed front legs, a ledge the art rests on, a top clamp and a floor shadow. */
export function EaselStand() {
  const id = useId().replace(/:/g, "");
  const wood = `url(#${id}w)`;
  return <svg className="portrait-easel-stand" viewBox="0 0 100 150" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={`${id}w`} x1="0" x2="1"><stop offset="0" stopColor="#8a5232" /><stop offset=".45" stopColor="#c08a5b" /><stop offset="1" stopColor="#97603b" /></linearGradient>
      <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#d4a273" /><stop offset=".35" stopColor="#b47c4f" /><stop offset="1" stopColor="#7d4a2c" /></linearGradient>
      <radialGradient id={`${id}s`}><stop offset="0" stopColor="#4a3626" stopOpacity=".32" /><stop offset="1" stopColor="#4a3626" stopOpacity="0" /></radialGradient>
    </defs>
    <ellipse cx="50" cy="146" rx="42" ry="3.2" fill={`url(#${id}s)`} />
    <path d="M49 6 L52 6 L58 140 L55.5 140 Z" fill="#7a4a2d" opacity=".75" />
    <path d="M47.6 2 L50.4 2 L21 145 L16.5 145 Z" fill={wood} />
    <path d="M49.6 2 L52.4 2 L83.5 145 L79 145 Z" fill={wood} />
    <path d="M47.6 2 L52.4 2 L52 8 L48 8 Z" fill="#6f4127" />
    <rect x="43" y="8" width="14" height="4.6" rx=".8" fill={`url(#${id}l)`} />
    <rect x="9" y="114.6" width="82" height="4.4" rx=".6" fill={`url(#${id}l)`} />
    <rect x="9" y="118.6" width="82" height="1.4" fill="#5e3820" opacity=".55" />
    <rect x="9" y="114.6" width="82" height=".6" fill="#f0c99d" opacity=".6" />
  </svg>;
}

/** An artwork on a wooden easel, cropped to the 3:4 of the generated portraits, over a beige panel, with the style name below. */
export function Easel({ image, name, eager = false }: { image: string; name: string; eager?: boolean }) {
  return <figure className="portrait-easel-card">
    <span className="portrait-easel"><span className="portrait-easel-frame"><EaselStand /><img src={image} alt={`${name} portrait example`} width={480} height={709} loading={eager ? "eager" : "lazy"} /></span></span>
    <figcaption>{name}</figcaption>
  </figure>;
}

/** The same easel holding a 3:4 canvas (the portrait model outputs 960 × 1280) for the photo, the work in progress and the result. */
export function EaselCanvas({ children, className = "", ...events }: { children: ReactNode; className?: string } & Pick<HTMLAttributes<HTMLDivElement>, "onDragOver" | "onDragLeave" | "onDrop">) {
  return <span className="portrait-easel portrait-easel--canvas"><span className="portrait-easel-frame"><EaselStand /><div className={`portrait-easel-canvas ${className}`} {...events}>{children}</div></span></span>;
}
