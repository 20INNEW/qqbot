// #1619: the local workerd config is not wrangler.jsonc. Dropping the text-module rules makes the skill
// markdown import fail the bundle. wrangler dev then accepts connections and never answers, and the ready
// probe hangs until CI cancels the job. This runs in node --test, before that probe.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { localWorkerWranglerConfig, root } from "../scripts/local-workerd.mjs";

test("local workerd keeps the text-module rules that publish the skill markdown", () => {
  const gateway = JSON.parse(fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const config = localWorkerWranglerConfig({
    name: "mcp-local-check",
    entry: "/tmp/entry.js",
    vars: { MCP_ENABLED: "1" },
    minuteLimit: 60,
    gateway,
    root,
  });
  assert.deepEqual(config.rules, gateway.rules);
  assert.ok(config.rules.some((rule) => rule.type === "Text" && rule.globs.some((glob) => glob.endsWith(".md"))));
  const loader = fs.readFileSync(new URL("../lib/agent-skills.js", import.meta.url), "utf8");
  assert.match(loader, /import\(["'][^"']+\.md["']\)/);
  assert.match(loader, /skillBytes\(\s*\(\)\s*=>\s*readFileSync\(new URL\(/);
  assert.doesNotMatch(fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8"), /jiajia/);
  assert.equal(config.d1_databases?.[0]?.database_name, "local-d1");

  const withoutD1 = localWorkerWranglerConfig({
    name: "no-d1-gateway",
    entry: "/tmp/entry.js",
    vars: { ALLOWED_HOSTS: "127.0.0.1" },
    minuteLimit: 20,
    d1: false,
    gateway,
    root,
  });
  assert.equal(withoutD1.d1_databases, undefined);
});
