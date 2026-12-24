# Story generation architecture

How the Story Studio turns a user's story into a comic book, a children's book
or a motion story. The same private R2 prompt registry serves stories and portraits. Each job saves its own prompt snapshot.

## Shared flow

```
Browser ──POST /api/stories──► Worker (Hono) ──► D1 story_jobs + R2 input snapshot
                                   │
                                   └─► Queue message ──► processStory (one stage per run)
                                                            │
                                     fal (LLM / image / audio)   story-renderer container
                                                            │
                                   R2 stage outputs ──► export (PDF or MP4) ──► GET /api/stories/:id/file
```

1. **Request.** The signed-in client sends `id` (client-generated UUID, makes
   retries idempotent), `format`, `mood`, the story text, an optional theme and
   an optional photo. The Worker validates lengths, mood and photo, then:
   - reserves the story's format cost from the `COMIC_BOOK_CREDITS`,
     `CHILDRENS_BOOK_CREDITS`, or `MOTION_STORY_CREDITS` Wrangler variable
     in the same D1 batch that creates the job;
   - snapshots the prompt registry for that format and mood, so a running job
     never sees later registry edits;
   - normalizes the photo through Cloudflare Images (JPEG, max 1024 px);
   - inserts the job as `uploading`, writes the input snapshot to R2, flips the
     job to `pending` and sends a queue message. Response: `202 { id }`.
   - Only one active story per user is allowed.
2. **Processing.** Each queue delivery runs `processStory`, which leases the
   job and works on **one stage** and reschedules itself. A stage is a group of
   tasks that depend only on earlier stages, so accepted fal jobs can run concurrently:
   - **fal tasks**: every task in the group without a receipt is submitted in
     the same run, and its fal request ID is stored as an R2 receipt
     (`<task>-request`). Later runs (every ~10 s) poll all receipts and save each
     finished result. The stage advances when every task's output is in R2;
   - a **renderer call** (`/split` or `/render`) whose output is saved to R2.
   A task whose output already exists in R2 is skipped, so every stage is
   resumable from the most recent checkpoint. A renderer request can run again if the response was lost before the checkpoint write.
3. **Finish.** After `export`, the job becomes `ready` and the credits are
   committed in the same D1 batch. `failed` or `unknown` releases them. The client polls
   `GET /api/stories` every 5 s and downloads the result from
   `GET /api/stories/:id/file`.

### Models and services

| Role | Service |
| --- | --- |
| Story planning | fal `openrouter/router/openai/v1/chat/completions` (OpenAI-compatible), model `openai/gpt-5.4-mini` |
| Images | fal `openai/gpt-image-2.5/flare/text-to-image`, or `/edit` when a reference image or photo is attached |
| Music | fal `fal-ai/ace-step/prompt-to-audio`, 16 s, instrumental |
| Split, PDF, MP4 | `containers/story-renderer` (Flask + Pillow, headless Chromium, FFmpeg) |

### The reference sheet

Every format generates a **reference sheet** right after the
plan: one square image (1536×1536) holding a full-body turnaround of the main
character, expression close-ups, outfit and accessory details, secondary
characters, key props, an environment study and palette swatches, with no text.
The sheet is drawn from the plan's `cast`: every listed character or animal
appears on it with its stated species, and nothing else is invented. It is attached to every later image request (via the `/edit` endpoint) so faces,
clothes, props and palette stay consistent. When the user uploads a photo, it
is attached **only** to the reference request, which translates the likeness
(face shape, hairstyle, skin tone, distinguishing features) into the chosen
style's medium. Later images receive only the stylized sheet, never the raw
photo, so faces are not copied with photographic texture.

### The plan

Every format starts with a `plan` stage. The request carries a strict JSON schema
for the format (`planSchema`, sent as `response_format`) and is routed only to
providers that support it. The schema fixes the fields, the scene count and the
`panel` and `side` values. `parsePlan` is the final validator and also checks
lengths, unique names and balloon slots, and known speakers:

