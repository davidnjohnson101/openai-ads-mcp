#!/usr/bin/env bash
# Add or update one OpenAI Ads account on the connector.
#
#   PROJECT_ID=my-gcp-project ./scripts/add-account.sh toyota_corona "Toyota of Corona"
#
# Prompts for the API key (not echoed, never written to disk or shell history),
# then saves a new version of the accounts secret. The running service picks it
# up automatically; no redeploy needed.
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project}"
ACCOUNTS_SECRET="${ACCOUNTS_SECRET:-openai-ads-accounts}"
ALIAS="${1:?Usage: add-account.sh <alias> [\"Friendly label\"]}"
LABEL="${2:-}"

read -r -s -p "OpenAI Ads API key for ${ALIAS}: " API_KEY
echo
[[ -n "${API_KEY}" ]] || { echo "No key entered." >&2; exit 1; }

CURRENT="$(gcloud secrets versions access latest --secret "${ACCOUNTS_SECRET}" --project "${PROJECT_ID}")"

UPDATED="$(CURRENT="${CURRENT}" ALIAS="${ALIAS}" LABEL="${LABEL}" API_KEY="${API_KEY}" python3 -c '
import json, os, re
data = json.loads(os.environ["CURRENT"] or "{}")
alias = re.sub(r"[^a-z0-9]+", "_", os.environ["ALIAS"].lower()).strip("_")
entry = {"api_key": os.environ["API_KEY"]}
if os.environ["LABEL"]:
    entry["label"] = os.environ["LABEL"]
elif isinstance(data.get(alias), dict) and data[alias].get("label"):
    entry["label"] = data[alias]["label"]
data[alias] = entry
print(json.dumps(data, indent=2, sort_keys=True))
')"

printf '%s' "${UPDATED}" | gcloud secrets versions add "${ACCOUNTS_SECRET}" --project "${PROJECT_ID}" --data-file=- >/dev/null
echo "Saved. Accounts now configured:"
printf '%s' "${UPDATED}" | python3 -c 'import json,sys; [print("  -", k, "("+v.get("label","")+")" if isinstance(v, dict) and v.get("label") else "") for k, v in json.load(sys.stdin).items()]'
