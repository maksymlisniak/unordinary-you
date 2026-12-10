# Unordinary You

Unordinary You creates personalized profile pictures for social media from an everyday photo. Answer two questions to discover one of nine creative styles, compare before-and-after examples, and upload a photo on desktop or mobile.

Sign in to create and download your profile picture with an Unordinary You watermark. Once it is ready, see how it looks in an example social profile.

Built with Astro, React, TypeScript, Tailwind CSS, daisyUI, Hono, Clerk, Cloudflare Workers, D1, Queues, R2, Images, Drizzle ORM, Bun, and fal.

Licensed under the [MIT License](LICENSE).

## Project documentation

- [Architecture](./ARCHITECTURE.md): system boundaries, generation flow, credits, and privacy.
- [Glossary](./GLOSSARY.md): the project's domain language.
- [Reliability](./RELIABILITY.md): review and testing guidance for background processing and credits.
- [Agent guidelines](./AGENTS.md) and [local tickets](./tickets/README.md): development conventions and the private local ticket workflow.

## Local development

Requires Bun and Node.js 22.23.4 or newer. Copy `.env.example` to `.env` and `.dev.vars.example` to `.dev.vars`. Set the Clerk publishable and secret keys from the same Clerk environment to enable sign-in; keep secret keys out of Git. For generation tests, set `FAL_KEY` or `FAL_API_KEY` in `.dev.vars`.

```sh
bun install
bun run build:client
bunx wrangler d1 migrations apply DB --local
test -e src/server/db/style-prompts.private.json || cp src/server/db/style-prompts.example.json src/server/db/style-prompts.private.json
bun run db:seed:generate
bunx wrangler d1 execute DB --local --file=src/server/db/seed.private.sql
bun run --bun astro dev --background
bun run worker
```

Open <http://localhost:4321>. Astro proxies `/api` to the Worker on port 8787. Local development uses a remote Cloudflare Images binding because the offline simulator does not render watermark overlays; sign in to Wrangler and make sure Images is available on your Cloudflare account. Images transformations can use your Cloudflare allowance or incur charges. Run the Worker without Wrangler’s `--local` flag, which overrides the remote binding and does not render watermark overlays. Stop the Worker with `Ctrl+C`; manage Astro with `bun run --bun astro dev status`, `logs`, or `stop`. The Worker serves the built website, so rebuild the client when checking it through Wrangler.

For a fresh clone, replace the placeholder prompts in the private prompts file with your own, then regenerate the seed. The setup command does not overwrite an existing private file. The private prompts and generated seed are ignored by Git. The website loads styles from D1 through the Worker. If the style catalogue is unavailable, it displays an error. When editing preset styles, run `bun run db:seed:generate` to regenerate the database seed.

## Background processing

The backend queues portrait generation using fal's GPT Image 2.5 Flare at low quality. It is designed to support other models and providers. The selected model is retained with each job.

Before generation, Cloudflare Images prepares the reference photo using the selected model’s supported format and size: the current model uses JPEG up to 1024 × 1024 pixels without cropping or enlarging. Reducing dimensions can reduce image-token usage; JPEG compression reduces transfer size but does not by itself guarantee fewer tokens. The prepared input is kept privately in R2 during processing and deleted after completion or a terminal failure. The generated portrait and a version with an Unordinary You watermark are stored privately for approximately 24 hours, then scheduled for deletion. Scheduled cleanup can be delayed by failures. fal also processes the input and may retain data according to its own policies.

The queue checks pending results about every 10 seconds. A scheduled task recovers pending work after failures and cleans up unused objects. If a submission outcome is uncertain, it is not automatically sent again, avoiding a possible duplicate charge. Signed-in users can check their generation and view only their own watermarked portrait. Results remain available for approximately 24 hours.

## Credits

Each signed-in user receives credits per UTC calendar month: set `MONTHLY_CREDITS` in `wrangler.jsonc` (default: `5`). A non-negative whole number is required; `0` grants no credits for newly created periods. The allowance is fixed when each user’s monthly period is first created, so configuration changes apply to new periods and do not alter existing balances. A portrait reserves one credit while it is being created. Successful saved portraits use one credit; an unsuccessful generation releases it. Unused credits do not roll over. A request with an uncertain submission outcome keeps its reservation for review instead of risking a second paid request. An in-progress portrait belongs to the month it was started, including when it finishes in the next month. Existing portraits created before credits were added are not charged retroactively.

## Application limits

| Area | Limit |
| --- | --- |
| User credits | `MONTHLY_CREDITS` per UTC calendar month (default 5); 1 per completed portrait |
| fal submissions | 20 attempts per UTC day across all users per D1 database; set `FAL_DAILY_LIMIT` to change it or `0` to disable new paid generation |
| Reference photo | PNG, JPEG, or WebP; up to 15 MiB |
| Generated portraits | Original and watermarked version retained for approximately 24 hours |
| Recovery and cleanup | Scheduled every five minutes; completion and deletion can be delayed by failures |

Rejected and uncertain submissions count toward the fal limit; already submitted requests can still finish when the limit is set to zero. The D1 limit cannot control other applications or environments using the same fal key without sharing that database and configuration. fal generation and Cloudflare Images transformations, including reference preparation and watermarking, may incur charges.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Worker health check |
| `GET` | `/api/portrait-quiz` | Questions and portrait directions |
| `GET` | `/api/styles` | List active styles and their available before-and-after examples |
| `GET` | `/api/me` | Return the authenticated user's ID |
| `GET` | `/api/credits` | Current user's monthly balance and reset time |
| `POST` | `/api/generations` | Reserve a credit and queue a portrait |
| `GET` | `/api/generations/:id` | Current user's portrait status |
| `GET` | `/api/generations/:id/preview` | Current user's watermarked portrait |

The account, credits and generation endpoints require a Clerk session token. A generation request returns `402` when no monthly credits are available.

## Checks and deployment

```sh
bun test                         # free tests use temporary local D1 and R2
bun run lint
bunx tsc --noEmit
bun run build:client
bun run check:client-privacy     # check the client build for server-only prompts
bun run db:generate              # generate a migration
bun run db:seed:generate         # regenerate the style seed
```

The optional command below sends **one billable request** to fal. It checks generation and local storage with a substituted watermark transformation; it does not test the remote Cloudflare Images binding.

```sh
RUN_PAID_FAL_TEST=1 bun --env-file=.dev.vars test src/server/generation/integration.test.ts
```

The default configuration uses separate development resource names. The `production` environment points to the created `unordinary-you` D1 database, R2 bucket, and queue. Use `bun run db:migrate:prod` to apply production migrations, `bun run dryrun:prod` to build and check the production Worker, and `bun run deploy:prod` to deploy it. The Worker is named `unordinary-you-production` by Wrangler. Set the intended Clerk publishable key for the client build and configure matching Clerk and fal Worker credentials for the production environment. Seed production D1 with `src/server/db/seed.private.sql` (which contains private prompts) and configure an R2 lifecycle rule as an additional safeguard for orphaned objects. For a different account, create its resources and update the production database ID.
