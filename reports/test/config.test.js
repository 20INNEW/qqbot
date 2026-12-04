import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DAILY_CRON, WEEKLY_CRON } from "../lib/schedule.js";

const root = path.join(import.meta.dirname, "..");
const configText = fs.readFileSync(path.join(root, "wrangler.example.jsonc"), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const worker = fs.readFileSync(path.join(root, "worker", "index.js"), "utf8");

// Cloudflare weekdays are 1-7 (1 = Sunday) or three-letter names. 0 is rejected at deploy (#810).
const WEEKDAY = "([1-7]|SUN|MON|TUE|WED|THU|FRI|SAT)";
const WEEKDAY_FIELD = new RegExp(`^(\\*|${WEEKDAY}([-,]${WEEKDAY})*)$`, "i");

test("report wrangler (#810): every cron weekday is one Cloudflare accepts", () => {
  for (const cron of [...config.triggers.crons, ...config.env.production.triggers.crons]) {
    const fields = cron.split(" ");
    assert.equal(fields.length, 5, cron);
    assert.match(fields[4], WEEKDAY_FIELD, cron);
  }
});

test("report wrangler (#332): the top level is the staging worker with no production resources", () => {
  assert.equal(config.name, "qqbot-reports-staging");
  assert.deepEqual(Object.keys(config.env), ["production"], "#837: the only environment is production");
  assert.equal(config.vars.ENVIRONMENT, "staging");
  assert.equal(config.vars.TELEGRAM_ALERTS, "off");
  assert.equal(Object.hasOwn(config.vars, "ALERT_WEBHOOK_URL"), false);
  assert.equal(config.d1_databases, undefined);
  assert.equal(config.kv_namespaces, undefined);
  assert.equal(config.r2_buckets, undefined);
  assert.equal(config.routes, undefined);
  // #334 第 6 项：唯一的服务绑定是群 Worker。
  assert.deepEqual(config.services, [{ binding: "GROUP_REPORTS", service: "qqbot-group-agent-staging" }]);
  assert.equal(Object.hasOwn(config.vars, "REPORT_STEPS"), false);
  assert.deepEqual(config.triggers.crons, [DAILY_CRON, WEEKLY_CRON]);
  assert.deepEqual(config.triggers.crons, ["10 16 * * *", "20 16 * * SUN"]);
  assert.equal(config.workflows.length, 1);
  assert.equal(config.workflows[0].name, "qqbot-report-workflow-staging");
  assert.equal(config.workflows[0].class_name, "ReportWorkflow");
  assert.equal(config.workers_dev, true);
  for (const source of [configText, worker, fs.readFileSync(path.join(root, "lib", "machine.js"), "utf8")]) {
    assert.equal(source.includes("qqbot-database"), false, source.slice(0, 20));
    assert.equal(source.includes("@"), false);
  }
  assert.match(worker, /environment: this\.env\.ENVIRONMENT/);
  assert.match(worker, /class ReportWorkflow extends WorkflowEntrypoint/);
});

test("report wrangler (#837): env.production is the production worker, bound to the production group Worker", () => {
  // Bindings and vars are not inherited by wrangler environments, so production spells every one of them out.
  assert.deepEqual(config.env.production, {
    name: "qqbot-reports",
    vars: { ENVIRONMENT: "production", REPORT_TIME_ZONE: "Asia/Shanghai", TELEGRAM_ALERTS: "off" },
    services: [{ binding: "GROUP_REPORTS", service: "qqbot-group-agent" }],
    workflows: [{ name: "qqbot-report-workflow", binding: "REPORT_WORKFLOW", class_name: "ReportWorkflow" }],
    triggers: { crons: [DAILY_CRON, WEEKLY_CRON] },
  });
  assert.equal(JSON.stringify(config.env.production).includes("staging"), false);
  // #849: ALLOW_PRODUCTION stays console-only (opt-out with "off").
  assert.match(fs.readFileSync(path.join(root, "lib", "schedule.js"), "utf8"), /if \(!reportsActive\(env\)\) return \{ created: false, reason: "not_staging" \}/);
  for (const vars of [config.vars, config.env.production.vars]) {
    assert.equal("ALLOW_PRODUCTION" in vars, false);
    assert.equal("REPORT_STEPS" in vars, false);
  }
  assert.equal(config.keep_vars, true);
});

test("report ci (#332): the gateway job runs this package's tests", () => {
  const ci = fs.readFileSync(path.join(root, "..", ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /working-directory: reports/);
  assert.match(ci, /node --test test\/\*\.test\.js/);
});
