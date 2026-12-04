import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const email = ["user", "example.com"].join("@");
const qq = "9".repeat(9);

const STAGING_OBSERVABILITY = {
  enabled: true,
  head_sampling_rate: 1,
  redact_query_string: true,
  logs: { enabled: true, head_sampling_rate: 1, invocation_logs: true, persist: true },
  traces: { enabled: true, head_sampling_rate: 1, persist: true },
  issues: { enabled: true },
};

const PRODUCTION_OBSERVABILITY = {
  "gateway/wrangler.example.jsonc": {
    enabled: true,
    head_sampling_rate: 1,
    traces: { enabled: true, head_sampling_rate: 1 },
    issues: { enabled: true },
  },
  "connector/wrangler.example.jsonc": { enabled: true, head_sampling_rate: 1 },
  "monitor/wrangler.example.jsonc": { enabled: true, head_sampling_rate: 1 },
};

function readConfig(path) {
  const raw = fs.readFileSync(new URL(path, import.meta.url), "utf8");
  return { raw, config: JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) };
}

test("wrangler observability (#538): staging is explicit, production blocks stay as they were", () => {
  for (const [file, production] of Object.entries(PRODUCTION_OBSERVABILITY)) {
    const { raw, config } = readConfig(`../../${file}`);
    assert.deepEqual(config.observability, production, file);
    assert.deepEqual(config.env.staging.observability, STAGING_OBSERVABILITY, file);
    assert.equal(JSON.stringify(config.env.staging.observability).includes("destinations"), false, file);
    assert.equal(raw.includes(email) || raw.includes(qq), false, file);
  }
});