- `title`, `language` (the story's language) and `visualIdentity` (shared art
  direction reused by every image so the look stays consistent);
- `cast`: every recurring or speaking character, main character first, each
  with a unique `name`, a `look` that starts with the exact species or kind, and
  an optional `role` (a blank one is dropped). The story's key and absurd
  elements stay literal. Scene visuals refer to cast members by name and species. The reference and every image
  prompt receive the cast list; with a photo, the likeness belongs to the
  first cast member;
- `cover` (books) or `music` (motion story);
- `scenes`: 2 for a comic, 4 for the other formats.

Over-long comic balloons are clipped instead of rejected, so the paid plan isn't
lost. When the plan has a `cast`, every comic balloon needs a `speaker` that
names a cast member (matched case-insensitively and normalized to the cast
spelling); unknown speakers reject the plan. `parsePlan` also accepts stored plans
without `cast` and `speaker`.

A rejected plan is requested again, up to 3 submissions per story. Each one has
its own R2 receipt (`plan-request`, `plan-2-request`, `plan-3-request`). Before
asking again, the Worker writes a rejection marker (`plan-rejected`,
`plan-2-rejected`, `plan-3-rejected`) holding a reason code. The first name
without a marker is the current submission, so the markers are the durable count
and a rejected result isn't read again. After the third rejection the job becomes
`failed`. Every submission counts toward the daily fal limit; the user's credits
are reserved once per story.

## Comic book: a cover and two comic pages

Stages: `plan → reference → [cover ‖ page-1 ‖ page-2] → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | Cast plus 2 scenes, each with panel instructions and up to 6 balloons (`panel` 1–3, `side` left/right, `speaker`, one per slot) | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| cover ‖ page-1 ‖ page-2 | In parallel: the portrait cover and two three-panel pages (1024×1536 each), all edited from the reference | `cover`, `page-1`, `page-2` |
| export | Renderer `/render`: 6×9 in PDF with the cover and title, then each page with HTML speech balloons placed by panel and side | PDF |

The reference image keeps the character consistent across the cover and pages.
Dialogue is lettered by the renderer, not drawn by the image model, so text is
always legible and in the story's language. Each page prompt lists the strip,
side and speaker of every balloon, so the image model puts that speaker on the
balloon's side, facing the listener, with empty space above the head. The
renderer (PDF) and the viewer place each balloon at the top of its strip on
that side, with the tail leaning down toward the speaker.

## Children's book: a cover and four illustrated pages

Stages: `plan → reference → [cover ‖ storyboard] → split → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | 4 scenes, each with illustration instructions and up to 400 characters of prose | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| cover ‖ storyboard | In parallel: the portrait cover (1024×1536) and **one** square image (1536×1536) holding all four illustrations as quadrants, both edited from the reference | `cover`, `storyboard` |
| split | Renderer `/split`: fits the board to 1536×1536 and crops four 768×768 frames | `split` (frames) |
| export | Renderer `/render`: 6×9 in PDF with the cover and title, then one page per frame with its prose | PDF |

Drawing the four scenes in one image keeps style and characters consistent and
costs one image call instead of four.

## Motion story: a 16-second film with music

