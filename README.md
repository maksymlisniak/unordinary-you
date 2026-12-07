# Unordinary You

Unordinary You is a portrait studio for exploring art-directed transformations of a reference photo. The current experience showcases five styles with before-and-after examples, lets visitors choose a style and upload a photo, and provides a preview of the generation flow. **Image generation is not connected yet**: the queue shown in the interface is local UI state and does not create an image.

## Stack

- Astro and React for the client; Tailwind CSS and DaisyUI for styling.
- Hono on Cloudflare Workers for the API, with D1 and Drizzle for the style catalog.
- Clerk for authentication; Bun for dependencies, scripts and tests.

## Getting started

Install dependencies with `bun install`. Copy `.env.example` to `.env` and `.dev.vars.example` to `.dev.vars`; fill in the Clerk keys when using authentication. Never commit secret keys. Without Clerk configuration, the sign-in action is unavailable.

Start the Astro development server with `bun run client`. It runs in the background; use `bun run astro dev status`, `bun run astro dev logs`, and `bun run astro dev stop` to manage it. Run `bun run worker` in another terminal for the API, or use `bun run dev` to start both. Astro proxies `/api` to the Worker on port 8787. The Worker serves the built client, so run `bun run build:client` before checking it through Wrangler.

The local D1 binding is configured in `wrangler.jsonc`. Apply migrations with:

```sh
bunx wrangler d1 migrations apply DB --local
```

Seed the preset styles with `bunx wrangler d1 execute DB --local --file=src/server/db/seed.sql`. The client loads styles from the API and shows an error when the catalog is unavailable. Edit the server-side style catalog and prompts, then run `bun run db:seed:generate` to regenerate the Wrangler seed SQL. For a new deployment, create a separate Cloudflare D1 database and replace the placeholder database ID. Set `CLERK_PUBLISHABLE_KEY` as a Worker variable and `CLERK_SECRET_KEY` as a Worker secret; provide `PUBLIC_CLERK_PUBLISHABLE_KEY` during the Astro build.

## Project layout

- `src/client/pages/` contains Astro routes. `/` uses Zine; `/zine`, `/gallery`, and `/darkroom` retain the design variants.
- `src/client/components/` and `src/client/lib/` contain the React studio and client state.
- `src/server/` contains the Hono Worker, style API, authentication and D1 schema/migrations.
- `public/images/` contains source images; `public/images/optimized/` contains the WebP files used by the site.
- `PRODUCT.md` describes the product and visual direction.

The style examples are selected independently for each style on page load. Each before-and-after pair uses the same subject.

## Checks

```sh
bun run lint
bunx tsc --noEmit
bun test
bun run build:client
```

Generate migrations after schema changes with `bun run db:generate`. Review migrations before applying them to any remote database. Format supported files with `bun run prettify`.

## Portrait generation backend

The internal `generationLifecycle(env)` module creates an idempotent job for an authenticated user and enqueues it. The Worker delegates queue delivery and scheduled recovery to the same lifecycle module. Its D1 transitions, R2 object operations and queue publishing are internal adapters. No public generation endpoint or result viewer is implemented yet. Configure a private R2 bucket `unordinary-you-portraits`, a Cloudflare Queue `unordinary-you-generation`, D1, and the `FAL_KEY` Worker secret before deployment. For local development add `FAL_KEY` or `FAL_API_KEY` to `.dev.vars`. Apply migrations before starting the Worker. Set an R2 lifecycle rule as a safety net for orphaned objects.

Inputs are held temporarily in private R2 while the job runs and deleted on completion or terminal failure. Outputs are retained for 24 hours, then removed by the five-minute scheduled cleanup (actual deletion can be delayed by scheduling or failures). The fal provider also processes the input and may retain data according to its own terms. Queue messages are at-least-once: database state prevents repeat submissions; if a submission outcome is uncertain, it is marked `unknown` and is not automatically retried to avoid duplicate charges. Scheduled maintenance polls pending jobs approximately every five minutes and retries cleanup; it also scans R2 for unreferenced objects older than 24 hours plus the processing lease. Individual cleanup failures do not stop other jobs. Model metadata and token pricing live in `src/server/providers/fal/models.ts`; the example cost is an estimate, not a fixed fee.

Run the free integration test with `bun test src/server/generation/integration.test.ts`. It uses local Miniflare D1 and R2 and a simulated provider. To run the paid fal end-to-end test, use `RUN_PAID_FAL_TEST=1 bun --env-file=.dev.vars test src/server/generation/integration.test.ts`. This submits one real, billable image edit and stores the result only in temporary local test storage. The paid test is skipped by default.

The active generation model defaults to the ID in `src/server/generation/config.ts`; override it with the Worker variable `PORTRAIT_MODEL_ID`. Each provider owns its model catalog and adapter under `src/server/providers/`; register new providers in `src/server/providers/index.ts`. Each job retains its selected model ID so configuration changes do not switch in-flight jobs. Keep existing model definitions available while jobs using them are pending.
