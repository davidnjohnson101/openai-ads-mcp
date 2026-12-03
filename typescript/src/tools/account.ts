import { z } from "zod";

import { accountConfigErrors, configuredAccounts, setAccountMetadata } from "../accounts.js";
import { API_BASE_URL, OpenAIAdsAPIError, OpenAIAdsClient } from "../client.js";
import { getClientOrError, handleApiError, ok, type AdsToolDefinition, type JsonRecord } from "../core.js";

export async function getAccount(): Promise<string> {
  const { client, error } = getClientOrError();
  if (error) return error;
  try {
    return ok(await client!.get("/ad_account"));
  } catch (apiError) {
    return handleApiError(apiError);
  }
}

let listClientFactory = (apiKey: string) =>
  new OpenAIAdsClient(apiKey, process.env.OPENAI_ADS_API_BASE_URL ?? API_BASE_URL);

export function setListAccountsClientFactoryForTests(factory: typeof listClientFactory): void {
  listClientFactory = factory;
}

export async function listAccounts(args: { verify?: boolean } = {}): Promise<string> {
  const accounts = configuredAccounts();
  const configErrors = accountConfigErrors();
  if (!accounts.length) {
    return ok({
      accounts: [],
      message:
        "No accounts configured. Set OPENAI_ADS_ACCOUNTS_FILE (JSON file), OPENAI_ADS_ACCOUNTS (inline JSON) " +
        "or OPENAI_ADS_ACCOUNT_<ALIAS>=<api key> on the server.",
      ...(configErrors.length ? { config_errors: configErrors } : {}),
    });
  }
  const verify = args.verify !== false;
  const rows = await Promise.all(
    accounts.map(async (account) => {
      const row: JsonRecord = { alias: account.alias, ...(account.label ? { label: account.label } : {}) };
      if (!verify) return row;
      try {
        const data = await listClientFactory(account.apiKey).get("/ad_account");
        const id = typeof data.id === "string" ? data.id : undefined;
        const name = typeof data.name === "string" ? data.name : undefined;
        setAccountMetadata(account.alias, { id, name });
        return {
          ...row,
          ad_account_id: id,
          name,
          status: data.status,
          currency_code: data.currency_code,
          timezone: data.timezone,
          key_ok: true,
        };
      } catch (error) {
        return {
          ...row,
          key_ok: false,
          error: error instanceof OpenAIAdsAPIError ? error.detail : "Could not reach the OpenAI Ads API.",
        };
      }
    }),
  );
  return ok({
    accounts: rows,
    count: rows.length,
    note: "Pass the alias as the account argument on other tools.",
    ...(configErrors.length ? { config_errors: configErrors } : {}),
  });
}

export const accountTools: AdsToolDefinition[] = [
  {
    name: "list_accounts",
    description:
      "List the OpenAI Ads accounts configured on this server (alias, label, ad account id and name). " +
      "Call this first, then pass the alias as the account argument on every other tool. " +
      "With verify=true (default) it also checks each API key against the API. Never returns API keys.",
    inputSchema: {
      verify: z.boolean().optional().describe("Check each key and fetch the ad account name/id. Default true."),
    },
    argNames: ["verify"],
    openWorld: true,
    noAccountArg: true,
    handler: (args) => listAccounts({ verify: args.verify as boolean | undefined }),
  },
  {
    name: "get_account",
    description:
      "Get the OpenAI Ads ad account for the selected account (id, name, timezone, currency, status, review). " +
      "Use it to confirm you are working in the right client's account.",
    inputSchema: {},
    argNames: [],
    openWorld: true,
    handler: () => getAccount(),
  },
];
