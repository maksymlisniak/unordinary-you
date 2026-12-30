# Story generation architecture

How the Story Studio turns a user's story into a comic book, a children's book
or a motion story. The same private R2 prompt registry serves stories and portraits. Each job saves its own prompt snapshot.

## Shared flow

```
Browser ──POST /api/stories──► Worker (Hono) ──► D1 story_jobs + R2 input snapshot
                                   │
                                   └─► Queue message ──► processStory (one stage per run)
                                                            │
                                     AI provider (text / image / audio)   story-renderer container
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
   tasks that depend only on earlier stages, so the AI requests of a stage can run at the same time:
   - **AI tasks**: every task in the group without a receipt is submitted through
     `providers/` in the same run, and the provider's request ID is stored as an R2 receipt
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

| Role | Model or service |
| --- | --- |
| Story planning | `claude-sonnet-5.6`, medium reasoning |
| Images | `gpt-image-2.5-flare`, medium quality, with or without a reference image |
| Music | `ace-step`, as long as the film, instrumental |
| Split, PDF, MP4 | `containers/story-renderer` (Flask + Pillow, headless Chromium, FFmpeg) |

The `planner`, `images` and `music` constants in `src/server/story/pipeline.ts`
name the models and hold their settings. `src/server/providers/models.ts` lists every
model by name, with its provider, address and price. `src/server/providers/` sends the
requests and reads the results. Story code does not know which provider serves a model.

### What a good story output looks like

These rules hold for every format and are the standard for judging a prompt or
model change:

- **One moment per frame.** Each strip, page illustration or shot shows one
  instant in one place, and each character appears in it at most once.
- **Clothing follows the story.** A character wears what the story says at that
  moment. A disguise or change of clothes appears only once it has happened.
- **Hidden characters stay hidden.** Someone the reader can't see yet is not
  drawn. At most, the picture shows where the voice comes from.
- **Place and time stay consistent.** Rooms, props, weather and light carry over
  until the story changes them.
- **The ending is preserved.** The turning point and the last beat are both
  shown, and the story's own dialogue is kept where the format has words.

Judge a change on stories that were not used to tune it, and keep the prompts
free of details from any test story.

### The reference sheet

Every format generates a **reference sheet** right after the
plan: one square image (1536×1536) holding a full-body turnaround of the main
character, expression close-ups, outfit and accessory details, secondary
characters, key props, an environment study and palette swatches, with no text.
The sheet is drawn from the plan's `cast`: every listed character or animal
appears on it with its stated species, and nothing else is invented. It is attached to every later image request so faces,
clothes, props and palette stay consistent. When the user uploads a photo, it
is attached **only** to the reference request, which translates the likeness
(face shape, hairstyle, skin tone, distinguishing features) into the chosen
style's medium. Later images receive only the stylized sheet, never the raw
photo, so faces are not copied with photographic texture.

### The plan

Every format starts with a `plan` stage. The request carries a strict JSON schema
for the format (`planSchema`), and `providers/` uses only services that support it.
The planner describes **pictures**, not image prompts:

- `title`, `language` (the story's language) and `visualIdentity` (shared art
  direction reused by every image so the look stays consistent);
- `outline`: what each picture tells, in order. It is written before the pictures
  so the model settles the story's shape first, and it is not stored;
- `cast`: every recurring or speaking character, main character first, each
  with a unique `name`, a `look` that starts with the exact species or kind, and
  an optional `role` (a blank one is dropped). With a photo, the likeness belongs
  to the first cast member;
- `cover` (books) or `music` (motion story);
- 6 `strips` for a comic, 4 `pages` for a children's book or 6 `shots` for a
  motion story (4 in jobs whose prompt snapshot predates six-shot films). Entries are numbered because not every provider enforces array
  lengths.

Every picture has a `moment`, a `setting` and `figures`: the visible cast
members, each with what they are `wearing` and `doing` at that instant. `look` is
the usual appearance, and `wearing` decides the clothes in that picture.

`parsePlan` is the final validator. It checks lengths, unique names, the picture
count, and that every figure and speaker is in the cast (names match
case-insensitively). It then compiles the pictures into the stored plan: `scenes`
(2 for a comic, 4 for a children's book, 6 or 4 for a motion story) with a `visual` text, plus `figures`, and
`lettering` and `heads` for comics. Plans stored in that form before the picture
fields existed still parse.

Comic page and cover prompts include only the cast members visible in them. The
board of a book or film gets the whole cast, and each cell lists its own characters.

Over-long comic balloons and character descriptions are clipped instead of
rejected, so the paid plan isn't lost.

A rejected plan is requested again, up to 3 submissions per story. Each one has
its own R2 receipt (`plan-request`, `plan-2-request`, `plan-3-request`). Before
asking again, the Worker writes a rejection marker (`plan-rejected`,
`plan-2-rejected`, `plan-3-rejected`) holding a reason code. The first name
without a marker is the current submission, so the markers are the durable count
and a rejected result isn't read again. After the third rejection the job becomes
`failed`. Every submission counts toward the daily limit; the user's credits
are reserved once per story.

## Comic book: a cover and two comic pages

Stages: `plan → reference → [cover ‖ page-1 ‖ page-2] → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | Cast, cover and 6 strips (3 per page), each one picture with up to 2 lines of dialogue | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| cover ‖ page-1 ‖ page-2 | In parallel: the portrait cover and two three-panel pages (1024×1536 each), all edited from the reference; pages also get a layout guide | `cover`, `page-1`, `page-2` |
| export | Renderer `/render`: 6×9 in PDF with the cover and title, then each page with HTML speech balloons placed by panel and side | PDF |

