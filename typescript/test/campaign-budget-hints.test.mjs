import assert from "node:assert/strict";
import test from "node:test";

import { buildCampaignBody } from "../dist/tools/campaigns.js";
import { buildAdGroupBody } from "../dist/tools/adgroups.js";

test("daily_budget_usd sets a daily spend limit", () => {
  const [body, error] = buildCampaignBody({ daily_budget_usd: 21.22 });
  assert.equal(error, null);
  assert.deepEqual(body.budget, { daily_spend_limit_micros: 21220000 });
});

test("budget_usd still sets a lifetime spend limit", () => {
  const [body, error] = buildCampaignBody({ budget_usd: 50 });
  assert.equal(error, null);
  assert.deepEqual(body.budget, { lifetime_spend_limit_micros: 50000000 });
});

test("lifetime and daily budgets can't be sent together", () => {
  const [body, error] = buildCampaignBody({ budget_usd: 50, daily_budget_usd: 20 });
  assert.equal(body, null);
  assert.match(error, /not both/);
});

test("daily budgets above the ceiling need confirm_budget", () => {
  const [, error] = buildCampaignBody({ daily_budget_usd: 150 });
  assert.match(error, /daily_budget_usd is 150, above the configured ceiling/);
  const [body, ok] = buildCampaignBody({ daily_budget_usd: 150, confirm_budget: true });
  assert.equal(ok, null);
  assert.deepEqual(body.budget, { daily_spend_limit_micros: 150000000 });
});

test("clear_end_time sends end_time null", () => {
  const [body, error] = buildCampaignBody({ clear_end_time: true });
  assert.equal(error, null);
  assert.ok(Object.hasOwn(body, "end_time"));
  assert.equal(body.end_time, null);
  assert.equal(JSON.stringify(body), '{"end_time":null}');
});

test("clear_end_time works alongside start_time", () => {
  const [body, error] = buildCampaignBody({ clear_end_time: true, start_time: 1796101200 });
  assert.equal(error, null);
  assert.equal(body.end_time, null);
});

test("clear_end_time and end_time can't be sent together", () => {
  const [, error] = buildCampaignBody({ clear_end_time: true, end_time: 1798779599 });
  assert.match(error, /not both/);
});

test("a context hint string with commas stays one hint", () => {
  const sentence = "User is ready to shop a new Ford Maverick near Glen Allen, Short Pump, Ashland, and Central Virginia.";
  const [body, error] = buildAdGroupBody({ context_hints: sentence });
  assert.equal(error, null);
  assert.deepEqual(body.context_hints, [sentence]);
});

test("context hints split on new lines, and lists pass through unchanged", () => {
  const [body] = buildAdGroupBody({ context_hints: "First hint, with a comma.\nSecond hint." });
  assert.deepEqual(body.context_hints, ["First hint, with a comma.", "Second hint."]);
  const list = ["One, two.", "Three."];
  const [body2] = buildAdGroupBody({ context_hints: list });
  assert.deepEqual(body2.context_hints, list);
});
