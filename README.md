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

The initial migration includes the preset styles. When the API is unavailable, the client uses a built-in fallback catalog. For a new deployment, create a separate Cloudflare D1 database and replace the placeholder database ID. Set `CLERK_PUBLISHABLE_KEY` as a Worker variable and `CLERK_SECRET_KEY` as a Worker secret; provide `PUBLIC_CLERK_PUBLISHABLE_KEY` during the Astro build.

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
