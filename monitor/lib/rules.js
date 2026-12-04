// 告警规则（#319）：纯函数，不读时钟、不发通知，方便表驱动测试。
// 每条规则是一个“事故”：条件持续够久才告警，一次事故只告警一次；条件消失时，如果告过警就发一条恢复通知。
// 同一条规则在冷却时间内再次出事，不再告警（也就不发对应的恢复），避免来回抖动刷屏。

const MINUTE = 60_000;
export const DEFAULTS = { staleMs: 3 * MINUTE, disconnectedMs: 3 * MINUTE, backlogPending: 10, backlogMs: 5 * MINUTE, cooldownMs: 15 * MINUTE };
export const RULES = ["stale", "disconnected", "backlog"];

const positive = (raw, fallback) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? n : fallback; };
/** Worker 变量里的阈值（分钟、条数）；缺失或非法时用默认值。 */
export function settings(env = {}) {
  return {
    staleMs: positive(env.STALE_MINUTES, DEFAULTS.staleMs / MINUTE) * MINUTE,
    disconnectedMs: positive(env.DISCONNECTED_MINUTES, DEFAULTS.disconnectedMs / MINUTE) * MINUTE,
    backlogPending: positive(env.BACKLOG_PENDING, DEFAULTS.backlogPending),
    backlogMs: positive(env.BACKLOG_MINUTES, DEFAULTS.backlogMs / MINUTE) * MINUTE,
    cooldownMs: positive(env.COOLDOWN_MINUTES, DEFAULTS.cooldownMs / MINUTE) * MINUTE,
  };
}

/** 一条规则走一步。holding：条件此刻是否成立；onsetAt：条件从什么时候开始成立（不知道就用第一次看到的时间）。 */
function step(r = {}, holding, onsetAt, minMs, now, cooldownMs) {
  const kept = r.lastAlertAt === undefined ? {} : { lastAlertAt: r.lastAlertAt };
  if (!holding) return { r: kept, notice: r.firing && r.notified ? "recover" : undefined, since: r.since };
  const since = r.since ?? onsetAt ?? now;
  if (r.firing || now - since < minMs) return { r: { ...r, since } };
  const notify = r.lastAlertAt === undefined || now - r.lastAlertAt >= cooldownMs;
  const fired = { since, firing: true, notified: notify, lastAlertAt: notify ? now : r.lastAlertAt };
  if (notify && r.lastAlertAt !== undefined) fired.previousAlertAt = r.lastAlertAt;
  return { r: fired, notice: notify ? "alert" : undefined };
}

const minutes = (ms) => Math.max(1, Math.round(ms / MINUTE));
const TEXT = {
  stale: {
    alert: (s, now) => `Mac mini 转发程序 ${minutes(now - s.since)} 分钟没有心跳：Mac mini 可能离线、断网或睡眠，也可能是转发程序停了。`,
    recover: (s, now) => `Mac mini 转发程序心跳恢复，中断了约 ${minutes(now - s.since)} 分钟。`,
  },
  disconnected: {
    alert: (s, now) => `NapCat 登录连接断开已经 ${minutes(now - s.since)} 分钟：NapCat 未连接，或 QQ 已掉登录。`,
    recover: (s, now) => `NapCat 登录连接恢复，断开了约 ${minutes(now - s.since)} 分钟。`,
  },
  backlog: {
    alert: (s, now, beat) => `消息队列积压 ${beat?.pending ?? "?"} 条，已经持续 ${minutes(now - s.since)} 分钟。`,
    recover: (s, now) => `消息队列积压已消除，持续了约 ${minutes(now - s.since)} 分钟。`,
  },
};

/**
 * 根据上一次状态、当前时间和（可选的）新心跳，算出新状态和要发的通知。
 * 没有新心跳时由定时检查调用；转发程序断更期间，最后一次心跳里的连接和积压已经过时，这两条规则保持原样不判断。
 */
export function evaluate(prev, now, cfg = DEFAULTS, beat) {
  const state = { lastBeatAt: prev?.lastBeatAt, beat: prev?.beat, rules: { ...(prev?.rules ?? {}) } };
  if (beat) { state.lastBeatAt = now; state.beat = beat; }
  const notices = [];
  const apply = (rule, holding, onsetAt, minMs) => {
    const before = state.rules[rule] ?? {};
    const { r, notice, since } = step(before, holding, onsetAt, minMs, now, cfg.cooldownMs);
    state.rules[rule] = r;
    if (notice) notices.push({ rule, kind: notice, text: TEXT[rule][notice]({ since: r.since ?? since }, now, state.beat) });
  };
  const stale = state.lastBeatAt !== undefined && now - state.lastBeatAt > cfg.staleMs;
  apply("stale", stale, state.lastBeatAt, cfg.staleMs);
  if (!stale && state.beat) {
    apply("disconnected", state.beat.connected === false, undefined, cfg.disconnectedMs);
    apply("backlog", state.beat.pending >= cfg.backlogPending, undefined, cfg.backlogMs);
  }
  return { state, notices };
}

/**
 * 通知没发出去时撤回这一步，下一次检查会重试：
 * - 告警：撤回“已告警”，冷却时间也不算；
 * - 恢复：回到检查前的状态（仍在告警中），下一次检查条件依然不成立时再发恢复。
 */
export function unsend(state, notice, before) {
  const r = state.rules[notice.rule];
  if (notice.kind === "recover") state.rules[notice.rule] = { ...before };
  else if (r?.firing) state.rules[notice.rule] = r.since === undefined ? {} : { since: r.since, ...(r.previousAlertAt === undefined ? {} : { lastAlertAt: r.previousAlertAt }) };
  return state;
}
