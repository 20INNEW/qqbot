// #1133：staging Worker 自动部署清单。只读仓库文件，不碰网络、不跑 wrangler。
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { STAGING_WORKERS, consolePaths, consoleSettings, deployTarget, guard, importClosure, parseJsonc, watchMatches, watchPaths } from "../../scripts/staging-builds.mjs";

const ENTRY: Record<string, string> = {
  "qqbot-connector-staging": "connector/worker/index.js",
  "qqbot-group-agent-staging": "src/group-agent/worker.ts",
  "qqbot-reports-staging": "reports/worker/index.js",
  "qqbot-scheduler-staging": "scheduler/worker/index.js",
  "qqbot-content-webhook-staging": "content-webhook/worker/index.js",
};
const PRODUCTION = ["qqbot-connector", "qqbot-group-agent", "qqbot-reports", "qqbot-scheduler", "qqbot-content-webhook"];

test("清单覆盖 5 个 staging Worker，部署命令只会部署到同名的 -staging Worker", () => {
  assert.deepEqual(STAGING_WORKERS.map((w) => w.worker).sort(), Object.keys(ENTRY).sort());
  for (const w of STAGING_WORKERS) {
    assert.equal(deployTarget(w.deploy, w.config), w.worker);
    assert.equal(guard(w.worker), w.worker);
    assert.ok(w.worker.endsWith("-staging"));
  }
});

test("connector 顶层是生产：漏了 --env staging 会被 guard 拒绝", () => {
  assert.equal(deployTarget("npx wrangler deploy", "connector/wrangler.jsonc"), "qqbot-connector");
  const w = STAGING_WORKERS.find((x) => x.worker === "qqbot-connector-staging")!;
  assert.match(w.deploy, /--env staging/);
  const fake = { ...w, deploy: "npx wrangler deploy" };
  assert.ok(!deployTarget(fake.deploy, fake.config).endsWith("-staging"));
});

test("其余 Worker 的命令不带 --env，且不会落到生产名", () => {
  for (const w of STAGING_WORKERS.filter((x) => x.worker !== "qqbot-connector-staging")) {
    assert.doesNotMatch(w.deploy, /--env/);
    assert.ok(!PRODUCTION.includes(deployTarget(w.deploy, w.config)));
  }
  // --config 的目录必须和清单一致，否则会读到别的 Worker 的配置
  for (const w of STAGING_WORKERS) {
    const m = w.deploy.match(/--config (\S+)/);
    if (m) assert.equal(m[1], w.config);
  }
});

test("#1732：构建以仓库根为根目录，每条部署命令都带 --config 且指向清单里的配置", () => {
  for (const w of STAGING_WORKERS) {
    const m = w.deploy.match(/--config (\S+)/);
    assert.ok(m, `${w.worker} 的部署命令要带 --config 才能在仓库根执行：${w.deploy}`);
    assert.equal(m[1], w.config);
    assert.equal(consoleSettings(w.worker).root_directory, "/");
  }
});

test("#1732：控制台设置——build command 是 guard，监听路径不用 **，只有 group-agent 装根依赖", () => {
  for (const w of STAGING_WORKERS) {
    const s = consoleSettings(w.worker);
    assert.equal(s.build_command, `node scripts/staging-builds.mjs guard ${w.worker}`);
    assert.equal(s.deploy_command, w.deploy);
    assert.deepEqual(s.path_includes, consolePaths(w.worker));
    assert.equal(s.path_includes.length, watchPaths(w.worker).length);
    for (const p of s.path_includes) assert.doesNotMatch(p, /\*\*/);
    assert.ok(s.path_includes.includes(`${w.config.split("/")[0]}/*`));
    assert.equal("SKIP_DEPENDENCY_INSTALL" in s.environment_variables, !w.install, w.worker);
  }
  assert.deepEqual(STAGING_WORKERS.filter((w) => w.install).map((w) => w.worker), ["qqbot-group-agent-staging"]);
});

