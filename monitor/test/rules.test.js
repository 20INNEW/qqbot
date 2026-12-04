import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, evaluate, settings, unsend } from "../lib/rules.js";

const MIN = 60_000;
const beat = (over = {}) => ({ v: 1, environment: "production", connected: true, pending: 0, overdueTasks: 0, degraded: [], unhandledRejections: 0, uptimeSec: 1, ...over });

/** 按时间线跑一遍：每一步要么是一次心跳（带 beat），要么是一次定时检查；收集每一步发出的通知。 */
function run(steps, cfg = DEFAULTS) {
  let state;
  const out = [];
  for (const [minute, b] of steps) {
    const r = evaluate(state, minute * MIN, cfg, b);
    state = r.state;
    for (const n of r.notices) out.push(`${minute}:${n.rule}:${n.kind}`);
  }
  return { out, state };
}
const beats = (from, to, b = beat()) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, b]);
const checks = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => [from + i]);

test("rules (#319): each incident alerts once and recovers once", () => {
  const cases = [
    ["healthy beats never alert", [...beats(0, 30)], []],
    ["no beat ever seen: nothing to compare against", [...checks(0, 30)], []],
    ["beats stop: alert after 3 minutes, once", [...beats(0, 5), ...checks(6, 20)], ["9:stale:alert"]],
    ["beats come back: one recovery", [...beats(0, 5), ...checks(6, 12), ...beats(13, 14)], ["9:stale:alert", "13:stale:recover"]],
    ["a gap shorter than the threshold is ignored", [...beats(0, 5), ...checks(6, 8), ...beats(9, 12)], []],
    ["QQ disconnected for 3 minutes", [...beats(0, 2), ...beats(3, 10, beat({ connected: false })), ...beats(11, 12)], ["6:disconnected:alert", "11:disconnected:recover"]],
    ["a short reconnect blip is ignored", [...beats(0, 2), ...beats(3, 4, beat({ connected: false })), ...beats(5, 12)], []],
    ["backlog at the threshold for 5 minutes", [...beats(0, 1), ...beats(2, 9, beat({ pending: 10 })), ...beats(10, 11)], ["7:backlog:alert", "10:backlog:recover"]],
    ["backlog below the threshold never alerts", [...beats(0, 1), ...beats(2, 30, beat({ pending: 9 }))], []],
  ];
  for (const [name, steps, expected] of cases) assert.deepEqual(run(steps).out, expected, name);
});

test("rules (#319): while beats are stale, the last beat's connection and backlog are frozen, neither alerted nor recovered", () => {
  // Up to minute 4 the last beat is fresh enough: it shows 3 minutes disconnected. After that the beats are stale.
  const { out, state } = run([...beats(0, 1, beat({ connected: false, pending: 50 })), ...checks(2, 30)]);
  assert.deepEqual(out, ["3:disconnected:alert", "5:stale:alert"]);
  assert.equal(state.rules.disconnected.firing, true, "not recovered from a stale snapshot");
  assert.equal(state.rules.backlog?.firing, undefined, "backlog never reached 5 minutes on fresh data");
});

test("rules (#319): a flapping problem inside the cooldown is not re-alerted, and its recovery is not sent", () => {
  const down = (from, to) => beats(from, to, beat({ connected: false }));
  const { out } = run([...beats(0, 1), ...down(2, 6), ...beats(7, 8), ...down(9, 13), ...beats(14, 15), ...down(16, 40), ...beats(41, 42)]);
  // 5: first alert; 7: recovery; 12: second incident inside 15 minutes, silent; 19: still inside the cooldown, silent;
  // the incident starting at 16 keeps firing silently until 41, so its recovery is silent too.
  assert.deepEqual(out, ["5:disconnected:alert", "7:disconnected:recover"]);
  const later = run([...beats(0, 1), ...down(2, 6), ...beats(7, 30), ...down(31, 40)]);
  assert.deepEqual(later.out, ["5:disconnected:alert", "7:disconnected:recover", "34:disconnected:alert"], "after the cooldown it alerts again");
});

