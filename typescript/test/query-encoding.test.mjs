import assert from "node:assert/strict";
import test from "node:test";

import { buildUrl } from "../dist/client.js";

test("list query params use bracket form the Ads API expects", () => {
  const url = new URL(
    buildUrl("https://api.ads.openai.com/v1", "/campaigns/c1/insights", {
      time_granularity: "none",
      time_ranges: ['{"type":"unix_range","start":1,"end":2}'],
      fields: ["spend", "clicks"],
      "segments[]": ["device"],
      skip: undefined,
    }),
  );
  assert.deepEqual(url.searchParams.getAll("time_ranges[]"), ['{"type":"unix_range","start":1,"end":2}']);
  assert.deepEqual(url.searchParams.getAll("fields[]"), ["spend", "clicks"]);
  assert.deepEqual(url.searchParams.getAll("segments[]"), ["device"]);
  assert.equal(url.searchParams.get("time_granularity"), "none");
  assert.equal(url.searchParams.has("time_ranges"), false);
  assert.equal(url.searchParams.has("skip"), false);
});
