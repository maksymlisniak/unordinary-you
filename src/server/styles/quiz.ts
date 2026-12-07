/** Public quiz: results reference catalog slugs; no generation prompts are exposed. */
export const portraitQuiz = {
  moods: [
    { id: "calm", number: "01", name: "Quiet", detail: "Soft, thoughtful, and easy to be in.", previewImage: "/images/moods/quiet.webp" },
    { id: "energy", number: "02", name: "Bold", detail: "Expressive, vivid, full of movement.", previewImage: "/images/moods/bold.webp" },
    { id: "mystery", number: "03", name: "Mysterious", detail: "Atmospheric, unexpected, a little surreal.", previewImage: "/images/moods/mysterious.webp" },
  ],
  directions: {
    calm: [
      { name: "Soft daylight", detail: "Natural light and gentle tones", slug: "quiet-light" },
      { name: "Painted canvas", detail: "Delicate brushstrokes and texture", slug: "soft-canvas" },
      { name: "Analog film", detail: "Warm grain and quiet moments", slug: "still-frame" },
    ],
    energy: [
      { name: "Light in motion", detail: "A sharp portrait with movement", slug: "motion-poetry" },
      { name: "Expressive paint", detail: "Bold colours and brushstrokes", slug: "painted-reality" },
      { name: "Coloured shadows", detail: "Graphic light and vivid hues", slug: "chromatic-shadow" },
    ],
    mystery: [
      { name: "Reflections", detail: "Fragments of a dream", slug: "dream-fragment" },
      { name: "Paper collage", detail: "Layers, texture and found shapes", slug: "paper-identity" },
      { name: "Light and shadow", detail: "A cinematic hint of the unknown", slug: "hidden-light" },
    ],
  },
} as const;
