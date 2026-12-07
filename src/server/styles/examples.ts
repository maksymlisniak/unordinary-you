/** Available sample pairs. Add a style here only when both example images exist. */
const exampleSlugs = new Set([
  "paper-identity",
  "motion-poetry",
  "painted-reality",
  "dream-fragment",
  "chromatic-shadow",
  "quiet-light",
  "soft-canvas",
  "still-frame",
  "hidden-light",
]);

export function examplesForStyle(slug: string) {
  if (!exampleSlugs.has(slug)) return [];
  return (["woman", "man"] as const).map((subject) => ({
    subject,
    before: `/images/optimized/${subject}.webp`,
    after: `/images/optimized/${subject}-${slug}.webp`,
  }));
}
