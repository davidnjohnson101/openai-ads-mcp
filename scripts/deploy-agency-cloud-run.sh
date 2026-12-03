#!/usr/bin/env bash
# Deploy the multi-account OpenAI Ads MCP connector to Google Cloud Run.
#
#   PROJECT_ID=my-gcp-project ./scripts/deploy-agency-cloud-run.sh
#
# Safe to re-run: it reuses existing secrets and only creates what is missing.
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-openai-ads-mcp}"
IMAGE="${IMAGE:-gcr.io/${PROJECT_ID}/${SERVICE}:$(git rev-parse --short HEAD 2>/dev/null || date +%s)}"
ACCOUNTS_SECRET="${ACCOUNTS_SECRET:-openai-ads-accounts}"
TOKEN_SECRET="${TOKEN_SECRET:-openai-ads-mcp-token}"
ALLOW_WRITES="${ALLOW_WRITES:-1}"
BUDGET_CEILING_USD="${BUDGET_CEILING_USD:-100}"

cd "$(dirname "$0")/.."

gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com \
  --project "${PROJECT_ID}" >/dev/null

# 1. Access token that protects the endpoint (goes in the connector URL).
if ! gcloud secrets describe "${TOKEN_SECRET}" --project "${PROJECT_ID}" >/dev/null 2>&1; then
  echo "Creating access token secret ${TOKEN_SECRET}"
  openssl rand -hex 32 | tr -d '\n' | gcloud secrets create "${TOKEN_SECRET}" \
    --project "${PROJECT_ID}" --replication-policy=automatic --data-file=- >/dev/null
fi

# 2. Accounts file (alias -> API key). Starts empty; add clients with scripts/add-account.sh.
if ! gcloud secrets describe "${ACCOUNTS_SECRET}" --project "${PROJECT_ID}" >/dev/null 2>&1; then
  echo "Creating empty accounts secret ${ACCOUNTS_SECRET}"
  printf '{}' | gcloud secrets create "${ACCOUNTS_SECRET}" \
    --project "${PROJECT_ID}" --replication-policy=automatic --data-file=- >/dev/null
fi

# 3. Let the Cloud Run runtime service account read both secrets.
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
RUNTIME_SA="${RUNTIME_SA:-${PROJECT_NUMBER}-compute@developer.gserviceaccount.com}"
for secret in "${TOKEN_SECRET}" "${ACCOUNTS_SECRET}"; do
  gcloud secrets add-iam-policy-binding "${secret}" --project "${PROJECT_ID}" \
    --member "serviceAccount:${RUNTIME_SA}" --role roles/secretmanager.secretAccessor >/dev/null
done

# 4. Build and deploy.
gcloud builds submit --project "${PROJECT_ID}" --tag "${IMAGE}" typescript

ENV_VARS="OPENAI_ADS_MCP_TRANSPORT=http,OPENAI_ADS_ACCOUNTS_FILE=/secrets/accounts/accounts.json,OPENAI_ADS_BUDGET_CEILING_USD=${BUDGET_CEILING_USD}"
if [[ "${ALLOW_WRITES}" == "1" ]]; then
  ENV_VARS="${ENV_VARS},OPENAI_ADS_MCP_HTTP_ALLOW_WRITES=1"
else
  ENV_VARS="${ENV_VARS},OPENAI_ADS_MCP_HTTP_ALLOW_WRITES=0,OPENAI_ADS_MCP_READONLY=1"
fi

# max-instances=1 because MCP sessions are held in memory.
gcloud run deploy "${SERVICE}" \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --image "${IMAGE}" \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --concurrency 40 \
  --cpu 1 \
  --memory 512Mi \
  --timeout 300 \
  --update-env-vars "${ENV_VARS}" \
  --update-secrets "OPENAI_ADS_MCP_HTTP_TOKEN=${TOKEN_SECRET}:latest,/secrets/accounts/accounts.json=${ACCOUNTS_SECRET}:latest"

URL="$(gcloud run services describe "${SERVICE}" --project "${PROJECT_ID}" --region "${REGION}" --format='value(status.url)')"
TOKEN="$(gcloud secrets versions access latest --secret "${TOKEN_SECRET}" --project "${PROJECT_ID}")"

echo
echo "Deployed. Health check: curl -fsS ${URL}/health"
echo
echo "Connector URL for Claude (Settings > Connectors > Add custom connector). Treat it like a password:"
echo "  ${URL}/mcp/${TOKEN}"