The reference image keeps the characters consistent across the cover and pages.
Dialogue is lettered by the renderer, not drawn by the image model, so text is
always legible and in the story's language.

`parsePlan` places the balloons. The first speaker gets the side that is read
first (right for right-to-left languages), and the characters are ordered to
match. Lines by the same speaker in one strip are merged. A speaker who isn't
visible gets a `voice`: `hidden` when the voice comes from something in the
picture, or `outside` when it comes from beyond it. The page prompt never names an
unseen speaker, because a name is enough for the image model to draw them.

Each page request also carries a **layout guide** (`comic-layout.ts`), a small
generated PNG with three equal boxes and an oval for each head. It keeps the
strips equal and the heads below the balloons. It is sent only when the job's
prompt snapshot has the `comicLayout` directive.

The renderer (`comic.py`) and the viewer (`comic-strips.ts`) use the same layout and
balloon rules, so change them together:

- **Placement.** The drawn page is cut into its strips along the light gutters, and
  each strip is placed below a band for its balloons, so a balloon covers no face.
  The strips get as much of the page as the bands leave. When the gutters aren't
  clear, the page stays as drawn and the balloons sit on the top edge of their strip.
- **Size.** Two balloons in one strip share its width by text length.
- **Tail.** It is aimed at `at`, the planned position of the speaker's head that
  `parsePlan` saves on each balloon. Drawn heads drift from the plan mostly towards
  the middle, so the tail leans slightly that way. Balloons stored without `at` lean
  toward the middle of the strip.
- **Unseen voices.** A `hidden` voice has square corners and a jagged tail aimed at
  its source: the character holding it, or the balloon's edge of the strip. The tail
  of an `outside` voice points out over the picture's edge. A speaker who is among
  the strip's figures is always treated as visible.

A head drawn far from its planned position still gets a wrong tail.

## Children's book: a cover and four illustrated pages

