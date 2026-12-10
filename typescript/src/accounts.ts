import { readFileSync, statSync } from "node:fs";

/**
 * Multi-account support.
 *
 * Each OpenAI Ads API key belongs to exactly one ad account, so an agency with
 * many clients keeps one key per client and picks the right one on every tool
 * call with the `account` argument.
 *
 * Accounts can be configured three ways (all are merged; later sources win on
 * a duplicate alias):
 *
 *   1. OPENAI_ADS_ACCOUNTS_FILE=/secrets/accounts.json
 *      A JSON file, re-read automatically when it changes. On Cloud Run, mount a
 *      Secret Manager secret here: adding a client is then just a new secret
 *      version, no redeploy.
 *   2. OPENAI_ADS_ACCOUNTS='{"toyota_corona": "sk-...", ...}'
 *      The same JSON inline in one environment variable.
 *   3. OPENAI_ADS_ACCOUNT_<ALIAS>=<api key>
 *      One environment variable per account, e.g. OPENAI_ADS_ACCOUNT_TOYOTA_CORONA.
 *
 * JSON format — either a bare key or an object with a friendly label:
 *
 *   {
 *     "toyota_corona": { "api_key": "...", "label": "Toyota of Corona" },
 *     "bmw_sf": "..."
 *   }
 */

export interface ConfiguredAccount {
  alias: string;
  label?: string;
  apiKey: string;
  source: "file" | "json" | "env";
}

export interface AccountMetadata {
  id?: string;
  name?: string;
}

const ENV_PREFIX = "OPENAI_ADS_ACCOUNT_";
const FILE_CHECK_INTERVAL_MS = 30_000;

let fileCache: { path: string; mtimeMs: number; checkedAt: number; accounts: ConfiguredAccount[]; error?: string } | null = null;
const metadataCache = new Map<string, AccountMetadata>();

export function normaliseAlias(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function resetAccountCachesForTests(): void {
  fileCache = null;
  metadataCache.clear();
}

export function setAccountMetadata(alias: string, metadata: AccountMetadata): void {
  metadataCache.set(alias, metadata);
}

export function getAccountMetadata(alias: string): AccountMetadata | undefined {
  return metadataCache.get(alias);
}

export function accountConfigErrors(): string[] {
  const errors: string[] = [];
  loadFileAccounts();
  if (fileCache?.error) errors.push(fileCache.error);
  try {
    parseAccountsJson(process.env.OPENAI_ADS_ACCOUNTS, "json");
  } catch (error) {
    errors.push(`OPENAI_ADS_ACCOUNTS: ${error instanceof Error ? error.message : "invalid"}`);
  }
  return errors;
}

export function configuredAccounts(): ConfiguredAccount[] {
  const byAlias = new Map<string, ConfiguredAccount>();
  for (const account of loadFileAccounts()) byAlias.set(account.alias, account);
  let inline: ConfiguredAccount[] = [];
  try {
    inline = parseAccountsJson(process.env.OPENAI_ADS_ACCOUNTS, "json");
  } catch {
    inline = [];
  }
  for (const account of inline) byAlias.set(account.alias, account);
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith(ENV_PREFIX) || !value?.trim()) continue;
    const alias = normaliseAlias(name.slice(ENV_PREFIX.length));
    if (!alias) continue;
    byAlias.set(alias, { alias, apiKey: value.trim(), source: "env", label: byAlias.get(alias)?.label });
  }
  return [...byAlias.values()].sort((a, b) => a.alias.localeCompare(b.alias));
}

export function multiAccountEnabled(): boolean {
  return configuredAccounts().length > 0;
}

export type AccountResolution =
  | { ok: true; account: ConfiguredAccount }
  | { ok: true; account?: undefined }
  | { ok: false; message: string };

/**
 * Resolve the `account` argument of a tool call to a configured account.
 *
 * Matching order: exact alias, exact label, exact ad account id / name (from
 * list_accounts metadata), then a unique partial match on any of those.
 */
