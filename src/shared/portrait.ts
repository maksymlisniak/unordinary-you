/** Public portrait styles: names, copy and preview art only. `detail` is the landing card line; `description` also seeds the style catalogue. Prompts stay in the private registry. */
export const portraitStyles = [
  { slug: "doodle-you", name: "Doodle You", detail: "Loose pen lines with marker accents", description: "Loose pen lines and open hatching with a few playful marker accents.", image: "/images/portrait/doodle-you.webp" },
  { slug: "paper-cut-collage", name: "Paper Cut Collage", detail: "Layered paper with crisp cut edges", description: "Layered cardstock cut-outs with crisp edges and soft shadows.", image: "/images/portrait/paper-cut-collage.webp" },
  { slug: "crayon", name: "Crayon", detail: "Warm, waxy strokes on textured paper", description: "Warm, waxy crayon strokes on textured drawing paper.", image: "/images/portrait/crayon.webp" },
] as const;

export type PortraitStyleSlug = typeof portraitStyles[number]["slug"];
export const portraitStyleBySlug = (slug: string | null | undefined) => portraitStyles.find(style => style.slug === slug);
