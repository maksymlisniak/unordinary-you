# Story Studio

The site sends signed-in story requests to the Worker. D1 holds job state, leases,
retry times and request IDs. A dedicated private R2 bucket holds the registry,
the job's story, theme, optional normalized photo and prompt snapshot, and the outputs of each stage.
The API serves finished files to the account that created the job.

## Local development

1. Set a private `STORY_RENDERER_TOKEN` and run
   `docker compose -f containers/story-renderer/compose.yaml up --build -d`.
2. Set the same token and `STORY_RENDERER_URL=http://127.0.0.1:8080` in the
   Worker's private local configuration along with the existing Clerk and fal credentials.
3. Apply the local migrations and upload the private registry file:

   ```sh
   bunx wrangler d1 migrations apply DB --local
   bunx wrangler r2 object put unordinary-you-stories-dev/config/prompt-registry.json --local --file src/server/story/prompts.private.json --content-type application/json
   bun run dev
   ```

The registry JSON is excluded from Git. It holds Mustache templates for
`story.director`, `story.reference`, `story.image` and `story.music` plus
`styles` keyed by mood and `pipeline` directives keyed by format and stage.
Change the R2 object to update future requests. When deploying the wizard, upload the revised private registry with the theme and photo template fields. Existing jobs resume with the
registry revision saved at creation.

## Production

Create the private `unordinary-you-stories` R2 bucket. Keep the public R2
development URL and custom domains disabled. Upload the registry to
`config/prompt-registry.json` with Wrangler `r2 object put --remote`.
Leave both the configuration object and job checkpoints outside expiration
rules that apply to portrait assets. Apply the D1 migration before deploying
the Worker.

Build and run the same renderer image on a container host with HTTPS (Cloud Run: see below) and
configure `STORY_RENDERER_URL` and `STORY_RENDERER_TOKEN` as Worker secrets.
Keep the renderer token in the container host's secrets as well. The same
renderer handles comic and book PDFs, storyboard splitting, and MP4 encoding.

The scheduled Worker recovers due jobs after failed queue deliveries. It
preserves the current stage at the daily fal limit and resumes after UTC
midnight. In the case of a potential fal submission with no recoverable
receipt, the job is marked unknown to avoid submitting the same paid work
again. Source images, prompt snapshots, and partial files are absent from the
public API.

## Tests

`bun test` exercises the application with local D1/R2/Queues and simulated fal
and renderer responses. Build the image locally and run the renderer tests
against its Chromium and FFmpeg binaries:

```sh
docker build -t unordinary-story-renderer:local -f containers/story-renderer/Dockerfile .
docker run --rm --init -v "$PWD/containers/story-renderer/test_renderer.py:/app/test_renderer.py:ro" \
  --entrypoint /usr/bin/python3 unordinary-story-renderer:local -m unittest -v test_renderer
```

## Deploy the renderer to Cloud Run

The renderer runs on Cloud Run as `story-renderer`. The service is public at the
network level, and the app requires `Authorization: Bearer <STORY_RENDERER_TOKEN>`
on every route except `GET /healthz`.

**Prerequisites:** a Google Cloud project with billing, the `gcloud` CLI signed
in (`gcloud auth login`) with Owner or equivalent permissions, `openssl`, and
Wrangler signed in to the Cloudflare account for `--set-worker-secrets`.
`gcloud builds submit` uploads the repository and skips files listed in
`.gitignore`, so private prompts and `.dev.vars` are not uploaded.

**One-time setup and every deploy** use the same idempotent script. It enables
the Run, Artifact Registry, Cloud Build and Secret Manager APIs, creates the
`unordinary` Docker repository and the `story-renderer-token` secret (a
random value that is never printed), grants the default compute service
account `secretAccessor`, builds with `cloudbuild.yaml`, and deploys with
2 vCPU, 4 GiB, concurrency 2 (matching gunicorn's 2 workers), a 180 s timeout
(gunicorn: 170 s), 0–3 instances and the gen2 environment:

```sh
PROJECT_ID=<project> scripts/deploy-renderer.sh --dry-run          # print commands only
PROJECT_ID=<project> scripts/deploy-renderer.sh                    # deploy
PROJECT_ID=<project> scripts/deploy-renderer.sh --set-worker-secrets  # deploy and set Worker secrets
```

`REGION` defaults to `us-central1`: the Cloud Run free-tier quotas below and the
1 GiB/month free egress apply to North America regions, and latency to the
renderer doesn't matter because renders run as background jobs. Without `--set-worker-secrets` the script
prints the `wrangler secret put STORY_RENDERER_URL/STORY_RENDERER_TOKEN --env production`
commands to run. To rotate the token, add a new secret version, redeploy, and
set the Worker secret again.

**Image cleanup:** the script applies
`containers/story-renderer/artifact-cleanup-policy.json` to the repository with
`gcloud artifacts repositories set-cleanup-policies` on every run. It keeps the 2
most recent `story-renderer` versions (keep rules override delete rules),
deletes other versions older than 7 days and untagged images older than 1 day.
Cleanup runs asynchronously, roughly once a day, so old images may linger for a day.

**Rollback:** list revisions and move traffic back to a previous one.

```sh
gcloud run revisions list --service story-renderer --region us-central1
gcloud run services update-traffic story-renderer --region us-central1 --to-revisions <revision>=100
```

**Cost:** Cloud Run's free tier covers about 180,000 vCPU-seconds and 360,000
GiB-seconds per month. A 60 s render at 2 vCPU / 4 GiB uses about 120 vCPU-s and
240 GiB-s, so roughly 1,500 renders per month fit in the free tier (Cloud Build
and Artifact Registry storage are billed separately). With 0 minimum
instances an idle renderer costs nothing, but the first request after idling
has a 5–15 s cold start.

**Pending production checklist:**

- [x] Budget alert: set up (manually).
- [ ] Apply D1 migrations: `bun run db:migrate:prod`.
- [ ] Upload the private registry to the production R2 bucket
      (`config/prompt-registry.json`, `r2 object put --remote`).
- [ ] Seed production D1 styles from `src/server/db/seed.private.sql`.
- [ ] Register the Clerk `user.deleted` webhook and set `CLERK_WEBHOOK_SIGNING_SECRET`
      with `wrangler secret put --env production`.
- [ ] Make sure no portraits R2 lifecycle rule deletes `output/` objects.
- [ ] Set `STORY_RENDERER_URL` and `STORY_RENDERER_TOKEN` Worker secrets, then deploy the Worker.