test("rules (#319): alert texts carry only fixed words and numbers", () => {
  let state;
  const notices = [];
  for (const [m, b] of [...beats(0, 1, beat({ connected: false, pending: 12 })), ...beats(2, 6, beat({ connected: false, pending: 12 })), ...checks(7, 12), [13, beat({ connected: true, pending: 0 })]]) {
    const r = evaluate(state, m * MIN, DEFAULTS, b);
    state = r.state;
    notices.push(...r.notices);
  }
  const texts = Object.fromEntries(notices.map((n) => [`${n.rule}:${n.kind}`, n.text]));
  assert.match(texts["disconnected:alert"], /^NapCat 登录连接断开已经 3 分钟/);
  assert.match(texts["backlog:alert"], /^消息队列积压 12 条，已经持续 5 分钟/);
  assert.match(texts["stale:alert"], /^Mac mini 转发程序 4 分钟没有心跳/);
  assert.match(texts["stale:recover"], /^Mac mini 转发程序心跳恢复，中断了约 \d+ 分钟/);
});

test("rules (#1740): disconnected recovery text refers to NapCat 登录连接", () => {
  let state;
  const notices = [];
  for (const [m, b] of [...beats(0, 1), ...beats(2, 6, beat({ connected: false })), ...beats(7, 8)]) {
    const r = evaluate(state, m * MIN, DEFAULTS, b);
    state = r.state;
    notices.push(...r.notices);
  }
  const texts = Object.fromEntries(notices.map((n) => [`${n.rule}:${n.kind}`, n.text]));
  assert.match(texts["disconnected:alert"], /^NapCat 登录连接断开已经 3 分钟/);
  assert.match(texts["disconnected:recover"], /^NapCat 登录连接恢复，断开了约 5 分钟/);
});

test("rules (#319): an alert that could not be sent is retried at the next check, without starting the cooldown", () => {
  let { state } = run([...beats(0, 5), ...checks(6, 8)]);
  let r = evaluate(state, 9 * MIN, DEFAULTS);
  assert.deepEqual(r.notices.map((n) => n.kind), ["alert"]);
  state = unsend(r.state, r.notices[0], state.rules.stale);
  r = evaluate(state, 10 * MIN, DEFAULTS);
  assert.deepEqual(r.notices.map((n) => `${n.rule}:${n.kind}`), ["stale:alert"]);
  assert.equal(r.state.rules.stale.lastAlertAt, 10 * MIN);
});

test("rules (#319): a recovery notice that could not be sent is retried, and dropped if the problem is back", () => {
  let { state } = run([...beats(0, 5), ...checks(6, 10)]);
  assert.equal(state.rules.stale.firing, true);
  let before = state.rules.stale;
  let r = evaluate(state, 11 * MIN, DEFAULTS, beat());
  assert.deepEqual(r.notices.map((n) => n.kind), ["recover"]);
  state = unsend(r.state, r.notices[0], before);
  assert.equal(state.rules.stale.firing, true, "still marked as alerting");
  r = evaluate(state, 12 * MIN, DEFAULTS, beat());
  assert.deepEqual(r.notices.map((n) => `${n.rule}:${n.kind}`), ["stale:recover"], "retried at the next beat");
  assert.match(r.notices[0].text, /中断了约 \d+ 分钟/);
  assert.equal(r.state.rules.stale.firing, undefined);
});

test("settings (#319): thresholds come from Worker variables, invalid values fall back to the defaults", () => {
  assert.deepEqual(settings({}), DEFAULTS);
  assert.deepEqual(settings({ STALE_MINUTES: "5", BACKLOG_PENDING: "20", COOLDOWN_MINUTES: "-1", BACKLOG_MINUTES: "x" }), { ...DEFAULTS, staleMs: 5 * MIN, backlogPending: 20 });
});
