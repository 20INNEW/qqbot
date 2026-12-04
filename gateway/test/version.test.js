// #1132: /api/version and the deploy plan. Synthetic ids only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";
import { planDeploy } from "../scripts/deploy.mjs";

const A = "a".repeat(40), B = "b".repeat(40);
const meta = { id: "11111111-2222-3333-4444-555555555555", tag: A, timestamp: "2026-10-24T08:00:00.000Z" };
const get = (env, method = "GET") => worker.fetch(new Request("https://qq.example/api/version", { method }), env, { waitUntil() {} });

test("returns commit, versionId, versionTag and deployedAt", async () => {
  const res = await get({ GIT_COMMIT: B, CF_VERSION_METADATA: meta });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await res.json(), { commit: B, versionId: meta.id, versionTag: A, deployedAt: meta.timestamp });
});

test("falls back to a 40-hex version tag when GIT_COMMIT is unset or malformed", async () => {
  for (const GIT_COMMIT of [undefined, "", "abc", "not-a-sha"]) {
    assert.equal((await (await get({ GIT_COMMIT, CF_VERSION_METADATA: meta })).json()).commit, A);
  }
});

test("empty strings, not a proxy call, when nothing is known", async () => {
  const res = await get({ UPSTREAM_ORIGIN: "https://origin.example", GATEWAY_KEY: "k" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { commit: "", versionId: "" });
});

test("HEAD works; other methods are not answered with the version", async () => {
  assert.equal((await get({ GIT_COMMIT: A, CF_VERSION_METADATA: meta }, "HEAD")).status, 200);
  const res = await get({ GIT_COMMIT: A, CF_VERSION_METADATA: meta }, "POST");
  assert.notEqual(await res.text(), JSON.stringify({ commit: A, versionId: meta.id, versionTag: A, deployedAt: meta.timestamp }));
});

test("wrangler.example.jsonc binds version_metadata at top level and in staging", () => {
  const text = readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  assert.equal(config.version_metadata.binding, "CF_VERSION_METADATA");
  assert.equal(config.env.staging.version_metadata.binding, "CF_VERSION_METADATA");
});

test("deploy plan: current head deploys with the commit as var and tag", () => {
  const plan = planDeploy({ env: { WORKERS_CI_COMMIT_SHA: A }, branchHead: A, args: ["--env", "staging"] });
  assert.deepEqual(plan, { action: "deploy", commit: A, args: ["--var", `GIT_COMMIT:${A}`, "--tag", A, "--env", "staging"] });
});

test("deploy plan: a superseded build is skipped", () => {
  const plan = planDeploy({ env: { WORKERS_CI_COMMIT_SHA: A }, branchHead: B });
  assert.equal(plan.action, "skip");
});

test("deploy plan: unknown head or missing sha still deploys", () => {
  assert.equal(planDeploy({ env: { WORKERS_CI_COMMIT_SHA: A }, branchHead: undefined }).action, "deploy");
  assert.deepEqual(planDeploy({ env: {}, branchHead: B, args: ["--env", "staging"] }), { action: "deploy", args: ["--env", "staging"], commit: "" });
});
