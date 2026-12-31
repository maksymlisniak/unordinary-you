# Architecture

Unordinary You creates watermarked portraits and illustrated stories. This document describes the application and its deployment configuration. See [Product](./PRODUCT.md) for user flows and [Reliability](./RELIABILITY.md) for background-work review.

## System overview

```mermaid
flowchart LR
  Browser -->|Site assets and authenticated API| Worker[Cloudflare Worker · Hono]
  Browser --> Clerk[Clerk]
  Worker --> D1[(D1 · jobs, styles, credits)]
  Worker --> R2[(Private R2 · inputs and results)]
  Worker --> Images[Cloudflare Images · transforms]
  Worker --> Queue[Cloudflare Queue]
  Queue --> Worker
  Cron[Scheduled handler] --> Worker
  Worker --> fal[fal generation API]
  Worker -->|HTTPS multipart with shared bearer token| Renderer[Cloud Run · story-renderer]
  Renderer -->|ZIP, PDF or MP4| Worker
```

Astro builds the site into static assets served by the Worker. React implements the four interactive studios (see [GLOSSARY.md](./GLOSSARY.md)): portrait, comic, children's book and motion story. Clerk authenticates account and generation requests. Public endpoints expose quiz and style catalogue data. They all load prompts from the same private R2 registry, `config/prompt-registry.json`. Its Git-ignored source is `src/server/prompts/prompts.private.json`. The client privacy check scans the build for prompt leaks.

| Durable data | Where it lives |
| --- | --- |
| Portrait state, provider request ID, lease and object keys | D1 `portrait_generations` |
| Story stage, status, lease, retry time and short library summary | D1 `story_jobs` |
| Monthly allowance, original generation cost and settlement status | D1 `credit_periods` and `credit_reservations` |
| Number of AI requests per UTC day, for all users together | D1 `fal_daily_usage` |
| Portrait inputs with prompt snapshots, original results and watermarked results | Private R2 `PORTRAITS` bucket |
| Shared prompt registry, story input snapshots, receipts of AI requests, intermediate artifacts and exports | Private R2 `STORIES` bucket |
| Work notifications with a job ID and optional kind | Cloudflare Queue. D1 and R2 hold recoverable job state. |

## Server modules

Each folder in `src/server` has one responsibility. Other code uses the module and does not repeat its work. `bun run lint` checks the imports, the queries and the names of tables and hosts. The rules are in [eslint.config.js](./eslint.config.js), and the reasons are in [ADR 0001](./docs/adr/0001-server-module-boundaries.md).

| Module | What it does | What it must not know |
| --- | --- | --- |
| [providers/](./src/server/providers/) | Talks to AI providers: models, addresses, keys, requests, results, downloads and what a model costs us | Stories, portraits, credits, limits, D1, R2 |
| [limits/](./src/server/limits/) | Counts AI requests per day for all users and stops at the limit | Providers, stories, portraits, credits |
| [credits/](./src/server/credits/) | Everything a user pays: allowance, reservation, settlement and the credit tables | Story and portrait tables, providers, limits |
| [story/](./src/server/story/) | Plans, stages, jobs and files of stories, and deleting a story | Provider addresses and keys, credit tables, `portrait/` |
| [portrait/](./src/server/portrait/) | Jobs, files and settings of portraits, and deleting a portrait | Provider addresses and keys, credit tables, `story/` |
| [image-processing/](./src/server/image-processing/) | Prepares reference photos and thumbnails through the Images binding | Stories, portraits, credits, limits, providers |
| [deletion.ts](./src/server/deletion.ts) | Runs an account purge by calling the modules | Tables and storage keys of the modules |
| [log.ts](./src/server/log.ts) | Writes structured logs with safe error codes | The other modules |

`story/` and `portrait/` choose a model by its name in [providers/models.ts](./src/server/providers/models.ts). Their queries are in their `repository.ts`. Smaller modules are `styles/`, `watermark/`, `prompts/`, `middlewares/`, `webhooks/` and `db/`.

## Portrait lifecycle

1. An authenticated request supplies an idempotency key, a style and a reference photo. The Worker resolves the style prompt from the shared registry, creates a D1 job, reserves the configured cost and normalizes the photo through Cloudflare Images. It stores the photo and rendered prompt in one private R2 object before queuing the job.
2. The Worker claims the job and counts the request against the daily limit before starting paid work. It submits the saved prompt, stores the provider request ID and polls for the result. Portraits queued before the switch retain their D1 style prompt. A confirmed failure returns the credits. A portrait with an uncertain submission remains `unknown` with its credits reserved.
3. On success, the Worker watermarks the result through Cloudflare Images and saves both versions in R2. The portrait repository publishes the final state and settles the reservation in one guarded D1 transaction. Owner deletion reconciles any outstanding reservation on a legacy terminal row before removing it. The owner can retrieve the watermarked version. Completed portraits stay in storage until deletion. Rows already expired under the earlier policy stay expired.

## Story lifecycle

