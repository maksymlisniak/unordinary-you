# Architecture

Unordinary You turns a reference photo and a selected portrait style into a watermarked profile picture. This describes the current code, not a guarantee of deployed configuration. [PRODUCT.md](./PRODUCT.md) describes the experience; [RELIABILITY.md](./RELIABILITY.md) guides changes to background and credit workflows.

## System overview

```mermaid
flowchart LR
  Browser -->|pages and React interactions| Astro[Astro static assets]
  Browser -->|API and Clerk session| Worker[Hono Worker]
  Worker --> D1[(D1: styles, jobs, credits)]
  Worker --> R2[(R2: private images)]
  Worker --> Images[Cloudflare Images]
  Worker --> Queue[Cloudflare Queue]
  Queue --> Worker
  Worker --> fal[fal generation API]
  Cron[Scheduled maintenance] --> Worker
```

Astro builds the site; the Worker serves the built assets and API. React components implement the interactive studio. Clerk authenticates account, credit, and generation requests. Public endpoints provide quiz and active style data. Style prompts stay server-side; the client privacy check scans the build for them.

## Generation lifecycle

1. The authenticated request supplies a UUID idempotency key, style and image. The API validates the request. The service records a generation in D1, reserves a monthly credit, prepares the reference image with Cloudflare Images, stores it in private R2, marks the job queued and sends a queue message.
2. The consumer claims queued work and reserves the daily fal submission quota before calling the provider. A known rejection fails the job and releases the credit. An uncertain submission becomes `unknown`; it is not automatically resubmitted and its credit remains reserved.
3. For an accepted submission, the provider request ID is stored and the queue checks its result. On success, Cloudflare Images applies a watermark; the original and watermarked outputs are stored in R2. The job becomes `completed` and its credit is committed. A token and lease guard processing transitions; they do not cancel external calls.
4. The owner can check status and retrieve the watermarked preview until expiry. Completed outputs expire approximately 24 hours after completion. Scheduled maintenance runs every five minutes to requeue eligible work, settle credits and clean referenced and orphaned objects. Failures can delay recovery or deletion.

D1, R2, the queue, Images and fal are separate boundaries; their operations are not one transaction. See the lifecycle and maintenance code for actual transitions and failure handling before changing them.

## Credits and privacy

Credits are tracked per authenticated user and UTC month. Reservations are linked to generations; completed jobs commit them, failed jobs release them, and uncertain submissions retain them. The configured allowance is captured when the period is created. The fal daily submission cap is separate and shared by users of the same D1 database.

Generation reads check ownership. Image responses are private and non-cacheable. R2 holds prepared inputs and generated outputs; fal also processes the input and has its own retention policies. Keep photos, credentials and private prompts out of logs and source control.

## Where to look

| Question | Starting point |
| --- | --- |
| Routes, queue and cron entry points | [src/server/index.ts](./src/server/index.ts) |
| Generation states and recovery | [service.ts](./src/server/generation/service.ts), [repository.ts](./src/server/generation/repository.ts), [retention.ts](./src/server/generation/retention.ts) |
| Credit reservations and allowance | [credits/index.ts](./src/server/credits/index.ts), [schema.ts](./src/server/db/schema.ts) |
| Provider and image preparation | [providers/](./src/server/providers/), [image-processing/](./src/server/image-processing/), [watermark/](./src/server/watermark/) |
| Quiz and style catalogue | [styles/](./src/server/styles/), [style-catalog.ts](./src/server/db/style-catalog.ts) |
| UI and studio state | [src/client/](./src/client/) |
| Bindings, limits and schedules | [wrangler.jsonc](./wrangler.jsonc), [README](./README.md) |

Update this document when the flow, ownership, retention or boundaries change. Check the actual environment and migration state before deploying.