test("#1732：跳过装依赖的 Worker 打包闭包里没有包导入，只有相对路径和内置模块", () => {
  const BARE = /(?:^|[\s;])(?:import|export)\s[^"';]*?from\s*["']([^."'][^"']*)["']|(?:^|[\s;])import\s*["']([^."'][^"']*)["']|import\(\s*["']([^."'][^"']*)["']\s*\)/gm;
  for (const w of STAGING_WORKERS.filter((x) => !x.install)) {
    const bare = new Set<string>();
    for (const f of importClosure(ENTRY[w.worker])) {
      for (const m of readFileSync(f, "utf8").matchAll(BARE)) {
        const spec = m[1] ?? m[2] ?? m[3];
        if (!/^(node|cloudflare):/.test(spec)) bare.add(`${f} → ${spec}`);
      }
    }
    assert.deepEqual([...bare], [], `${w.worker} 设了 SKIP_DEPENDENCY_INSTALL，却导入了包`);
  }
});

test("paths / settings CLI 输出控制台要填的值", () => {
  const paths = spawnSync("node", ["scripts/staging-builds.mjs", "paths", "qqbot-group-agent-staging"], { encoding: "utf8" });
  assert.equal(paths.status, 0);
  assert.deepEqual(paths.stdout.trim().split("\n"), consolePaths("qqbot-group-agent-staging"));
  const settings = spawnSync("node", ["scripts/staging-builds.mjs", "settings", "qqbot-reports-staging"], { encoding: "utf8" });
  assert.equal(settings.status, 0);
  assert.deepEqual(JSON.parse(settings.stdout), consoleSettings("qqbot-reports-staging"));
});

test("--env 缺失的 env 块和未知 Worker 都会报错", () => {
  assert.throws(() => deployTarget("npx wrangler deploy --env nope", "connector/wrangler.jsonc"), /没有 env\.nope/);
  assert.throws(() => guard("qqbot-connector"), /未知/);
});

test("guard CLI：通过退出 0，未知名退出 1", () => {
  const ok = spawnSync("node", ["scripts/staging-builds.mjs", "guard", "qqbot-reports-staging"], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  const bad = spawnSync("node", ["scripts/staging-builds.mjs", "guard", "qqbot-reports"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
});

test("监听路径包含自己的目录、package.json、lockfile，以及打包进去的全部 src/ 文件", () => {
  for (const w of STAGING_WORKERS) {
    const patterns = watchPaths(w.worker);
    assert.ok(patterns.some((p) => p === `${w.config.split("/")[0]}/**`));
    assert.ok(patterns.includes("package.json") && patterns.includes("pnpm-lock.yaml"));
    const missing = importClosure(ENTRY[w.worker]).filter((f) => !watchMatches(patterns, f));
    assert.deepEqual(missing, [], `${w.worker} 打包了这些文件但没有监听：${missing.join(", ")}`);
  }
});

test("监听路径互不越界：不会监听别的 Worker 目录", () => {
  const dirs = ["connector", "group-agent", "reports", "scheduler", "content-webhook"];
  for (const w of STAGING_WORKERS) {
    const own = w.config.split("/")[0];
    for (const d of dirs.filter((x) => x !== own)) assert.ok(!watchPaths(w.worker).includes(`${d}/**`));
  }
});

test("每个 Worker 配置保留 keep_vars，构建不会覆盖控制台变量", () => {
  for (const w of STAGING_WORKERS) {
    const cfgPath = existsSync(w.config) ? w.config : w.config.replace(/wrangler\.jsonc$/, "wrangler.example.jsonc");
    assert.equal(parseJsonc(readFileSync(cfgPath, "utf8")).keep_vars, true, cfgPath);
  }
});

test("所有 workflow 均不再执行 wrangler deploy，deploy-staging.yml 与 release-deploy.yml 锁定分支与 ubuntu-24.04", () => {
  for (const f of readdirSync(".github/workflows")) {
    const text = readFileSync(join(".github/workflows", f), "utf8").replace(/\r\n/g, "\n");
    const code = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
    assert.doesNotMatch(code, /wrangler\s+deploy/, f);
    if (f === "release-deploy.yml") {
      assert.match(code, /branches:\s*\[production\]/);
      assert.match(code, /workflow_dispatch:/);
      assert.doesNotMatch(code, /\bpull_request\b|\bschedule\b/);
      assert.match(code, /runs-on:\s*ubuntu-24\.04/);
      assert.doesNotMatch(code, /CI_RUNS_ON|self-hosted/);
      assert.match(code, /^permissions:\n\s+contents:\s*read$/m);
      assert.match(code, /persist-credentials:\s*false/);
      assert.match(code, /VPS_DEPLOY_KEY/);
      assert.match(code, /"deploy prod \$\{TARGET_SHA\}"/);
    } else if (f === "deploy-staging.yml") {
      assert.match(code, /branches:\s*\[main\]/);
      assert.match(code, /workflow_dispatch:/);
      assert.doesNotMatch(code, /\bpull_request\b|\bschedule\b/);
      assert.match(code, /runs-on:\s*ubuntu-24\.04/);
      assert.doesNotMatch(code, /CI_RUNS_ON|self-hosted/);
      assert.match(code, /^permissions:\n\s+contents:\s*read$/m);
      assert.match(code, /VPS_DEPLOY_KEY/);
      assert.match(code, /"deploy staging \$\{TARGET_SHA\}"/);
    }
  }
  assert.ok(existsSync("scripts/staging-builds.mjs"));
});