1. The Worker validates the chosen format, mood and text, snapshots the required templates from the shared registry, and normalizes the optional reference photo. It creates an `uploading` job and reserves its cost in one D1 batch, writes the input snapshot to R2, then sets the job to `pending` and queues it. Each user can have one active story.
2. The queue consumer leases a stage, sends its AI requests through `providers/`, polls them using receipts in R2, and asks the renderer to split or export artifacts when required. Completed artifacts act as checkpoints. The scheduled Worker runs every five minutes and requeues eligible work.
3. When the export is ready, the Worker marks the job `ready` and commits the reservation in the same D1 batch. A `failed` or `unknown` story releases its credits. The owner can open previews and download the PDF or MP4 through the Worker. See [Story generation](./docs/story-generation.md) for stages and failure handling.

## Cloudflare to Cloud Run

The Worker reads the inputs for the current stage from R2 and sends a synchronous HTTPS request to the renderer configured by `STORY_RENDERER_URL`. Each request uses multipart form data and `Authorization: Bearer <STORY_RENDERER_TOKEN>`. The Cloud Run service accepts requests at the platform layer, and Flask checks the shared secret before handling render requests. `GET /health` is public.

| Endpoint | Worker sends | Renderer returns |
| --- | --- | --- |
| `POST /split` | Story format, a storyboard image and, for motion stories, the number of `shots` (four if absent) | ZIP containing one frame per picture |
| `POST /render` for books | Format, plan, cover and either comic pages or split frames | PDF from Chromium |
| `POST /render` for motion stories | Format, split frames, music and the number of `shots` | MP4 from FFmpeg |

The renderer processes each request in temporary storage and returns bytes on the same connection. The Worker saves them to R2 before advancing D1. The renderer has no D1 or R2 bindings, and job status and retries stay in Cloudflare. The Worker rejects redirects, bounds input artifacts to 30 MiB total and the response to 16 MiB, and aborts its request after 120 seconds. A timeout can lead to another render attempt if the Worker has no stored checkpoint. Cloud Run's 180-second request timeout is a separate limit.

