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

Build and run the same renderer image on a container host with HTTPS and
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