export function resolveAccount(requested: unknown, options: { hasRequestKey?: boolean } = {}): AccountResolution {
  const accounts = configuredAccounts();
  if (!accounts.length) {
    if (typeof requested === "string" && requested.trim()) {
      return { ok: false, message: "No accounts are configured on this server, so the account argument cannot be used. Configure OPENAI_ADS_ACCOUNTS_FILE, OPENAI_ADS_ACCOUNTS or OPENAI_ADS_ACCOUNT_<ALIAS>." };
    }
    return { ok: true };
  }

  if (typeof requested !== "string" || !requested.trim()) {
    if (accounts.length === 1) return { ok: true, account: accounts[0] };
    if (options.hasRequestKey) return { ok: true };
    return {
      ok: false,
      message: `account is required because ${accounts.length} accounts are configured. Call list_accounts, then pass one of: ${accounts.map((a) => a.alias).join(", ")}.`,
    };
  }

  const raw = requested.trim();
  const wanted = normaliseAlias(raw);
  const candidates = accounts.map((account) => {
    const meta = metadataCache.get(account.alias) ?? {};
    return {
      account,
      keys: [account.alias, account.label, meta.name].filter((v): v is string => !!v).map(normaliseAlias),
      id: meta.id,
    };
  });

  // Exact matches are tiered so an alias always wins over another account's
  // label or ad account name (e.g. alias "richmond_ford" vs an account whose
  // OpenAI name is "Richmond Ford").
  const byId = candidates.filter((c) => c.id && c.id === raw);
  if (byId.length === 1) return { ok: true, account: byId[0].account };
  const byAlias = candidates.filter((c) => normaliseAlias(c.account.alias) === wanted);
  if (byAlias.length === 1) return { ok: true, account: byAlias[0].account };
  const byLabel = candidates.filter((c) => c.account.label && normaliseAlias(c.account.label) === wanted);
  if (byLabel.length === 1) return { ok: true, account: byLabel[0].account };

  const exact = candidates.filter((c) => c.keys.includes(wanted) || (c.id && c.id === raw));
  if (exact.length === 1) return { ok: true, account: exact[0].account };

  const partial = candidates.filter((c) => wanted.length >= 3 && c.keys.some((k) => k.includes(wanted)));
  if (partial.length === 1) return { ok: true, account: partial[0].account };
  if (partial.length > 1 || exact.length > 1) {
    const matches = (exact.length > 1 ? exact : partial).map((c) => c.account.alias);
    return { ok: false, message: `account '${raw}' matches more than one account: ${matches.join(", ")}. Pass the exact alias.` };
  }
  return {
    ok: false,
    message: `Unknown account '${raw}'. Configured accounts: ${accounts.map((a) => a.alias).join(", ")}. Call list_accounts to see names and ids.`,
  };
}

function loadFileAccounts(): ConfiguredAccount[] {
  const path = (process.env.OPENAI_ADS_ACCOUNTS_FILE ?? "").trim();
  if (!path) {
    fileCache = null;
    return [];
  }
  const now = Date.now();
  if (fileCache && fileCache.path === path && now - fileCache.checkedAt < FILE_CHECK_INTERVAL_MS) {
    return fileCache.accounts;
  }
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (fileCache && fileCache.path === path && fileCache.mtimeMs === mtimeMs && !fileCache.error) {
      fileCache.checkedAt = now;
      return fileCache.accounts;
    }
    const accounts = parseAccountsJson(readFileSync(path, "utf8"), "file");
    fileCache = { path, mtimeMs, checkedAt: now, accounts };
    return accounts;
  } catch (error) {
    const message = `OPENAI_ADS_ACCOUNTS_FILE (${path}): ${error instanceof Error ? error.message : "could not be read"}`;
    // Keep serving the last good copy if the file briefly becomes unreadable.
    const accounts = fileCache?.path === path ? fileCache.accounts : [];
    fileCache = { path, mtimeMs: -1, checkedAt: now, accounts, error: message };
    return accounts;
  }
}

function parseAccountsJson(text: string | undefined, source: ConfiguredAccount["source"]): ConfiguredAccount[] {
  if (!text || !text.trim()) return [];
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("must be a JSON object mapping account alias to an API key or {api_key, label}.");
  }
  const out: ConfiguredAccount[] = [];
  for (const [rawAlias, value] of Object.entries(parsed as Record<string, unknown>)) {
    const alias = normaliseAlias(rawAlias);
    if (!alias) continue;
    if (typeof value === "string") {
      if (value.trim()) out.push({ alias, apiKey: value.trim(), source });
      continue;
    }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const apiKey = typeof record.api_key === "string" ? record.api_key.trim() : "";
      if (!apiKey) throw new Error(`account '${rawAlias}' is missing api_key.`);
      const label = typeof record.label === "string" && record.label.trim() ? record.label.trim() : undefined;
      out.push({ alias, apiKey, source, ...(label ? { label } : {}) });
      continue;
    }
    throw new Error(`account '${rawAlias}' must be a string API key or an object with api_key.`);
  }
  return out;
}
