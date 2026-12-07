# Unordinary You

Unordinary You is a portrait studio for turning an everyday photograph into an art-directed portrait. Explore a collection of creative styles, see how each one transforms a photo, and choose a direction for your own portrait.

## What you can do

- **Explore five portrait styles**, from a paper collage to a portrait made with colour and shadow.
- **Compare before and after** examples for each style. The examples feature either a man or a woman, chosen independently for each style when the page loads.
- **Choose a photo** from your device or drag it into the studio. Your selected photo is shown in a Polaroid-style preview.
- **Sign in** using Clerk when authentication is configured.

The site works on desktop and mobile. Its style catalogue is loaded from the server; if the catalogue is unavailable, the page displays an error instead of using an outdated local copy.

## Current status

The website is a **preview**. You can explore styles and select a photo, but the generation button does not yet create a real portrait. It shows a local preview of the intended workflow.

The generation backend has been built and tested separately. Connecting it to the website and adding a way to view generated portraits are still to do.

## How generation is intended to work

A generation request is placed in a queue and processed by an image provider. The current model is GPT Image 2.5 Flare at low quality, hosted by fal. The backend is designed so another provider or model can be added later.

The input photo is kept privately while the request is being processed and is deleted after completion or a terminal failure. The generated portrait is stored privately for approximately **24 hours**, then scheduled for deletion. Cleanup may take longer if a scheduled run or storage operation fails. fal also processes the input and may retain data according to its own policies.

If the outcome of a provider submission is uncertain, the backend does not automatically submit it again, avoiding a possible duplicate charge. Generation through fal is paid; cost varies with the model and request. The application allows up to 20 fal submission attempts per UTC day across all users by default. Change `FAL_DAILY_LIMIT` in the Worker variables to configure the limit; set it to `0` to disable new paid generation. Requests already submitted can still finish. Rejected or uncertain submissions count toward the limit. The limit is enforced by this application's D1 database: any other app or environment using the same fal key must share the same database and limit, or it can make additional requests.

## Run locally

You need Bun and a local Cloudflare development environment.

1. Install dependencies:

   ```sh
   bun install
   ```

2. Copy `.env.example` to `.env` and `.dev.vars.example` to `.dev.vars`. Add your Clerk keys to enable sign-in. For backend generation tests, add your fal key as `FAL_KEY` or `FAL_API_KEY` in `.dev.vars`. Keep secret keys out of Git.

3. Prepare the local database and styles:

   ```sh
   bunx wrangler d1 migrations apply DB --local
   bunx wrangler d1 execute DB --local --file=src/server/db/seed.sql
   ```

4. Start the website and Worker:

   ```sh
   bun run dev
   ```

   Astro runs in the background. Use `bun run astro dev status`, `bun run astro dev logs`, or `bun run astro dev stop` to manage it. The Worker runs in the foreground. You can also start them separately with `bun run client` and `bun run worker`.

Astro forwards requests for `/api` to the local Worker on port 8787. To view the website through the Worker, first build it with `bun run build:client`.

For deployment, create a Cloudflare D1 database, a private R2 bucket, and a queue; configure their bindings and the Clerk and fal credentials. The database ID in the checked-in configuration is a placeholder. Configure an R2 lifecycle rule as an additional safeguard for orphaned objects.

## Checks

```sh
bun run lint
bunx tsc --noEmit
bun test
bun run build:client
bun run check:client-privacy
```

The regular tests are free and use local test resources. The optional command below sends **one billable request** to fal and verifies that a generated image can be stored and the input removed:

```sh
RUN_PAID_FAL_TEST=1 bun --env-file=.dev.vars test src/server/generation/integration.test.ts
```

When updating the preset styles, run `bun run db:seed:generate` to regenerate the database seed. Review and apply database migrations separately before deploying schema changes.

## Built with

Astro, React, Hono, Bun, Cloudflare Workers, D1, R2 and Queues, Drizzle, Clerk, and fal.
