import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const raw = fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8");
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));

test("wrangler (#837): production hands cloud groups to the production group Worker", () => {
  assert.equal(config.name, "qqbot-connector");
  assert.deepEqual(config.vars, { ENVIRONMENT: "production" });
  assert.deepEqual(config.durable_objects, { bindings: [
    { name: "ROUTER", class_name: "Router" },
    { name: "GROUP_AGENT", class_name: "GroupAgent", script_name: "qqbot-group-agent" },
  ] });
  assert.deepEqual(config.migrations, [{ tag: "v1", new_sqlite_classes: ["Router"] }]);
  // #852: the binding-code DM reads the production accounts database, the one gateway uses.
  assert.deepEqual(config.compatibility_flags, ["nodejs_compat"]);
  assert.deepEqual(config.d1_databases, [{ binding: "DB", database_name: "qqbot-database", database_id: "<your-prod-d1-database-id>" }]);
  const { env, ...production } = config;
  assert.equal(JSON.stringify(production).includes("staging"), false);
  assert.deepEqual(Object.keys(env), ["staging"]);
});

test("wrangler (#723): staging still hands cloud groups to the staging group Worker", () => {
  const staging = config.env.staging;
  assert.equal(staging.name, "qqbot-connector-staging");
  assert.deepEqual(staging.vars, { ENVIRONMENT: "staging" });
  assert.deepEqual(staging.durable_objects, { bindings: [
    { name: "ROUTER", class_name: "Router" },
    { name: "GROUP_AGENT", class_name: "GroupAgent", script_name: "qqbot-group-agent-staging" },
  ] });
  assert.deepEqual(staging.d1_databases, [{ binding: "DB", database_name: "qqbot-database-staging", database_id: "<your-staging-d1-database-id>" }]);
  assert.deepEqual(Object.keys(staging).sort(), ["d1_databases", "durable_objects", "name", "observability", "r2_buckets", "vars"]);
});
