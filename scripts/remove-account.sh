#!/usr/bin/env bash
# Remove one account from the connector.
#   PROJECT_ID=my-gcp-project ./scripts/remove-account.sh toyota_corona
set -euo pipefail
PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project}"
ACCOUNTS_SECRET="${ACCOUNTS_SECRET:-openai-ads-accounts}"
ALIAS="${1:?Usage: remove-account.sh <alias>}"
CURRENT="$(gcloud secrets versions access latest --secret "${ACCOUNTS_SECRET}" --project "${PROJECT_ID}")"
UPDATED="$(CURRENT="${CURRENT}" ALIAS="${ALIAS}" python3 -c '
import json, os, re, sys
data = json.loads(os.environ["CURRENT"] or "{}")
alias = re.sub(r"[^a-z0-9]+", "_", os.environ["ALIAS"].lower()).strip("_")
if alias not in data:
    sys.exit("No account named " + alias + ". Configured: " + (", ".join(sorted(data)) or "none"))
del data[alias]
print(json.dumps(data, indent=2, sort_keys=True))
')"
printf '%s' "${UPDATED}" | gcloud secrets versions add "${ACCOUNTS_SECRET}" --project "${PROJECT_ID}" --data-file=- >/dev/null
echo "Removed ${ALIAS}."
