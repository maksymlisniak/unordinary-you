# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Individuals, creatives, and portrait seekers who want editorial, fine-art, or experimental portraits made from an everyday reference photograph without writing AI prompts.

## Product Purpose

Unordinary You transforms an ordinary personal photo into a curated, art-directed portrait edition. Visitors browse distinct signature styles, attach a reference photo (or test with the built-in sample portrait), choose a style, and launch portrait generation.

## Positioning

Instead of exposing raw prompt engineering or generic filter sliders, Unordinary You curates a small, cohesive set of art-directed portrait styles whose underlying generation prompts remain strictly server-side.

## Operating Context

- Desktop and mobile web visitors landing on the showcase/studio page.
- Signed-out visitors explore styles, preview their reference photo alongside a chosen style, and authenticate via Clerk when ready to generate.
- Style catalog is served by `GET /api/styles` (`id`, `slug`, `name`, `description`, `sortOrder`, `isActive`) and persisted in Cloudflare D1 (`portrait_styles`).

## Capabilities and Constraints

- **Style catalog privacy:** Style `prompt` strings must never be exposed in API responses, client bundles, DOM attributes, or UI copy.
- **Interactive style selection:** Visitors can select any active style and attach a reference portrait (file upload or sample portrait) directly in the first viewport before starting generation.
- **Placeholder imagery:** Until final rendered style sample photographs are added, each style renders a distinct, art-directed visual placeholder plate paired with its name and description.
- **Authentication:** Clerk (`PUBLIC_CLERK_PUBLISHABLE_KEY`) is optional in local starter mode and gates protected user endpoints (`/api/me`) when configured.
- **Unbuilt capability:** Server-side AI image generation endpoint is not yet implemented; the Generate action runs a client-side studio queue/preview state ready to connect to the future generation API.

## Brand Commitments

- **Name:** Unordinary You
- **Language:** English UI and copy.
- **Existing assets:** Sample reference portrait at `src/images/woman.png`.

## Evidence on Hand

- `src/images/woman.png` — square reference portrait photograph of a smiling woman in a café.
- Five seeded portrait styles in `src/server/db/seed.ts`: `Paper Identity`, `Motion Poetry`, `Painted Reality`, `Dream Fragment`, `Chromatic Shadow`.
- Missing assets: final rendered sample portrait images for each of the five styles (use bespoke visual placeholders until provided).

## Product Principles

- Keep the creative mechanism visible in the first viewport: reference portrait + curated style selection + immediate generation action.
- Protect proprietary prompts absolutely: only style names, descriptions, and visual previews belong in the browser.
- Treat every style as a distinct artistic edition, not an interchangeable thumbnail.