Stages: `plan → reference → [cover ‖ storyboard] → split → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | Cast, cover and 4 pages, each one picture and up to 400 characters of prose, with a line break before each new speaker | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| cover ‖ storyboard | In parallel: the portrait cover (1024×1536) and **one** square image (1536×1536) holding all four illustrations as quadrants, both edited from the reference | `cover`, `storyboard` |
| split | Renderer `/split`: fits the board to 1536×1536 and crops four 768×768 frames, trimming a thin edge and any white gutter drawn off its division | `split` (frames) |
| export | Renderer `/render`: 6×9 in PDF with the cover and title, then one page per frame with its prose | PDF |

Drawing the four scenes in one image keeps style and characters consistent and
costs one image call instead of four. The reader never sees the board: each page shows
one full illustration.

## Motion story: a 12-second film with music

A film has six shots of two seconds. The number of shots comes from the job's prompt
snapshot (`motionShots` and `motionBoard` directives), and later from its stored plan.
Jobs whose snapshot has neither keep four shots of four seconds (16 s). The Worker
sends the count to the renderer as `shots`; without it the renderer assumes four, so
**deploy the renderer before the Worker, and upload the registry last**.

Stages: `plan → reference → [storyboard ‖ music] → split → export`

| Stage | What happens | Output |
| --- | --- | --- |
| plan | Cast, 6 shots, each one picture, plus music direction | `plan` |
| reference | Square reference sheet (1536×1536) | `reference` |
| storyboard ‖ music | In parallel: one image (2048×1728) with two columns and three rows of 16:9 cells edited from the reference, and a 12 s instrumental track from the plan's music direction | `storyboard`, `music` |
| split | Renderer `/split`: six 1280×720 frames, with the same edge trim | `split` |
| export | Renderer `/render`: FFmpeg animates each frame with an eased Ken Burns zoom, cross-fades them (0.3 s) into a 1280×720, 30 fps MP4, adds the music and an "Unordinary You" wordmark | MP4 |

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
  again; only a completed plan that fails validation leads to a new submission.
  The provider module says how a submission ended. `rejected` (a 4xx other than 408) fails the story at once. `uncertain` (408, 5xx, a network error or an unreadable answer) makes it `unknown`, because it may have been paid for. Without a provider key, a story that has to submit fails without a request.
- **Timeouts.** A story fails when an AI request has no result 2 hours after it was sent.
- **Daily limit.** `src/server/limits/` counts AI requests per UTC day for all
  users together. `FAL_DAILY_LIMIT` sets the maximum. A job that reaches it waits
  until UTC midnight and keeps its
  stage; tasks already submitted keep being polled.
- **Recovery.** The scheduled handler (every 5 min) picks up due jobs whose
  queue message was lost.
- **Deletion.** `src/server/story/deletion.ts` deletes a story: first everything under
  `stories/<id>/`, then the row. The owner cannot delete a story that is still being
  made (409). Deleting an account removes stories in every state; see
  [Deleting an account](../ARCHITECTURE.md#deleting-an-account).
- **Privacy.** Inputs, the prompt snapshot and intermediate files stay in the
  private R2 bucket. The API serves finished exports and viewer assets only to their owner. Logs never contain request or response
  bodies.

### Logs

`src/server/log.ts` writes structured events with the job ID, format, stage
and task. Start with `story_failed` or `story_unknown` and its `reason`, then
follow the job ID back. `story_plan_rejected` with `finishReason: length` means a
truncated answer. `story_unknown` means the submission's outcome is uncertain, so
it is not resent. With reason `submission_outcome_unknown`, the
`story_submission_failed` event before it has the provider module's code. With
reason `submission_receipt_missing` there may be no such event: the Worker
stopped before it saved the outcome. `story_provider_request_error` means a completed AI request reported
an error, and its `providerErrorType` is the provider's machine code. Only our own error codes
and that machine code are logged, because native messages can quote private text.

For deployment and Worker-to-renderer authentication, see the [Cloud Run runbook](../containers/story-renderer/README.md#deploy-the-renderer-to-cloud-run).

## Local development note

Local `wrangler dev` does not run cron triggers, and delayed queue messages are
lost when the Worker reloads after a code change. A job can then look stuck in
`processing`. Trigger the scheduled handler manually:

```sh
curl -X POST "http://localhost:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=unordinary-you" \
  -H 'Content-Type: application/json' -d '{"cron":"*/5 * * * *"}'
```
