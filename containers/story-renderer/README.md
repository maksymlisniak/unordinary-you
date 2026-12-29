# Story renderer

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
   bunx wrangler r2 object put unordinary-you-stories-dev/config/prompt-registry.json --local --file src/server/prompts/prompts.private.json --content-type application/json
   bun run dev
   ```

The shared registry JSON is excluded from Git and also configures portrait generation. For stories it holds Mustache templates for
`story.director`, `story.reference`, `story.image` and `story.music` plus
`styles` keyed by mood and `pipeline` directives keyed by format and stage.
Change the R2 object to update future requests. Existing jobs resume with the registry snapshot saved at creation.

## Tests

`bun test` exercises the application with local D1/R2/Queues and simulated fal
and renderer responses. Build the image locally and run the renderer tests
against its Chromium and FFmpeg binaries:

```sh
docker build -t unordinary-story-renderer:local -f containers/story-renderer/Dockerfile .
docker run --rm --init \
  -v "$PWD/containers/story-renderer/test_app.py:/app/test_app.py:ro" \
  -v "$PWD/containers/story-renderer/test_comic.py:/app/test_comic.py:ro" \
  -v "$PWD/containers/story-renderer/test_film.py:/app/test_film.py:ro" \
  -v "$PWD/containers/story-renderer/test_pdf.py:/app/test_pdf.py:ro" \
  -v "$PWD/containers/story-renderer/test_storyboard.py:/app/test_storyboard.py:ro" \
  --entrypoint /usr/bin/python3 unordinary-story-renderer:local -m unittest -v
```

## Deploy the renderer to Cloud Run

The `story-renderer` Cloud Run service receives HTTPS requests from the Worker. Cloud Run allows public invocation and Flask checks `Authorization: Bearer <STORY_RENDERER_TOKEN>` on `POST /split` and `POST /render`. `GET /health` is public. See the [request flow](../../ARCHITECTURE.md#cloudflare-to-cloud-run).

### Prerequisites

Use a Google Cloud project with billing and an authenticated `gcloud` CLI. The deployer needs permissions to enable APIs, manage the Artifact Registry repository and cleanup policy, submit Cloud Builds, manage the renderer secret, act as the runtime service account and deploy a service that allows public invocation. Ensure the Cloud Build service account can push to Artifact Registry. Install `openssl`. For `--set-worker-secrets`, also sign in to Wrangler and use the intended Cloudflare account. [Cloud Build and Cloud Run permissions](https://docs.cloud.google.com/build/docs/deploying-builds/deploy-cloud-run)

### Build and deploy

Run from the repository root with your project ID:

```sh
PROJECT_ID=your-project-id bash scripts/deploy-renderer.sh --dry-run
PROJECT_ID=your-project-id bash scripts/deploy-renderer.sh
```

1. The script enables the Cloud Run, Artifact Registry, Cloud Build and Secret Manager APIs. It creates the regional Docker repository (`unordinary` by default), applies its cleanup policy, creates the shared `story-renderer-token` secret if needed, and grants the default Compute Engine runtime account read access to that secret.
2. `gcloud builds submit` sends the renderer source files allowed by `.gcloudignore`. Run `gcloud meta list-files-for-upload` to inspect the archive contents locally. Cloud Build uses `cloudbuild.yaml` and the renderer Dockerfile to build a `linux/amd64` image. Artifact Registry stores it with a short Git SHA tag and a timestamp suffix when the renderer has local changes.
3. `gcloud run deploy` creates a revision of `story-renderer` in `us-central1` by default. The script sets gen2, port 8080, 2 vCPU, 4 GiB, concurrency 2, 0 to 3 instances and a 180-second request timeout. Gunicorn runs two workers with a 170-second timeout. Secret Manager injects the token via `STORY_RENDERER_TOKEN`. [Cloud Run deploy options](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy)
4. Set `RENDERER_URL` to the printed service URL and check `GET /health` and confirm that a tokenless `POST /split` returns 401. Health only checks service reachability. If you have an authorized test environment, run a story through it to check authentication, render output and the R2 checkpoint.

```sh
curl -fsS "$RENDERER_URL/health"
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$RENDERER_URL/split"
```

### Connect the production Worker

- Create the configured production D1 database, queue and private R2 buckets as needed. Keep public R2 access disabled. Keep the story registry, checkpoints and saved outputs outside expiration rules. Check any legacy portraits lifecycle rule that matches `output/`.
- Apply D1 migrations with `bun run db:migrate:prod`. Upload the shared private registry using `bunx wrangler r2 object put unordinary-you-stories/config/prompt-registry.json --remote --file=src/server/prompts/prompts.private.json --content-type=application/json`.
- Prepare the production Worker secrets `STORY_RENDERER_URL`, `STORY_RENDERER_TOKEN` and `CLERK_WEBHOOK_SIGNING_SECRET` in a private JSON file outside the repository. Use the Cloud Run service URL, the token from Secret Manager and the Clerk `user.deleted` endpoint's signing secret. Verify that the Worker has the intended Clerk and fal credentials.
- Build and verify with `bun run dryrun:prod`. For the prompt snapshot cutover, pause production queue delivery and let in-flight deliveries finish. Publish the Worker and new secrets together with `bun run deploy:prod --secrets-file "$RELEASE_SECRETS"`, where `RELEASE_SECRETS` is the path to the private JSON file. Wrangler retains existing secrets omitted from the file.
- Once the updated Worker deployment has propagated, seed the new catalogue with `bun run db:seed:generate` and `bunx wrangler d1 execute DB --remote --env production --file=src/server/db/seed.sql`, then resume queue delivery. Until the catalogue switch, the new Worker can reject portrait requests for retired styles. The order prevents the previous Worker from receiving jobs that require R2 prompt snapshots.

Existing monthly allowances and credit rows keep their values. Use a Worker that understands prompt snapshots and weighted reservations when rolling back with new jobs outstanding. Older portrait jobs keep their original D1 prompts.

### Rollback and cost

To roll back the renderer, list the service revisions and route traffic back to a known-good revision in the same project and region:

```sh
gcloud run revisions list --service story-renderer --region "$REGION" --project "$PROJECT_ID"
gcloud run services update-traffic story-renderer --region "$REGION" --project "$PROJECT_ID" --to-revisions "$REVISION=100"
```

The Artifact Registry cleanup policy keeps the two newest renderer versions and asynchronously removes eligible older and untagged images. Keep a rollback image when an older release must remain deployable. Coordinate token rotation across both platforms because the renderer checks one shared token.

The service can scale to zero. A cold start adds latency to an individual render attempt. Estimate costs from Cloud Run request time, CPU, memory and outbound transfer, as well as Cloud Build and Artifact Registry usage. Google's free allowance depends on the billing and region settings. [Cloud Run pricing](https://cloud.google.com/run/pricing)
