// 源站外部心跳监控（#319）。源站每分钟 POST 一次健康摘要到 /heartbeat，状态存在一个 Durable Object 里；
// DO 每分钟用 alarm 检查一次，所以源站整台离线、不再推送时也能发现。
// 环境变量（Worker 设置；keep_vars 保留控制台里的值）：
//   HEARTBEAT_KEY               secret，必需。与源站 heartbeat.json 里的 key 一致；缺失时一律 503。也保护 POST /test-alert
//   ALERT_WEBHOOK_URL           secret。告警 JSON 的接收地址。不配则没有 webhook
//   ALERT_WEBHOOK_HEADER        secret，可选。鉴权头的名字，和 ALERT_WEBHOOK_HEADER_VALUE 成对，原样送出
//   ALERT_WEBHOOK_HEADER_VALUE  secret，可选。鉴权头的值。成对时优先于 ALERT_WEBHOOK_TOKEN
//   ALERT_WEBHOOK_TOKEN         secret，可选。只填 token。没配自定义头时送 Authorization: Bearer <token>
//   ALERT_TELEGRAM              变量，可选。默认关；只有 on / 1 / true 才额外发 Telegram（#424）
//   TELEGRAM_BOT_TOKEN          secret。可选的 Telegram 机器人，默认不用
//   TELEGRAM_CHAT_ID            secret。可选的 Telegram 会话，默认不用
//   LABEL                通知标题里的环境名（wrangler.jsonc 里按环境写死）
//   STALE_MINUTES / DISCONNECTED_MINUTES / BACKLOG_PENDING / BACKLOG_MINUTES / COOLDOWN_MINUTES  可选，覆盖默认阈值
import { MAX_BODY, parseHeartbeat } from "../lib/heartbeat.js";
import { evaluate, settings, unsend } from "../lib/rules.js";
import { notify } from "../lib/notify.js";

const CHECK_EVERY_MS = 60_000;
const TEST_ALERT = { rule: "test", kind: "alert", text: "测试告警：用来确认 webhook 收得到，不代表源站故障。" };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const empty = (status) => new Response(null, { status });

const digest = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
/** 先各自哈希成等长，再逐字节比较，耗时与内容无关。 */
async function sameSecret(given, expected) {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function authorized(request, env) {
  const header = request.headers.get("authorization") || "";
  return header.startsWith("Bearer ") && sameSecret(header.slice(7), env.HEARTBEAT_KEY);
}
async function readJson(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY) return undefined;
  const text = await request.text();
  if (text.length > MAX_BODY) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;
    if (route !== "POST /heartbeat" && route !== "GET /status" && route !== "POST /test-alert") return empty(404);
    if (!env.HEARTBEAT_KEY) return empty(503);
    if (!(await authorized(request, env))) return empty(401);
    const monitor = env.MONITOR.get(env.MONITOR.idFromName("origin"));
    if (route === "GET /status") return monitor.fetch("https://monitor/status");
    if (route === "POST /test-alert") {
      const declared = Number(request.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_BODY) return empty(400);
      const text = await request.text();
      if (text.length > MAX_BODY) return empty(400);
      return monitor.fetch("https://monitor/test-alert", { method: "POST" });
    }
    const beat = parseHeartbeat(await readJson(request));
    if (!beat) return empty(400);
    return monitor.fetch("https://monitor/beat", { method: "POST", body: JSON.stringify(beat) });
  },
};

/** 唯一的实例（按名字 "origin"）。状态很小，存成一个键。 */
export class Monitor {
  constructor(ctx, env, deps = {}) {
    this.ctx = ctx;
    this.env = env;
    this.now = deps.now ?? Date.now;
    this.fetchImpl = deps.fetch ?? fetch;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/status") {
      const state = (await this.ctx.storage.get("state")) ?? {};
      return json(200, { lastBeatAt: state.lastBeatAt ?? null, beat: state.beat ?? null, rules: state.rules ?? {} });
    }
    if (pathname === "/test-alert") {
      const ok = await notify(this.env, TEST_ALERT, this.fetchImpl);
      return empty(ok ? 204 : 502);
    }
    await this.check(await request.json());
    return empty(204);
  }

  async alarm() {
    await this.check();
  }

  async check(beat) {
    const now = this.now();
    const prev = await this.ctx.storage.get("state");
    let { state, notices } = evaluate(prev, now, settings(this.env), beat);
    for (const notice of notices) {
      // false：webhook 没发出去（或出口没配），撤回后下次重试。Telegram 不影响这个结果，见 lib/notify.js（#424）。
      if (!(await notify(this.env, notice, this.fetchImpl))) state = unsend(state, notice, prev?.rules?.[notice.rule]);
    }
    await this.ctx.storage.put("state", state);
    // 定时检查一直排着：alarm 里排下一次；心跳只在还没排上时补一次（第一次心跳）。
    if (!beat || (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + CHECK_EVERY_MS);
  }
}
