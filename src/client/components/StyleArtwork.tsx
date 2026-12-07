import { useId } from "react";

type StyleArtworkProps = {
  slug: string;
  name: string;
  imageUrl?: string;
  className?: string;
};

/**
 * Renders either a real style sample photograph or an art-directed SVG
 * specimen plate tailored to each style's visual grammar (never exposing prompts).
 */
export function StyleArtwork({
  slug,
  name,
  imageUrl,
  className = "",
}: StyleArtworkProps) {
  const uid = useId().replace(/:/g, "");

  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={`${name} portrait style sample`}
        className={`h-full w-full object-cover ${className}`}
        loading="lazy"
      />
    );
  }

  switch (slug) {
    case "paper-identity":
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <defs>
            <filter id={`grain-${uid}`}>
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.8"
                numOctaves="2"
                stitchTiles="stitch"
              />
              <feColorMatrix type="saturate" values="0" />
              <feComponentTransfer>
                <feFuncA type="table" tableValues="0 0.08" />
              </feComponentTransfer>
            </filter>
            <clipPath id={`paper-bust-${uid}`}>
              <path d="M204 82c-34 0-60 28-60 66 0 25 11 47 26 60-35 16-61 52-70 106h208c-9-54-35-90-70-106 15-13 26-35 26-60 0-38-26-66-60-66z" />
            </clipPath>
          </defs>
          <rect width="400" height="400" fill="#efe6d5" />
          <polygon points="0,38 256,0 294,234 0,270" fill="#e2d5bf" />
          <polygon points="172,28 400,6 400,326 144,292" fill="#d5c6ae" />
          <rect
            x="248"
            y="44"
            width="104"
            height="156"
            transform="rotate(-6 248 44)"
            fill="#6d1e27"
          />
          <polygon
            points="22,306 378,248 394,400 12,400"
            fill="#24201d"
            opacity="0.94"
          />
          <g opacity="0.24" fill="#231f1d">
            <rect x="42" y="54" width="92" height="7" rx="1" />
            <rect x="42" y="69" width="68" height="5" rx="1" />
            <rect x="42" y="80" width="108" height="5" rx="1" />
            <rect x="42" y="91" width="54" height="5" rx="1" />
          </g>
          <g clipPath={`url(#paper-bust-${uid})`}>
            <rect x="80" y="70" width="248" height="260" fill="#1e1b19" />
            <polygon points="196,76 314,76 314,328 214,328" fill="#3a332d" />
            <polygon
              points="132,124 274,104 260,188 142,202"
              fill="#f3ebdc"
              opacity="0.92"
            />
            <polygon points="198,108 274,104 260,188 202,194" fill="#d8cab4" />
            <polygon
              points="126,220 278,200 290,320 118,320"
              fill="#6d1e27"
              opacity="0.82"
            />
          </g>
          <line
            x1="28"
            y1="28"
            x2="82"
            y2="28"
            stroke="#6d1e27"
            strokeWidth="2.5"
          />
          <line
            x1="318"
            y1="370"
            x2="372"
            y2="370"
            stroke="#efe6d5"
            strokeWidth="2"
            opacity="0.65"
          />
          <rect
            width="400"
            height="400"
            filter={`url(#grain-${uid})`}
            pointerEvents="none"
          />
        </svg>
      );

    case "motion-poetry":
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <defs>
            <linearGradient id={`mp-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#101e2e" />
              <stop offset="62%" stopColor="#1b324b" />
              <stop offset="100%" stopColor="#3f2b1c" />
            </linearGradient>
            <radialGradient id={`mp-amber-${uid}`} cx="0.66" cy="0.36" r="0.54">
              <stop offset="0%" stopColor="#f3a847" stopOpacity="0.66" />
              <stop offset="55%" stopColor="#d97b2c" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#101e2e" stopOpacity="0" />
            </radialGradient>
            <filter id={`mp-blur-${uid}`}>
              <feGaussianBlur stdDeviation="14 0" />
            </filter>
          </defs>
          <rect width="400" height="400" fill={`url(#mp-bg-${uid})`} />
          <rect width="400" height="400" fill={`url(#mp-amber-${uid})`} />
          <g filter={`url(#mp-blur-${uid})`} opacity="0.76">
            <rect
              x="16"
              y="88"
              width="360"
              height="20"
              rx="10"
              fill="#5b84b4"
            />
            <rect
              x="54"
              y="132"
              width="326"
              height="34"
              rx="17"
              fill="#e9a148"
            />
            <rect
              x="12"
              y="188"
              width="368"
              height="26"
              rx="13"
              fill="#355a84"
            />
            <rect
              x="44"
              y="240"
              width="342"
              height="46"
              rx="23"
              fill="#79a1ce"
            />
            <rect
              x="82"
              y="304"
              width="294"
              height="32"
              rx="16"
              fill="#d97b2c"
            />
          </g>
          <path
            d="M202 86c-36 0-64 29-64 68 0 28 12 52 30 66-36 16-62 54-70 106h208c-8-52-34-90-70-106 18-14 30-38 30-66 0-39-28-68-64-68z"
            fill="#0c1520"
          />
          <path
            d="M204 94c28 0 50 24 50 58 0 23-9 43-24 55l-26-4V94z"
            fill="#1f344b"
            opacity="0.7"
          />
          <circle
            cx="202"
            cy="152"
            r="52"
            fill="none"
            stroke="#f5ba68"
            strokeWidth="1.75"
            opacity="0.75"
          />
          <circle
            cx="202"
            cy="152"
            r="72"
            fill="none"
            stroke="#7da6d4"
            strokeWidth="1"
            opacity="0.35"
          />
        </svg>
      );

    case "painted-reality":
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <rect width="400" height="400" fill="#f3ede0" />
          <path
            d="M20 92 C108 46, 224 62, 376 34 L384 134 C242 158, 128 144, 16 176 Z"
            fill="#1f4ab8"
          />
          <path
            d="M36 254 C148 214, 274 234, 382 192 L390 310 C278 340, 134 328, 28 354 Z"
            fill="#d94227"
          />
          <path
            d="M78 158 C178 122, 294 130, 348 160 L328 248 C250 218, 148 232, 68 216 Z"
            fill="#faf6ed"
            opacity="0.94"
          />
          <path
            d="M200 84c-35 0-61 28-61 65 0 26 11 49 27 63-34 14-58 48-66 96h200c-8-48-32-82-66-96 16-14 27-37 27-63 0-37-26-65-61-65z"
            fill="#18181b"
          />
          <path
            d="M204 92c27 0 47 23 47 56 0 22-9 41-22 52-10-4-20-6-25-6V92z"
            fill="#2d3c6b"
            opacity="0.72"
          />
          <path
            d="M266 68 C314 112, 338 172, 354 246"
            stroke="#1f4ab8"
            strokeWidth="22"
            strokeLinecap="round"
            fill="none"
            opacity="0.75"
          />
          <path
            d="M52 292 C104 276, 152 288, 186 312"
            stroke="#faf6ed"
            strokeWidth="12"
            strokeLinecap="round"
            fill="none"
            opacity="0.8"
          />
        </svg>
      );

    case "dream-fragment":
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <defs>
            <linearGradient id={`df-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f1edf9" />
              <stop offset="55%" stopColor="#dcd6ea" />
              <stop offset="100%" stopColor="#c0b7d8" />
            </linearGradient>
            <linearGradient id={`df-shard-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#a79bc8" stopOpacity="0.42" />
            </linearGradient>
          </defs>
          <rect width="400" height="400" fill={`url(#df-bg-${uid})`} />
          <circle cx="200" cy="176" r="112" fill="#ccc2e3" opacity="0.58" />
          <path
            d="M200 92c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 92h196c-8-46-32-78-64-92 15-13 26-35 26-60 0-36-26-64-60-64z"
            fill="#4b4364"
            opacity="0.92"
          />
          <polygon
            points="62,68 158,42 138,164 44,142"
            fill={`url(#df-shard-${uid})`}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          <polygon
            points="248,50 356,88 318,210 230,166"
            fill={`url(#df-shard-${uid})`}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          <polygon
            points="80,224 176,190 192,314 62,334"
            fill={`url(#df-shard-${uid})`}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          <polygon
            points="232,216 348,238 310,350 216,304"
            fill={`url(#df-shard-${uid})`}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
        </svg>
      );

    case "chromatic-shadow":
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <rect width="400" height="400" fill="#17171a" />
          <g style={{ mixBlendMode: "screen" }}>
            <path
              d="M174 94c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 92h196c-8-46-32-78-64-92 15-13 26-35 26-60 0-36-26-64-60-64z"
              fill="#22d3ee"
              opacity="0.88"
            />
            <path
              d="M226 94c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 92h196c-8-46-32-78-64-92 15-13 26-35 26-60 0-36-26-64-60-64z"
              fill="#fb7185"
              opacity="0.86"
            />
            <path
              d="M200 114c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 92h196c-8-46-32-78-64-92 15-13 26-35 26-60 0-36-26-64-60-64z"
              fill="#8b5cf6"
              opacity="0.84"
            />
          </g>
          <path
            d="M200 96c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 92h196c-8-46-32-78-64-92 15-13 26-35 26-60 0-36-26-64-60-64z"
            fill="#111114"
          />
          <path
            d="M200 102c28 0 50 23 50 56 0 22-9 41-22 52h-28V102z"
            fill="#1f1f24"
          />
        </svg>
      );

    default:
      return (
        <svg
          viewBox="0 0 400 400"
          role="img"
          aria-label={`${name} style preview`}
          className={`h-full w-full ${className}`}
        >
          <rect width="400" height="400" fill="#232220" />
          <circle cx="200" cy="160" r="96" fill="#3a3733" />
          <path
            d="M200 98c-34 0-60 28-60 64 0 25 11 47 26 60-32 14-56 46-64 90h196c-8-44-32-76-64-90 15-13 26-35 26-60 0-36-26-64-60-64z"
            fill="#e6dfd3"
          />
        </svg>
      );
  }
}
