// Mac mini 转发程序的外部心跳上报（#1740，沿用 #319 v1 协议）：
// 每分钟从转发程序采集固定白名单健康摘要，POST 到 qqbot-monitor Worker。
// 与 src/heartbeat.ts 保持同一份 <配置目录>/heartbeat.json 格式与 v1 负载白名单，零依赖 src/。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HEARTBEAT_INTERVAL_MS = 60_000;
const TIMEOUT_MS = 10_000;

const defaultConfigDir = () => process.env.QQBOT_CONFIG_DIR || path.join(os.homedir(), ".config", "qqbot");
const count = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/**
 * 将转发程序状态归约为 v1 心跳白名单；只输出固定字段，不携带群号、QQ 号、token 或错误信息。
 */
export function buildHeartbeat(state, meta = {}) {
  const envRaw = meta?.environment ?? state?.environment;
  const environment = envRaw === "staging" ? "staging" : "production";
  const connected = state?.napcat ? state.napcat.loggedIn === true : state?.connected === true;
  const pending = count(state?.journal ? state.journal.size : state?.pending);
  const degraded = [];
  if (state?.upstream && state.upstream.status?.()?.connected !== true) degraded.push("upstream");
  if (state?.media?.status?.()?.cache?.unhealthy === true) degraded.push("media_cache");
  const commit = meta?.commit ?? state?.commit;
  return {
    v: 1,
    environment,
    connected,
    pending,
    overdueTasks: 0,
    degraded,
    unhandledRejections: 0,
    uptimeSec: count(meta?.uptimeSec ?? state?.uptimeSec),
    ...(typeof commit === "string" && /^[0-9a-f]{7,40}$/.test(commit) ? { commit } : {}),
  };
}

export const heartbeatConfigFile = (dir = defaultConfigDir()) => path.join(dir, "heartbeat.json");

/** 文件不存在返回 undefined（功能关闭）；存在但不合法时抛出错误。 */
export function loadHeartbeatConfig(file = heartbeatConfigFile()) {
  if (!fs.existsSync(file)) return undefined;
  if (process.platform !== "win32" && (fs.statSync(file).mode & 0o077)) {
    throw new Error("heartbeat.json must be private (chmod 600)");
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("heartbeat.json is not valid JSON");
  }
  let url;
  try {
    url = new URL(String(raw?.url));
  } catch {
    throw new Error("heartbeat.json: url must be an https URL");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("heartbeat.json: url must be an https URL");
  }
  if (typeof raw?.key !== "string" || raw.key.length < 32) {
    throw new Error("heartbeat.json: key must be at least 32 characters");
  }
  return { url: url.href, key: raw.key };
}

export class HeartbeatSender {
  constructor(config, source, fetchImpl = fetch, log = console) {
    this.config = config;
    this.source = source;
    this.fetchImpl = fetchImpl;
    this.logError = typeof log === "function" ? log : (line) => log?.error?.(line);
    this.logInfo = typeof log === "function" ? log : (line) => log?.log?.(line);
    this.failing = false;
  }

  /** 单次推送，永不向外抛异常；连续失败仅首尾各记录一次日志。 */
  async beat() {
    let problem;
    try {
      const res = await this.fetchImpl(this.config.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "content-type": "application/json", authorization: `Bearer ${this.config.key}` },
        body: JSON.stringify(this.source()),
      });
      if (!res.ok) problem = String(res.status);
      else await res.body?.cancel?.().catch(() => {});
    } catch (e) {
      // 只记录错误名，防止异常 message 中带出完整上报 URL。
      problem = String(e?.name || "Error");
    }
    if (problem && !this.failing) this.logError(`[heartbeat] 推送失败（${problem}），之后连续失败不再重复记录`);
    if (!problem && this.failing) this.logInfo("[heartbeat] 推送恢复");
    this.failing = !!problem;
  }
}

/**
 * 启动定时心跳上报。未配置 heartbeat.json 时关闭并返回空 stop()；
 * 配置存在但不合法时记录警告并降级关闭，不阻断转发程序启动。
 */
export function startHeartbeat({
  dir = defaultConfigDir(),
  configFile,
  environment,
  napcat,
  journal,
  upstream,
  media = null,
  commit,
  uptimeSec = () => process.uptime(),
  intervalMs = HEARTBEAT_INTERVAL_MS,
  fetchImpl = fetch,
  log = console,
} = {}) {
  const file = configFile ?? heartbeatConfigFile(dir);
  let config;
  try {
    config = loadHeartbeatConfig(file);
  } catch (e) {
    log?.warn?.(`[connector] heartbeat disabled: ${e?.message ?? e}`);
    return { active: false, stop() {} };
  }
  if (!config) {
    log?.log?.("[heartbeat] 未配置 heartbeat.json，外部心跳关闭");
    return { active: false, stop() {} };
  }
  const env = environment === "staging" ? "staging" : "production";
  const sender = new HeartbeatSender(
    config,
    () => buildHeartbeat({ napcat, journal, upstream, media }, { environment: env, uptimeSec: uptimeSec(), commit }),
    fetchImpl,
    log,
  );
  let stopped = false;
  void sender.beat();
  const timer = setInterval(() => {
    if (!stopped) void sender.beat();
  }, intervalMs);
  timer.unref?.();
  return {
    active: true,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
