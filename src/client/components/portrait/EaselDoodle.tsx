import { useEffect, useRef } from "react";

/** A face in the hand of the doodles on the wall, one line after another, with the time each takes. Drawn on the easel's canvas, 371 × 530. */
const lines: ReadonlyArray<readonly [path: string, ms: number, colour?: string]> = [
  ["M112 214C108 268 134 326 184 328C236 328 262 272 260 212", 480],
  ["M112 216C92 178 104 120 146 112C158 84 214 78 234 106C272 112 284 172 260 214C254 190 244 172 230 160C206 178 158 182 138 164C124 178 116 196 112 216", 780],
  ["M150 110C160 122 172 128 188 128M214 98C208 110 212 124 224 132M122 146C126 136 134 130 142 128", 270],
  ["M111 222C94 214 88 244 104 258C108 262 114 260 116 256M261 220C278 212 284 242 268 256C264 260 260 260 257 254", 300],
  ["M136 204C144 194 156 194 164 201M206 201C214 194 228 194 236 204", 180],
  ["M150 219C155 219 155 233 150 233C145 233 145 219 150 219ZM222 219C227 219 227 233 222 233C217 233 217 219 222 219Z", 210],
  ["M187 226C182 242 176 254 190 256", 150],
  ["M152 280C166 304 208 304 222 278", 240],
  ["M130 262L138 252M138 268L147 256M224 268L233 256M233 270L242 258", 210, "#a5343c"],
  ["M160 324C160 344 158 354 150 362M214 322C214 342 216 354 224 362", 210],
  ["M150 362C98 374 62 400 54 466M224 362C276 374 308 400 318 466M150 362C164 396 210 396 224 362", 660],
  ["M100 466C102 446 104 436 108 426M272 466C270 446 268 436 264 426", 210],
  ["M186 452C164 436 160 416 173 413C181 411 186 419 186 425C187 418 193 410 201 413C214 418 208 438 186 452", 330, "#a5343c"],
  ["M302 128L306 112L311 128L326 133L311 138L306 154L302 138L287 133ZM64 176L67 165L71 176L82 179L71 183L67 194L64 183L53 179Z", 360, "#c8992d"],
];
const lift = 60, rest = 1500, fade = 350;

/** Draws the face with a pen, over and over, for as long as a portrait is being opened. Without motion it is simply there. */
export function EaselDoodle() {
  const drawing = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = drawing.current;
    const pen = svg?.querySelector<SVGGElement>(".scene-pen");
    if (!svg || !pen || typeof pen.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const paths = [...svg.querySelectorAll<SVGPathElement>(".scene-line")];
    const drawn = lines.reduce((sum, [, ms]) => sum + ms + lift, 0), duration = drawn + rest + fade;
    const timing = { duration, iterations: Infinity };
    const moves: Keyframe[] = [];
    let at = 0;
    const animations = paths.map((path, index) => {
      const ms = lines[index][1], length = path.getTotalLength(), steps = Math.ceil(ms / 40);
      for (let step = 0; step <= steps; step++) {
        const { x, y } = path.getPointAtLength(length * step / steps);
        moves.push({ offset: (at + ms * step / steps) / duration, transform: `translate(${x}px, ${y}px)`, opacity: 1 });
      }
      const start = at / duration, end = (at + ms) / duration;
      at += ms + lift;
      // A round line end shows even before its line does, so the line is hidden until its turn.
      return path.animate([
        { offset: 0, strokeDashoffset: 1, opacity: 0 }, { offset: start, strokeDashoffset: 1, opacity: 0 }, { offset: start, strokeDashoffset: 1, opacity: 1 },
        { offset: end, strokeDashoffset: 0, opacity: 1 }, { offset: 1 - fade / duration, strokeDashoffset: 0, opacity: 1 }, { offset: 1, strokeDashoffset: 0, opacity: 0 },
      ], timing);
    });
    const last = moves[moves.length - 1].transform;
    animations.push(pen.animate([...moves, { offset: Math.min(1, (drawn + 250) / duration), transform: last, opacity: 0 }, { offset: 1, transform: last, opacity: 0 }], timing));
    return () => animations.forEach(animation => animation.cancel());
  }, []);
  return <svg ref={drawing} className="scene-doodle" viewBox="0 0 371 530" preserveAspectRatio="none" aria-hidden="true">
    {lines.map(([path, , colour = "#2a2018"]) => <path key={path} className="scene-line" pathLength="1" d={path} stroke={colour} />)}
    <g className="scene-pen"><g transform="rotate(38)">
      <path d="M0 0L-4 -13H4Z" fill="#2a2018" /><path d="M-4 -13H4L9 -30H-9Z" fill="#d8cdbb" /><path d="M-9 -30H9V-128Q0 -136 -9 -128Z" fill="#892c32" /><path d="M-9 -30H-4V-130L-9 -128Z" fill="#ffffff38" /><path d="M-9 -44H9V-49H-9Z" fill="#5f1b21" />
    </g></g>
  </svg>;
}
