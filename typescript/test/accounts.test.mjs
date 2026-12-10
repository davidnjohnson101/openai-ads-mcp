import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { configuredAccounts, resetAccountCachesForTests, resolveAccount, setAccountMetadata } from "../dist/accounts.js";
import { resetHostedStateForTests } from "../dist/hosted.js";
import { startHttpServer } from "../dist/http.js";

const originalEnv = { ...process.env };
const realFetch = globalThis.fetch;
let upstreamCalls = [];

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("OPENAI_ADS")) delete process.env[key];
  }
  resetAccountCachesForTests();
  resetHostedStateForTests?.();
  upstreamCalls = [];
  // Fake the OpenAI Ads API; let local MCP traffic through.
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.ads.openai.com/")) {
      const auth = new Headers(init.headers).get("authorization");
      upstreamCalls.push({ url, auth });
      const key = auth.replace("Bearer ", "");
      if (key === "bad_key") return new Response("{}", { status: 401 });
      const ids = { key_tc: "tc", key_bmw: "bmw" };
      return new Response(JSON.stringify({ id: `acct_${ids[key]}`, name: `Account ${ids[key]}`, status: "active", currency_code: "USD", timezone: "America/New_York" }), { status: 200 });
    }
    return realFetch(input, init);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

test("accounts merge from file, inline JSON and per-account env vars", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ads-accounts-"));
  const file = join(dir, "accounts.json");
  await writeFile(file, JSON.stringify({ "Toyota Corona": { api_key: "key_tc", label: "Toyota of Corona" }, bmw_sf: "key_bmw" }));
  process.env.OPENAI_ADS_ACCOUNTS_FILE = file;
  process.env.OPENAI_ADS_ACCOUNTS = JSON.stringify({ malouf: "key_malouf" });
  process.env.OPENAI_ADS_ACCOUNT_SERVCO = "key_servco";
  const aliases = configuredAccounts().map((a) => a.alias);
  assert.deepEqual(aliases, ["bmw_sf", "malouf", "servco", "toyota_corona"]);
});

test("resolveAccount matches alias, label, partial and metadata id; rejects ambiguity", () => {
  process.env.OPENAI_ADS_ACCOUNTS = JSON.stringify({
    toyota_corona: { api_key: "k1", label: "Toyota of Corona" },
    toyota_riverside: "k2",
    bmw_sf: "k3",
  });
  assert.equal(resolveAccount("toyota_corona").account.apiKey, "k1");
  assert.equal(resolveAccount("Toyota of Corona").account.apiKey, "k1");
  assert.equal(resolveAccount("BMW-SF").account.apiKey, "k3");
  assert.equal(resolveAccount("riverside").account.apiKey, "k2");
  assert.equal(resolveAccount("toyota").ok, false);
  assert.match(resolveAccount("nissan").message, /Unknown account/);
  assert.match(resolveAccount(undefined).message, /account is required/);
  setAccountMetadata("bmw_sf", { id: "adacct_123", name: "BMW of San Francisco" });
  assert.equal(resolveAccount("adacct_123").account.apiKey, "k3");
  assert.equal(resolveAccount("BMW of San Francisco").account.apiKey, "k3");
});

test("single configured account is used when account is omitted", () => {
  process.env.OPENAI_ADS_ACCOUNT_ONLY_ONE = "solo";
  assert.equal(resolveAccount(undefined).account.apiKey, "solo");
});

test("http: token in URL path authenticates, tools take account and use the right key", async () => {
  process.env.OPENAI_ADS_MCP_HTTP_TOKEN = "path_secret_123";
  process.env.OPENAI_ADS_MCP_HTTP_ALLOW_WRITES = "1";
  process.env.OPENAI_ADS_ACCOUNTS = JSON.stringify({ toyota_corona: "key_tc", bmw_sf: "key_bmw", broken: "bad_key" });
  const handle = await startHttpServer({ host: "127.0.0.1", port: 0 });
  try {
    // Without token: rejected.
    const denied = await realFetch(handle.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(denied.status, 401);
    // Wrong token in path: rejected.
    const wrong = await realFetch(`${handle.url}/nope`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(wrong.status, 401);

    const transport = new StreamableHTTPClientTransport(new URL(`${handle.url}/path_secret_123`));
    const client = new Client({ name: "accounts-test", version: "0.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const byName = new Map(tools.map((t) => [t.name, t]));
      assert.ok(byName.has("list_accounts"));
      assert.ok(byName.has("create_campaign"), "write tools exposed when writes allowed");
      assert.ok(byName.get("get_account").inputSchema.properties.account, "account arg added");
      assert.ok(byName.get("create_campaign").inputSchema.properties.account, "account arg on write tools");
      assert.ok(!byName.get("list_accounts").inputSchema.properties.account, "no account arg on list_accounts");

      const listed = JSON.parse((await client.callTool({ name: "list_accounts", arguments: {} })).content[0].text);
      assert.equal(listed.count, 3);
      const broken = listed.accounts.find((a) => a.alias === "broken");
      assert.equal(broken.key_ok, false);
      const tc = listed.accounts.find((a) => a.alias === "toyota_corona");
      assert.equal(tc.ad_account_id, "acct_tc");
      assert.ok(!JSON.stringify(listed).includes("key_bmw"), "never leaks API keys");

      upstreamCalls = [];
      const missing = await client.callTool({ name: "get_account", arguments: {} });
      assert.equal(missing.isError, true);
      assert.match(missing.content[0].text, /account is required/);
      assert.equal(upstreamCalls.length, 0);

      const acct = JSON.parse((await client.callTool({ name: "get_account", arguments: { account: "bmw_sf" } })).content[0].text);
      assert.equal(acct.id, "acct_bmw");
      assert.equal(upstreamCalls.at(-1).auth, "Bearer key_bmw");

      // Matching by the ad account name learned from list_accounts.
      await client.callTool({ name: "get_account", arguments: { account: "Account tc" } });
      assert.equal(upstreamCalls.at(-1).auth, "Bearer key_tc");
    } finally {
      await client.close().catch(() => {});
    }
  } finally {
    await handle.close();
  }
});

test("an exact alias wins over another account's ad account name", () => {
  process.env.OPENAI_ADS_ACCOUNTS = JSON.stringify({
    richmond_ford: { api_key: "key_a", label: "Richmond Ford" },
    richmond_ford_lincoln: { api_key: "key_b", label: "Richmond Ford Lincoln" },
  });
  setAccountMetadata("richmond_ford", { id: "acct_a", name: "Richmond Ford Auto Group" });
  setAccountMetadata("richmond_ford_lincoln", { id: "acct_b", name: "Richmond Ford" });
  assert.equal(resolveAccount("richmond_ford").account?.alias, "richmond_ford");
  assert.equal(resolveAccount("richmond_ford_lincoln").account?.alias, "richmond_ford_lincoln");
  assert.equal(resolveAccount("Richmond Ford Lincoln").account?.alias, "richmond_ford_lincoln");
  assert.equal(resolveAccount("acct_b").account?.alias, "richmond_ford_lincoln");
  assert.equal(resolveAccount("Richmond Ford Auto Group").account?.alias, "richmond_ford");
});