The Worker and the renderer deploy separately. Cloud Build builds the renderer image, Artifact Registry stores it, and `gcloud run deploy` creates a Cloud Run revision. Secret Manager supplies the renderer token on Google Cloud, and the same value is configured as a Worker secret. See the [Cloud Run runbook](./containers/story-renderer/README.md#deploy-the-renderer-to-cloud-run).

## Cloudflare Images

The `IMAGES` binding is configured for development and production. It normalizes portrait photos and optional story photos, watermarks finished portraits, and resizes story thumbnails to WebP. Thumbnails can fall back to their original image if the transform fails. Image storage stays in private R2.

The Cloud Run renderer currently splits storyboards and assembles PDFs and videos from prepared artifacts. Keep the Images binding for the current photo and portrait paths. Removing it would require equivalent normalization, watermarking and thumbnail handling behind the Worker. Images transforms on R2 bytes are available on the Cloudflare Images Free plan, subject to its transformation limits. [Images binding](https://developers.cloudflare.com/images/optimization/binding/) · [Pricing](https://developers.cloudflare.com/images/pricing/)

## Credits and privacy

The default allowance is 10 credits per UTC month. The default generation costs are 1 for a portrait, 5 for a comic book, 4 for a children's book and 4 for a motion story. The Worker exposes the current prices in `GET /api/credits`. D1 records each month's original allowance and each reservation's original amount. Changing the prices affects new requests. Changing the monthly allowance affects new periods. Existing jobs and reservations keep their original values. The daily limit (`FAL_DAILY_LIMIT`) covers AI requests in general, whichever provider serves them. All users who share the database share it.

Owner checks protect creation data and files. Asset responses use private, non-cacheable headers. Deletion removes the job's objects and row. fal receives generation inputs, and Cloud Run receives only the artifacts it needs to render. Their HTTP calls, queue delivery, and R2 writes are separate from D1 transactions.

## Deleting an account

Clerk calls the webhook when a user deletes their account. The Worker then purges the account:

1. One run deletes up to 25 portraits and up to 25 stories. For each item, the files go first and the row last. If a run stops halfway, the row still shows what is left.
2. If a run deleted 25 of either kind, more may be left. The Worker sends a follow-up message to the queue, and the next run continues.
3. When a run deletes fewer than 25 of both kinds, it also deletes the user's credit records.
4. An item can still be in progress when it is deleted, and its job may write another file afterwards. The Worker therefore also sends a sweep message with the IDs of these items, delayed by 15 minutes. It deletes any late files and then starts a normal run again.

If a run fails, the webhook answers 503 and Clerk calls again. A purge message that fails is retried after 60 seconds. Repeating a purge is safe.

[deletion.ts](./src/server/deletion.ts) decides the order and sends the messages. [portrait/deletion.ts](./src/server/portrait/deletion.ts) and [story/deletion.ts](./src/server/story/deletion.ts) delete their own rows and files, also when an owner deletes one item. `credits/` deletes the credit records.

## Client flows

The landing page (`/`) offers story formats and portrait styles. `/story` and `/portrait` open the chosen studio and keep the selection, step and result in the URL (`?format=|style=`, `step=`, `result=`) with one history entry per step; `src/client/lib/flowState.ts` holds this scheme, the sign-in draft lifecycle and the account-switch handling shared by all studios. [StoryStudio.tsx](./src/client/components/StoryStudio.tsx) owns the state of the three story studios; [FormatStudio.tsx](./src/client/components/story/FormatStudio.tsx) shows the one of the chosen format ([ComicStudio.tsx](./src/client/components/story/ComicStudio.tsx), [ChildrensBookStudio.tsx](./src/client/components/story/ChildrensBookStudio.tsx), [MotionStoryStudio.tsx](./src/client/components/story/MotionStoryStudio.tsx)), turns its steps and opens its result. Every studio has the same [StudioHeader.tsx](./src/client/components/StudioHeader.tsx): progress and account. Sign-in drafts are per tab, kept in the browser for at most 30 minutes, and never sent to the server. The portrait studio ([PortraitStudio.tsx](./src/client/components/PortraitStudio.tsx)) is one scene: [usePortraitGeneration.ts](./src/client/lib/usePortraitGeneration.ts) owns the job (submit, resume, poll), [EaselPicture.tsx](./src/client/components/portrait/EaselPicture.tsx) what stands on the easel, and [pencilSketch.ts](./src/client/lib/pencilSketch.ts) draws the waiting sketch from the photo on the device. Its result links to My creations. The signed-in header on the other pages links to My creations (`/library`, [CreationsLibrary.tsx](./src/client/components/CreationsLibrary.tsx); `/story?view=library` redirects there). It merges `GET /api/stories` and `GET /api/generations` into one gallery sorted by date (created_at, then id) with filters for all, books, comics, motion stories and portraits; the story formats share one source and are filtered in the client. Each card ([CreationCard.tsx](./src/client/components/CreationCard.tsx)) has a 3:4 picture (story thumbnail or watermarked portrait via owner-only endpoints, else a placeholder naming the state), the format or style name, one line from a story's theme or summary, the date, a link to the flow's result URL and a confirmed Delete. Failed and expired portraits also offer “Make again”, which only opens the portrait studio at the photo step with the same style. Both endpoints use keyset pagination (opaque cursor of `createdAt:id`, ordered `created_at DESC, id DESC`, indexed on `(user_id, created_at, id)`), so pages stay stable when new items arrive. The client ([creationPages.ts](./src/client/lib/creationPages.ts)) keeps one cursor per source, shows only entries whose merged order is certain, buffers the rest, and on “Load more” fetches from whichever source bounds the merge; polling re-reads each source's first page. Filter and loaded page count live in the URL (`?filter=`, `?pages=`). The story list reads a short summary stored in D1 at creation (theme, 300-character preview, photo flag); full inputs, photos and prompt snapshots stay in private R2.

## Where to look

| Question | Starting point |
| --- | --- |
| Routes, queue and cron entry points | [src/server/index.ts](./src/server/index.ts) |
| Story stages and renderer requests | [jobs.ts](./src/server/story/jobs.ts), [repository.ts](./src/server/story/repository.ts), [pipeline.ts](./src/server/story/pipeline.ts), [app.py](./containers/story-renderer/app.py) |
| Generation states and recovery | [service.ts](./src/server/portrait/service.ts), [repository.ts](./src/server/portrait/repository.ts), [retention.ts](./src/server/portrait/retention.ts) |
| Credit reservations and allowance | [credits/index.ts](./src/server/credits/index.ts), [schema.ts](./src/server/db/schema.ts) |
| Daily limit on AI requests | [limits/index.ts](./src/server/limits/index.ts) |
| Deleting one item or an account | [deletion.ts](./src/server/deletion.ts), [portrait/deletion.ts](./src/server/portrait/deletion.ts), [story/deletion.ts](./src/server/story/deletion.ts), [webhooks/clerk.ts](./src/server/webhooks/clerk.ts) |
| Log format and safe error codes | [log.ts](./src/server/log.ts) |
| AI models and requests | [models.ts](./src/server/providers/models.ts), [index.ts](./src/server/providers/index.ts), [fal/adapter.ts](./src/server/providers/fal/adapter.ts) |
| Image preparation and watermark | [image-processing/](./src/server/image-processing/), [watermark/](./src/server/watermark/) |
| Quiz and style catalogue | [styles/](./src/server/styles/), [style-catalog.ts](./src/server/db/style-catalog.ts) |
| UI and studio state | [src/client/](./src/client/), [flowState.ts](./src/client/lib/flowState.ts), [signInDraft.ts](./src/client/lib/signInDraft.ts) |
| Bindings, limits and schedules | [wrangler.jsonc](./wrangler.jsonc), [README](./README.md) |

Update this document when the flow, ownership, retention or boundaries change. Describe how the system works now; leave out change history, release status, revision names and check results. Check the actual environment and migration state before deploying.
