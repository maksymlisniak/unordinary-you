/** Available sample pairs. Add a style here only when both example images exist. */
const exampleSlugs = new Set([
  "paper-identity",
  "motion-poetry",
  "painted-reality",
  "dream-fragment",
  "chromatic-shadow",
]);

export function examplesForStyle(slug: string) {
  if (!exampleSlugs.has(slug)) return [];
  return ["woman", "man"].map((subject) => ({
    before: `/images/optimized/${subject}.webp`,
    after: `/images/optimized/${subject}-${slug}.webp`,
  }));
}
