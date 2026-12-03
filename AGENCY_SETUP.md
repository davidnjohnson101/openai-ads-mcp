# Multi-account setup (agency fork)

This fork of [trakkr-aisearch/openai-ads-mcp](https://github.com/trakkr-aisearch/openai-ads-mcp) runs **one connector for many OpenAI Ads accounts**. OpenAI Ads API keys are per ad account, so the server keeps a list of `alias → API key` and every tool takes an `account` argument that picks the key.

```
Claude ──► Cloud Run: /mcp/<access token>
              │  list_accounts            → toyota_corona, bmw_sf, servco …
              │  get_insights(account="bmw_sf", …)
              ▼
         accounts.json (Secret Manager)  ──► Bearer <bmw_sf key> ──► api.ads.openai.com
```

## What changed from upstream

| Change | Where |
| --- | --- |
| Accounts registry: JSON file, inline JSON, or `OPENAI_ADS_ACCOUNT_<ALIAS>` env vars | `typescript/src/accounts.ts` |
| `account` argument added to every tool (required when 2+ accounts are configured) | `typescript/src/core.ts` |
| New `list_accounts` tool (alias, label, ad account id/name, key check; never returns keys) | `typescript/src/tools/account.ts` |
| Access token can be the last URL segment (`/mcp/<token>`), because claude.ai custom connectors can't send an Authorization header | `typescript/src/http.ts` |
| Docker image no longer defaults to Trakkr's public read-only mode | `Dockerfile`, `typescript/Dockerfile` |
| Cloud Run deploy + add/remove account scripts | `scripts/` |

All upstream safety rails still apply: new campaigns/ad groups/ads are created **paused**, activation is a separate tool, and budgets over `OPENAI_ADS_BUDGET_CEILING_USD` (default 100) need `confirm_budget=true`.

## Where the API keys live

All keys live in **one Google Secret Manager secret**, `openai-ads-accounts`, mounted into Cloud Run as a file:

```json
{
  "toyota_corona": { "api_key": "…", "label": "Toyota of Corona" },
  "bmw_sf":        { "api_key": "…", "label": "BMW of San Francisco" }
}
```

You never edit that by hand. Use the scripts, which prompt for the key without echoing it:

```bash
PROJECT_ID=your-gcp-project ./scripts/add-account.sh toyota_corona "Toyota of Corona"
PROJECT_ID=your-gcp-project ./scripts/remove-account.sh toyota_corona
```

Re-running `add-account.sh` with an existing alias rotates its key. The service re-reads the file on its own (it checks every 30 seconds), so **adding a client doesn't need a redeploy**. If a new account doesn't show up within a couple of minutes, force a fresh instance with `gcloud run services update openai-ads-mcp --region us-central1 --update-env-vars RELOAD=$(date +%s)`.

## Deploy (Cloud Shell is easiest)

1. Fork this repo, open [Cloud Shell](https://shell.cloud.google.com) in the same GCP project as your other connectors, and clone your fork.
2. Deploy:
   ```bash
   PROJECT_ID=your-gcp-project ./scripts/deploy-agency-cloud-run.sh
   ```
   Options: `REGION` (default `us-central1`), `ALLOW_WRITES=0` for a read-only connector, `BUDGET_CEILING_USD` (default `100`).
3. Add accounts with `add-account.sh` (above).
4. The script prints the connector URL: `https://…run.app/mcp/<token>`. In Claude go to **Settings → Connectors → Add custom connector** and paste it. Treat that URL like a password.
5. In a chat: "List my OpenAI Ads accounts." Every account should show `key_ok: true`.

## Getting an API key per account

In OpenAI Ads Manager, open the ad account, create an Ads API key, and run `add-account.sh` with it. Use short, stable aliases (`toyota_corona`, `bmw_sf`): Claude passes the alias, the label, the ad account name, or the ad account id, and all of those resolve.

## Security notes

- The URL token is checked with a constant-time compare. Anyone with the URL can use every configured account, so share it only through Claude's connector settings. To rotate it: `gcloud secrets versions add openai-ads-mcp-token --data-file=<(openssl rand -hex 32 | tr -d '\n')`, redeploy, and update the connector URL.
- Cloud Run's own request logs record the URL path, including the token. They're only visible to people with logging access to the GCP project.
- `list_accounts` and tool errors never return API keys.

## Local / Claude Desktop use

```bash
cd typescript && npm ci && npm run build
OPENAI_ADS_ACCOUNTS_FILE=~/openai-ads-accounts.json node dist/index.js        # stdio
```

## Tests

```bash
cd typescript && npm test     # 33 tests: upstream suite + multi-account and URL-token tests
```

The Python runtime in `python/` is unchanged from upstream and doesn't have multi-account support. Deploy the TypeScript one.
