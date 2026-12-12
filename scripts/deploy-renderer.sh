#!/usr/bin/env bash
# Deploys the story renderer container to Google Cloud Run. Safe to re-run.
#
# Usage:
#   PROJECT_ID=my-project [REGION=us-central1] scripts/deploy-renderer.sh [--dry-run] [--set-worker-secrets]
#
#   --dry-run             print every command instead of running it
#   --set-worker-secrets  also run `wrangler secret put` for the production Worker
set -euo pipefail

DRY_RUN=0
SET_WORKER_SECRETS=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --set-worker-secrets) SET_WORKER_SECRETS=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

: "${PROJECT_ID:?Set PROJECT_ID to the Google Cloud project ID}"
REGION="${REGION:-us-central1}"
REPO="${REPO:-unordinary}"
SERVICE="story-renderer"
SECRET="story-renderer-token"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SHA="$(git -C "$ROOT" rev-parse --short HEAD)"
if [[ -n "$(git -C "$ROOT" status --porcelain -- containers/story-renderer)" ]]; then
  SHA="${SHA}-dirty-$(date +%s)"
fi
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/${SERVICE}:${SHA}"

step() { printf '\n==> %s\n' "$*"; }
run() {
  if (( DRY_RUN )); then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}
# Dry runs make no API calls, so every resource is treated as missing.
exists() {
  if (( DRY_RUN )); then return 1; fi
  "$@" >/dev/null 2>&1
}

(( DRY_RUN )) || command -v gcloud >/dev/null || { echo "gcloud CLI is required" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

step "Enable APIs"
run gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  cloudbuild.googleapis.com secretmanager.googleapis.com --project "$PROJECT_ID"

step "Artifact Registry repository ${REPO}"
if exists gcloud artifacts repositories describe "$REPO" --location "$REGION" --project "$PROJECT_ID"; then
  echo "exists"
else
  run gcloud artifacts repositories create "$REPO" --repository-format docker \
    --location "$REGION" --project "$PROJECT_ID" --description "Unordinary You containers"
fi

step "Artifact Registry cleanup policy"
# Keep the 2 newest story-renderer versions; delete older ones (7d+) and
# untagged images (1d+). Keep rules win over delete rules. Cleanup runs
# asynchronously (about once a day), not immediately.
run gcloud artifacts repositories set-cleanup-policies "$REPO" --location="$REGION" \
  --project="$PROJECT_ID" --policy="$ROOT/containers/story-renderer/artifact-cleanup-policy.json" --no-dry-run

step "Secret ${SECRET}"
if exists gcloud secrets describe "$SECRET" --project "$PROJECT_ID"; then
  echo "exists"
elif (( DRY_RUN )); then
  printf '+ openssl rand -hex 32 | gcloud secrets create %s --data-file=- --replication-policy automatic --project %s\n' "$SECRET" "$PROJECT_ID"
else
  # The token is piped straight into Secret Manager and never printed.
  openssl rand -hex 32 | tr -d '\n' | gcloud secrets create "$SECRET" --data-file=- \
    --replication-policy automatic --project "$PROJECT_ID"
fi

step "Grant the Cloud Run runtime service account access to the secret"
if (( DRY_RUN )); then
  RUNTIME_SA="<PROJECT_NUMBER>-compute@developer.gserviceaccount.com"
else
  RUNTIME_SA="$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')-compute@developer.gserviceaccount.com"
fi
run gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT_ID" \
  --member "serviceAccount:${RUNTIME_SA}" --role roles/secretmanager.secretAccessor --condition None

step "Build and push ${IMAGE}"
run gcloud builds submit "$ROOT" --project "$PROJECT_ID" \
  --config "$ROOT/containers/story-renderer/cloudbuild.yaml" \
  --substitutions "_REGION=${REGION},_REPO=${REPO},SHORT_SHA=${SHA}"

step "Deploy ${SERVICE}"
# --concurrency must equal gunicorn --workers in the Dockerfile (2). The 180s
# request timeout sits just above gunicorn --timeout (170s).
run gcloud run deploy "$SERVICE" --project "$PROJECT_ID" --region "$REGION" \
  --image "$IMAGE" \
  --port 8080 --cpu 2 --memory 4Gi --concurrency 2 --timeout 180 \
  --min-instances 0 --max-instances 3 --execution-environment gen2 \
  --service-account "$RUNTIME_SA" \
  --set-secrets STORY_RENDERER_TOKEN=${SECRET}:latest \
  --allow-unauthenticated

step "Worker secrets"
if (( DRY_RUN )); then
  URL="<service-url>"
else
  URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format 'value(status.url)')"
fi
echo "Service URL: ${URL}"
echo "Health check: curl -fsS ${URL}/healthz"
cat <<EOF
Set the production Worker secrets (the token is read from Secret Manager, not printed):
  printf '%s' '${URL}' | bunx wrangler secret put STORY_RENDERER_URL --env production
  gcloud secrets versions access latest --secret ${SECRET} --project ${PROJECT_ID} | bunx wrangler secret put STORY_RENDERER_TOKEN --env production
EOF

if (( SET_WORKER_SECRETS )); then
  if (( DRY_RUN )); then
    echo "(dry run: Worker secrets not set)"
  else
    (cd "$ROOT" && printf '%s' "$URL" | bunx wrangler secret put STORY_RENDERER_URL --env production)
    (cd "$ROOT" && gcloud secrets versions access latest --secret "$SECRET" --project "$PROJECT_ID" \
      | bunx wrangler secret put STORY_RENDERER_TOKEN --env production)
  fi
else
  echo "Re-run with --set-worker-secrets to run these commands."
fi
