INSERT INTO `portrait_styles` (
  `slug`,
  `name`,
  `description`,
  `prompt`,
  `sort_order`,
  `is_active`
) VALUES
  (
    'paper-identity',
    'Paper Identity',
    'A portrait crafted from layered newspaper clippings, textured paper, and typography.',
    'Transform the person in the reference image into a contemporary mixed-media collage portrait. Preserve their recognizable facial identity and distinctive features. Combine realistic facial details with torn paper layers, abstract editorial typography fragments, textured paper, subtle ink marks and asymmetrical composition. Use muted cream, charcoal and deep burgundy accents. Create a sophisticated independent art magazine aesthetic. Square composition, tactile textures, no readable text, no watermark.',
    1,
    1
  ),
  (
    'motion-poetry',
    'Motion Poetry',
    'A sharp face against blurred motion, as if time around the person has accelerated.',
    'Create an experimental editorial portrait of the person in the reference image, preserving their facial identity. Keep the central face sharply focused while introducing expressive long-exposure motion trails around the silhouette and background. Use subtle film grain, directional lighting, muted blue tones and warm amber highlights. Convey a sense of movement, introspection and urban energy. Contemporary analog photography aesthetic, square composition, no text or watermark.',
    2,
    1
  ),
  (
    'painted-reality',
    'Painted Reality',
    'A blend of realistic photography and expressive brushstrokes of paint.',
    'Create a contemporary fine-art portrait based on the reference person. Preserve their facial identity while blending realistic photographic details with expressive hand-painted brushstrokes. Introduce abstract cobalt blue, ivory and vermilion paint across the background and outer silhouette, keeping the eyes and central facial features clearly visible. Use authentic canvas textures and sophisticated editorial composition. Bold but refined, square format, no text or watermark.',
    3,
    1
  ),
  (
    'dream-fragment',
    'Dream Fragment',
    'A surrealist portrait with fragments of reflections.',
    'Reimagine the reference person in a surreal editorial portrait surrounded by floating fragments of reflective glass. Preserve their recognizable facial identity and natural proportions. Each reflective fragment reveals a slightly different angle, expression or atmospheric color. Use soft lavender shadows, silver reflections and pale daylight against a minimalist background. Create a dreamlike, visually striking yet elegant composition. Square format, realistic facial details, no text or watermark.',
    4,
    1
  ),
  (
    'chromatic-shadow',
    'Chromatic Shadow',
    'A minimalist portrait with multicolored shadows, reminiscent of an experimental album cover.',
    'Create a bold minimalist studio portrait of the reference person, preserving their facial identity. Illuminate the subject with overlapping colored lights that produce distinct cyan, coral and violet shadows. Use a clean monochromatic background, strong graphic composition, natural skin texture and contemporary fashion photography styling. The portrait should feel like an experimental indie album cover rather than a conventional studio headshot. Square composition, no typography, logos or watermark.',
    5,
    1
  )
ON CONFLICT(`slug`) DO UPDATE SET
  `name` = excluded.`name`,
  `description` = excluded.`description`,
  `prompt` = excluded.`prompt`,
  `sort_order` = excluded.`sort_order`,
  `is_active` = excluded.`is_active`,
  `updated_at` = CURRENT_TIMESTAMP;
