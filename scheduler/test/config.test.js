import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CRONS, MEMBER_REFRESH } from "../lib/catalog.js";

const root = path.join(import.meta.dirname, "..");
const repo = path.join(root, "..");
const configText = fs.readFileSync(path.join(root, "wrangler.example.jsonc"), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));

const STAGING_DB = { binding: "DB", database_name: "qqbot-database-staging", database_id: "<your-staging-d1-database-id>" };
const PRODUCTION_DB = { binding: "DB", database_name: "qqbot-database", database_id: "<your-prod-d1-database-id>" };

test("scheduler wrangler (#333): the top level is the staging worker with staging resources only", () => {
  assert.equal(config.name, "qqbot-scheduler-staging");
  assert.deepEqual(Object.keys(config.env), ["production"], "#837: the only environment is production");
  assert.deepEqual(config.vars, { ENVIRONMENT: "staging" });
  // #334: one D1 binding, the staging database only. Never the production name or id outside env.production.
  assert.deepEqual(config.d1_databases, [STAGING_DB]);
  const { env, ...staging } = config;
  assert.equal(JSON.stringify(staging).includes(PRODUCTION_DB.database_id), false);
  assert.equal(JSON.stringify(staging).includes('"qqbot-database"'), false);
  assert.equal(config.kv_namespaces, undefined);
  assert.equal(config.r2_buckets, undefined);
  assert.equal(config.routes, undefined);
  assert.equal(config.services, undefined);
  assert.deepEqual(config.triggers.crons, [...CRONS]);
  assert.deepEqual(CRONS, [MEMBER_REFRESH.cron]);
  assert.equal(config.workflows, undefined);
  assert.deepEqual(config.durable_objects.bindings, [
    { name: "ROUTER", class_name: "Router", script_name: "qqbot-connector-staging" },
  ]);
  assert.deepEqual(config.migrations, [
    { tag: "v1", new_sqlite_classes: ["Scheduler"] },
    { tag: "v2", deleted_classes: ["Scheduler"] },
  ]);
  assert.equal(config.workers_dev, true);
  const worker = fs.readFileSync(path.join(root, "worker", "index.js"), "utf8");
  assert.equal(worker.includes("TaskWorkflow"), false);
  assert.equal(worker.includes("Scheduler"), false);
  for (const file of fs.readdirSync(path.join(root, "lib"))) {
    const source = fs.readFileSync(path.join(root, "lib", file), "utf8");
    assert.equal(source.includes("qqbot-database"), false, file);
    assert.equal(source.includes("@"), false, file);
  }
  assert.equal(configText.includes("@"), false);
  assert.equal(worker.includes("@"), false);
});

test("scheduler wrangler (#837): env.production is the production worker with production resources only", () => {
  // Bindings are not inherited by wrangler environments, so production spells every one of them out.
  assert.deepEqual(config.env.production, {
    name: "qqbot-scheduler",
    vars: { ENVIRONMENT: "production" },
    durable_objects: { bindings: [
      { name: "ROUTER", class_name: "Router", script_name: "qqbot-connector" },
    ] },
    d1_databases: [PRODUCTION_DB],
    migrations: [
      { tag: "v1", new_sqlite_classes: ["Scheduler"] },
      { tag: "v2", deleted_classes: ["Scheduler"] },
    ],
    triggers: { crons: [...CRONS] },
  });
  assert.equal(JSON.stringify(config.env.production).includes("staging"), false);
  // #849: production runs member refresh only with the console variable ALLOW_PRODUCTION=on.
  for (const vars of [config.vars, config.env.production.vars]) assert.equal("ALLOW_PRODUCTION" in vars, false);
  assert.equal(config.keep_vars, true);
});

test("scheduler catalog (#334, #1742): member-refresh is the sole remaining scheduler task", () => {
  assert.deepEqual([...CRONS], ["25 * * * *"]);
});

test("scheduler ci (#333): package.json and the gateway job run these tests", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  assert.match(pkg.scripts["test:scheduler"], /node --test scheduler\/test\/\*\.test\.js/);
  const ci = fs.readFileSync(path.join(repo, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /Scheduler cron and alarm tests \(#333\)/);
  assert.match(ci, /node --test scheduler\/test\/\*\.test\.js/);
});
