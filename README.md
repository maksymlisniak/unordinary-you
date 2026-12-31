# Unordinary You

Unordinary You turns your ideas and photos into illustrated work. In the Story Studio, describe a story and receive a comic book, a children’s book or a short motion story. Or choose one of three portrait styles on the landing page — Doodle You, Paper Cut Collage or Crayon — upload a photo of yourself, and receive a portrait in that style.

Sign in to create. Create with monthly credits. Your portraits and stories are kept in My creations (`/library`) until you delete them or your account.

Built with Astro, React, TypeScript, Tailwind CSS, daisyUI, Hono, Clerk, Cloudflare Workers, D1, Queues, R2, Images, Drizzle ORM, Bun, and fal. The story renderer runs on Google Cloud Run with Flask, Pillow, Chromium and FFmpeg.

## Examples

Each story below was made from a short text. [Read the books and watch the films on the site](https://unordinary-you.maxlisniak.com/examples).

<table>
  <tr>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/cow-concert/0.webp" width="190" alt="A conductor raises her baton beside a girl in a yellow coat"></a><br><strong>The Cow Who Wanted a Concert</strong><br>Comic book</td>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/red-door/0.webp" width="190" alt="A burglar shines a torch at a green parrot"></a><br><strong>Behind the Red Door</strong><br>Comic book</td>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/red-riding-hood/0.webp" width="190" alt="A girl in a red hood meets a wolf in a birch wood"></a><br><strong>Little Red Riding Hood</strong><br>Children’s book</td>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/pie/0.webp" width="190" alt="A bear looks at a pie in a felt kitchen"></a><br><strong>Who Ate My Pie?</strong><br>Children’s book</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/postman/poster.webp" width="390" alt="A clay postman cycles along the coast"></a><br><strong>The postman</strong><br>Motion story</td>
    <td align="center" valign="top"><a href="https://unordinary-you.maxlisniak.com/examples"><img src="./public/examples/dandelion/poster.webp" width="390" alt="A girl blows a dandelion under distant balloons"></a><br><strong>The dandelion</strong><br>Motion story</td>
  </tr>
</table>

Portraits come in three styles:

| Doodle You | Paper Cut Collage | Crayon |
| :---: | :---: | :---: |
| <img src="./public/images/portrait/doodle-you.webp" width="200" alt="Sample portrait in pen lines with marker accents"> | <img src="./public/images/portrait/paper-cut-collage.webp" width="200" alt="Sample portrait in layered cut paper"> | <img src="./public/images/portrait/crayon.webp" width="200" alt="Sample portrait in crayon"> |

## Project documentation

- [Architecture](./ARCHITECTURE.md): system boundaries, generation flow, credits, and privacy.
- [Story generation](./docs/story-generation.md) and [renderer runbook](./containers/story-renderer/README.md#deploy-the-renderer-to-cloud-run)
- [Glossary](./GLOSSARY.md): the project's domain language.
- [Reliability](./RELIABILITY.md): review and testing guidance for background processing and credits.
- [Agent guidelines](./AGENTS.md) and [local tickets](./tickets/README.md): development conventions and the private local ticket workflow.

## Local development

Requires Bun and Node.js 22.23.4 or newer. Copy `.env.example` to `.env` and `.dev.vars.example` to `.dev.vars`. Set the Clerk publishable and secret keys from the same Clerk environment to enable sign-in; keep secret keys out of Git. For generation tests, set `FAL_KEY` or `FAL_API_KEY` in `.dev.vars`; story creation also needs the renderer settings `STORY_RENDERER_URL` and `STORY_RENDERER_TOKEN`.

```sh
bun install
bun run build:client
bunx wrangler d1 migrations apply DB --local
bun run db:seed:generate
bunx wrangler d1 execute DB --local --file=src/server/db/seed.sql
bunx wrangler r2 object put unordinary-you-stories-dev/config/prompt-registry.json --local --file src/server/prompts/prompts.private.json --content-type application/json
bun run --bun astro dev --background
bun run worker
```

Open <http://localhost:4321>. Astro proxies `/api` to the Worker on port 8787. Local development uses a remote Cloudflare Images binding because the offline simulator does not render watermark overlays; sign in to Wrangler and make sure Images is available on your Cloudflare account. Images transformations can use your Cloudflare allowance or incur charges. Run the Worker without Wrangler’s `--local` flag, which overrides the remote binding and does not render watermark overlays. Stop the Worker with `Ctrl+C`; manage Astro with `bun run --bun astro dev status`, `logs`, or `stop`. The Worker serves the built website, so rebuild the client when checking it through Wrangler.

The public portrait catalogue in `src/shared/portrait.ts` defines the styles exposed by the UI. `bun run db:seed:generate` creates `src/server/db/seed.sql` from that catalogue. The seed updates D1 style metadata and deactivates retired styles while keeping their rows for existing generations.

Edit prompts for both studios in the Git-ignored `src/server/prompts/prompts.private.json`. Upload that file to the private R2 object `config/prompt-registry.json` in the matching environment. Both studios read the registry when starting a job and save the selected prompts with the job's input in R2. Updating prompts requires only replacing that R2 object. The SQL seed is for catalogue changes. The old portrait presets are archived locally under `src/server/prompts/archive/`.

For story creation, also start the renderer using the [local renderer setup](./containers/story-renderer/README.md#local-development).

## Background processing

The backend queues portrait generation using fal's GPT Image 2.5 Flare at low quality. It is designed to support other models and providers. The selected model is retained with each job.

Before generation, Cloudflare Images prepares the reference photo using the selected model’s supported format and size: the current model uses JPEG up to 1024 × 1024 pixels without cropping or enlarging. Reducing dimensions can reduce image-token usage; JPEG compression reduces transfer size but does not by itself guarantee fewer tokens. The prepared input is kept privately in R2 during processing and deleted after completion or a terminal failure. The generated portrait and a version with an Unordinary You watermark are stored privately until the owner deletes the portrait (`DELETE /api/generations/:id`) or their account (Clerk `user.deleted` webhook). Only the watermarked version is ever served; the original stays server-side. fal also processes the input and may retain data according to its own policies.

The queue checks pending results about every 10 seconds. A scheduled task recovers pending work after failures and cleans up unused objects. If a submission outcome is uncertain, it is not automatically sent again, avoiding a possible duplicate charge. Signed-in users can check their generation and view only their own watermarked portrait. Results do not expire; portraits that expired under the former 24-hour policy stay listed as “Expired”.

## Credits

Users receive 10 credits per UTC calendar month by default. Configure `MONTHLY_CREDITS` and the four generation costs (`PORTRAIT_CREDITS`, `COMIC_BOOK_CREDITS`, `CHILDRENS_BOOK_CREDITS`, `MOTION_STORY_CREDITS`) in `wrangler.jsonc`. Monthly allowance accepts zero. Generation costs must be positive integers. Allowance changes take effect when a user's next period is created. Price changes apply to new requests.

A reservation records the original cost and month. Completed creations spend it. Failed jobs and stories whose submission outcome is uncertain release it. Portraits whose submission outcome is uncertain keep their reservation. Unused credits expire at the end of the month.

## Application limits

| Area | Limit |
| --- | --- |
| User credits | 10 per UTC calendar month by default; 1 portrait / 5 comic / 4 children’s book / 4 motion story |
| fal submissions | 20 attempts per UTC day across all users per D1 database; set `FAL_DAILY_LIMIT` to change it or `0` to disable new paid generation |
| Reference photo | PNG, JPEG, or WebP; up to 15 MiB |
| Generated portraits | Original and watermarked version kept until the user deletes the portrait or their account |
| Recovery and cleanup | Scheduled every five minutes; completion and deletion can be delayed by failures |

Rejected and uncertain submissions count toward the fal limit; already submitted requests can still finish when the limit is set to zero. The D1 limit cannot control other applications or environments using the same fal key without sharing that database and configuration. fal generation and Cloudflare Images transformations, including reference preparation and watermarking, may incur charges.

## Pages and URLs

Both creation flows use the same scheme: the format or style is chosen on the landing page, the flow page reflects the step and selection in the query, each step is a browser history entry (back and forward move between steps), and results are addressable. A flow URL without a valid format or style returns to the landing page. The portrait page can also change the style itself; that replaces the current history entry instead of adding one.

| Path | Shows |
| --- | --- |
| `/` | Landing: story format cards and the portrait style cards (`/#portrait`) |
| `/examples` | Two finished stories of each type, to read and watch without signing in; static files in `public/examples/<slug>/`, listed in `src/client/lib/example-stories.ts` |
| `/story?format=<format>&step=<theme\|mood\|story\|photo>` | Story steps; `format` is `comicBook`, `childrensBook` or `motionStory`; without `step`, the theme step |
| `/story?format=<format>&step=result&result=<id>` | A story's progress or finished result |
| `/library` | My creations: the signed-in user's stories and portraits, newest first, 20 at a time with “Load more”, All / Stories / Portraits filters (`?filter=stories\|portraits`, `?pages=`) and delete |
| `/story?view=library` | Redirects to `/library` (older links) |
| `/portrait?style=<slug>&step=photo` | Portrait photo step; `/portrait?style=<slug>` (older links) opens the same step |
| `/portrait?style=<slug>&step=result&result=<id>` | A portrait's progress or finished result |
| `/about`, `/privacy` | Static pages |
| `/v1`, `/v2`, `/zine`, `/gallery`, `/darkroom` | Experimental landing pages; they redirect to `/` unless the client is built with `PUBLIC_SHOW_PORTRAIT_EXPERIMENTS` set |

Steps that need earlier input (for example, the story photo step without a story) open the earliest incomplete step. Starting a story or portrait replaces the photo step's history entry with the result, so Back does not return to a submitted form.

Before sign-in, both flows save one draft through the same store (`src/client/lib/signInDraft.ts`, lifecycle in `src/client/lib/flowState.ts`): the step, every choice (format or style, mood, theme, story text) and the photo, in IndexedDB pointed to by this tab's sessionStorage, for at most 30 minutes. After sign-in the flow restores the same step and values, then deletes the draft; it is also deleted when generation starts or the flow is reset, and is never restored after a switch to a different account.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Worker health check |
| `GET` | `/api/portrait-quiz` | Questions for the gated experimental landing pages |
| `GET` | `/api/styles` | List active portrait styles (no prompts) |
| `GET` | `/api/me` | Return the authenticated user's ID |
| `GET` | `/api/credits` | Current user's monthly balance, reset time and costs per format |
| `POST` | `/api/generations` | Reserve the portrait cost and queue a portrait for a style and photo |
| `GET` | `/api/generations` | Current user's portraits, newest first, one page at a time (`?limit=` 1–50, default 20; `?cursor=` from the previous page): `{ generations: [{ id, style: { slug, name }, status: processing\|ready\|failed\|expired, createdAt, hasResult }], nextCursor }` (`nextCursor` is null on the last page; no prompts, keys or provider ids; `private, no-store`) |
| `GET` | `/api/generations/:id` | Current user's portrait status |
| `GET` | `/api/generations/:id/preview` | Current user's watermarked portrait |
| `DELETE` | `/api/generations/:id` | Delete the current user's portrait and all its stored images: 204; 404 if not theirs or already gone; 409 while processing |
| `POST` | `/api/stories` | Reserve credits and queue a story (format, mood, theme, story, optional photo) |
| `GET` | `/api/stories` | Current user's stories with a summary (mood, theme, story preview, photo flag, created time), newest first, paged like `/api/generations`: `{ jobs, nextCursor }` |
| `GET` | `/api/stories/:id/file` | Current user's finished PDF or MP4 |
| `GET` | `/api/stories/:id/pages`, `/api/stories/:id/pages/:n` | Pages of a finished book or comic for the in-page reader |
| `GET` | `/api/stories/:id/thumbnail` | Small image of a finished story (book/comic cover or the film's first frame), ~240 px WebP via Images when available |
| `DELETE` | `/api/stories/:id` | Delete the current user's story and everything stored under `stories/<id>/`: 204; 404 if not theirs or already gone; 409 while in progress |
| `POST` | `/api/webhooks/clerk` | Clerk webhook (Svix-signed, no session): `user.deleted` purges the user's portraits, stories and credit records |

Portrait jobs live under `/api/generations` and story jobs under `/api/stories`; the names are kept for compatibility. The client `result=<id>` parameter is the `:id` of the matching endpoint.

The account, credits, generation and story endpoints require a Clerk session token. A generation request returns `402` when the available balance is below the request cost.

## Deleting creations and accounts

Users delete single items from My creations (inline confirm, optimistic removal). Deleting removes every stored object of the item and its D1 row; credits already spent stay spent. In-progress items cannot be deleted (409) so a running lease, provider submission or credit settlement is never cut off.

When a Clerk account is deleted, Clerk calls `POST /api/webhooks/clerk`. The Worker verifies the Svix signature with `CLERK_WEBHOOK_SIGNING_SECRET` and purges, in batches of 25 (follow-ups go through the generation queue), the user's portraits (input, original and watermarked images), stories (everything under `stories/<id>/`) and credit periods and reservations. Items still processing are deleted too and their storage is swept again 15 minutes later. Sign-in drafts live only in the browser, so there is nothing server-side to delete. Repeated deliveries are harmless.

Register the webhook in the Clerk dashboard for each instance (development and production): Webhooks → Add endpoint → URL `https://<worker-host>/api/webhooks/clerk`, subscribe to `user.deleted`, then copy the endpoint's Signing Secret. Locally put it in `.dev.vars` as `CLERK_WEBHOOK_SIGNING_SECRET` (use a tunnel such as `cloudflared` so Clerk can reach the dev server); in production run `wrangler secret put CLERK_WEBHOOK_SIGNING_SECRET --env production`. Without the secret the endpoint answers 503 and Clerk retries.

## Checks and deployment

```sh
bun test                         # free tests use temporary local D1 and R2
bun run lint
bunx tsc --noEmit
bun run build:client
bun run check:client-privacy     # check the client build for server-only prompts
bun run db:generate              # generate a migration
bun run db:seed:generate         # regenerate the portrait style seed from the public catalogue
```

The optional command below sends **one billable request** to fal. It checks generation and local storage with a substituted watermark transformation; it does not test the remote Cloudflare Images binding.

```sh
RUN_PAID_FAL_TEST=1 bun --env-file=.dev.vars test src/server/portrait/integration.test.ts
```

The Worker and the renderer deploy separately. For production setup and dependency order, see the [renderer runbook](./containers/story-renderer/README.md#deploy-the-renderer-to-cloud-run). The Wrangler `production` environment uses its own D1 database, queue and private `PORTRAITS` and `STORIES` R2 buckets. The Worker is named `unordinary-you-production`.

Apply D1 migrations with `bun run db:migrate:prod` before deploying the Worker, including the weighted credit reservation migration. Run `bun run dryrun:prod` to validate the build and bindings, then use `bun run deploy:prod` to publish. The production client build and Worker must use keys from the same Clerk production instance: `PUBLIC_CLERK_PUBLISHABLE_KEY` in the Workers Builds variables, `CLERK_PUBLISHABLE_KEY` in `wrangler.jsonc`, and the `CLERK_SECRET_KEY` Worker secret. `CLERK_AUTHORIZED_ORIGIN` is the only site origin whose sessions the API accepts.

Cloudflare Images is used for processing photos, watermarking portraits and resizing story thumbnails. The renderer handles storyboard splitting, PDFs and MP4s. See [Architecture](./ARCHITECTURE.md#cloudflare-images).