Stages: `plan → reference → [storyboard ‖ music] → split → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | 4 scenes, each a single visual moment, plus music direction | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| storyboard ‖ music | In parallel: one 16:9 image (2560×1440) with four quadrants edited from the reference, and a 16 s instrumental track from the plan's music direction | `storyboard`, `music` |
| split | Renderer `/split`: four 1280×720 frames | `split` |
| export | Renderer `/render`: FFmpeg animates each frame with an eased Ken Burns zoom, cross-fades them (0.9 s) into a 1280×720, 30 fps MP4, adds the music and an "Unordinary You" wordmark | MP4 |

There is no cover; the plan's `music` field replaces it.

## Reliability

- **Leases.** A job is leased for 3 minutes per run; only the lease holder can
  write its state.
- **Duplicate-submission guard.** Submissions within a stage are sent one at a
  time. While a POST is in flight the job is `submitting` and `provider_id`
  names that task (`plan-2` or `plan-3` for a regenerated plan). A job found in `submitting` without that task's R2 receipt
  becomes `unknown` instead of resubmitting paid work.
- **Retries.** Non-submission errors retry with backoff up to 5 attempts, then
  `failed`. Polling and download errors reuse the same receipt and never submit
  again; only a completed plan that fails validation leads to a new submission. fal 4xx responses other than 408 fail immediately. 408, 5xx and network errors can leave the submission `unknown`.
- **Timeouts.** A fal request still queued after 2 hours fails.
- **Daily fal limit.** `FAL_DAILY_LIMIT` caps submissions per UTC day across
  all users. A job that reaches it waits until UTC midnight and keeps its
  stage; tasks already submitted keep being polled.
- **Recovery.** The scheduled handler (every 5 min) picks up due jobs whose
  queue message was lost.
- **Privacy.** Inputs, the prompt snapshot and intermediate files stay in the
  private R2 bucket. The API serves finished exports and viewer assets only to their owner. Logs never contain request or response
  bodies.

### Logs

`src/server/story/log.ts` writes structured entries with an `event`, the job ID
when known and, inside a run, the format, stage and task. Failures, retries and terminal
failures use `console.error`; milestones use `console.info`. Routine polls are
not logged.

| Event | Meaning |
| --- | --- |
| `story_submission_accepted` | fal accepted a request; includes its request ID |
| `story_stage_completed`, `story_ready` | A stage or the whole story finished |
| `story_plan_rejected` | A plan failed validation: `reason`, `generation` (1–3), `regenerate`, `refused` and, for chat completions results, `finishReason` (`length` means a truncated answer; unlisted values are `unknown`) |
| `story_attempt_failed` | A run failed: `attempt`, `final`, error type and code, and `httpStatus` for fal, media and renderer responses |
| `story_submission_rejected`, `story_submission_failed` | fal refused a submission, or its outcome is unknown |
| `story_submission_checkpoint_failed`, `story_submission_recovered` | State was not saved after a submission, or a run resumed from its receipt |
| `story_fal_request_error` | A completed fal request reports an error; includes a safe `falErrorType` |
| `story_daily_limit_deferred` | The job waits for the next UTC day |
| `story_lease_lost` | A worker lost its lease, so its write was not applied |
| `story_create_failed`, `story_create_unavailable`, `story_photo_failed` | A create request failed, a dependency or its configuration is missing, or the photo could not be processed |
| `story_read_failed`, `story_artifact_missing`, `story_artifact_invalid` | A viewer read of a finished story failed, or its stored file is absent or not an image |
| `story_thumbnail_fallback` | Resizing failed, so the original image is served |
| `story_list_unavailable`, `story_delete_failed` | The list has no database binding, or a deletion failed |
| `story_enqueue_failed`, `story_queue_retry` | A queue send failed, or a message will be redelivered |
| `story_failed`, `story_unknown` | Terminal state with a `reason`, such as `plan_regenerations_exhausted`, `processing_timeout` or `fal_status_not_completed` |

Error codes come from the application's own constants. For any other error only
its type is logged, because native messages can quote private text. An ID taken
from a request is logged only when it is a UUID.

For deployment and Worker-to-renderer authentication, see the [Cloud Run runbook](../containers/story-renderer/README.md#deploy-the-renderer-to-cloud-run).

## Local development note

Local `wrangler dev` does not run cron triggers, and delayed queue messages are
lost when the Worker reloads after a code change. A job can then look stuck in
`processing`. Trigger the scheduled handler manually:

```sh
curl -X POST "http://localhost:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=unordinary-you" \
  -H 'Content-Type: application/json' -d '{"cron":"*/5 * * * *"}'
```
