// QQ 接入端的转发程序（#327、#328）：和 NapCat 一起运行，把事件交给 qqbot-connector 并执行下发动作。
// 保留配置目录下 connector-state.json 与 connector-journal.jsonl，严禁双机同时登录同一 QQ。
//
//   node connector/host/main.js     （pm2 也启动 main.js；本文件只导出函数）
//
// 配置：<配置目录>/connector.json（0600），配置目录是 QQBOT_CONFIG_DIR，默认 ~/.config/qqbot。
//   {
//     "env": "production" | "staging",
//     "url": "wss://qqbot-connector.<账号子域>.workers.dev/connect",
//     "key": "<CONNECTOR_KEY>",
//     "listenPort": 3201,            NapCat 反向 WS 连这里（只监听 127.0.0.1）
//     "napcatToken": "<access token>",
//     "healthPort": 3202,            本机 /health
//     "groups": [<群号>…]             只给 staging：允许发送的群，和 staging 的 config.groups 一致
//     "mediaUploadUrl": "https://…/media",  可选：get_image、文档读取和云上群图片到达时（#1036）的字节经它进 R2；不配时启动打一行警告（#964）
//   }
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHeartbeat } from "./heartbeat.js";
import { Journal } from "./journal.js";
import { capturableImages, captureEventImages, createMediaUploader } from "./media.js";
import { NapCatSide } from "./napcat.js";
import { Upstream } from "./upstream.js";
import { RecentSenders, refusal } from "./policy.js";
import { CloudMessages, MODE, cloudGroupSet } from "../lib/mode.js";
import { annotateGroupEvent } from "../lib/annotate-event.js";
import { RecentBinders } from "../lib/private-bind.js";
import { cloudBindingEnabled } from "../../src/accounts/bind-code.js";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function bootCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

function mergePlain(base, over) {
  if (!base || typeof base !== "object" || Array.isArray(base) || !over || typeof over !== "object" || Array.isArray(over)) return over;
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = value && typeof value === "object" && !Array.isArray(value) && base[key] && typeof base[key] === "object" && !Array.isArray(base[key])
      ? mergePlain(base[key], value) : value;
  }
  return out;
}

/** Live group list, admins, and rate limits from the bot config. Missing config does not invent a model. */
function botPolicy(root) {
  try {
    const base = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
    const overFile = path.join(root, "config.override.json");
    const merged = fs.existsSync(overFile) ? mergePlain(base, JSON.parse(fs.readFileSync(overFile, "utf8"))) : base;
    return {
      groups: Array.isArray(merged.groups) ? merged.groups : [],
      admins: Array.isArray(merged.admins) ? merged.admins : [],
      groupAdmins: merged.groupAdmins && typeof merged.groupAdmins === "object" ? merged.groupAdmins : {},
      rateLimit: merged.rateLimit,
      // #723: groups whose replies come from the cloud. The bot reads the same key and stays silent there.
      cloudGroups: cloudGroupSet(merged.cloudGroups),
      // #334: the bot's per-group switch for anti-repeat; the router only moderates groups marked here.
      groupPolicies: merged.groupPolicies && typeof merged.groupPolicies === "object" ? merged.groupPolicies : {},
      // #852: binding codes are answered from the cloud; the bot reads the same key and leaves private messages alone.
      // Staging is on unless false, production only when true (cloudBindingEnabled, with this relay's env).
      cloudBinding: merged.cloudBinding,
    };
  } catch {
    return null;
  }
}

export const configDir = () => process.env.QQBOT_CONFIG_DIR || path.join(os.homedir(), ".config", "qqbot");

const port = (v) => Number.isSafeInteger(v) && v > 0 && v < 65536;

/** 503 only when a cache read is past its stuck threshold (#1691). Anything else, including "not configured", is 200. */
export function healthHttpStatus(media) {
  return media?.cache?.unhealthy === true ? 503 : 200;
}
/** The private config, checked before anything starts; a bad value stops the relay with a clear message. */
export function loadConfig(dir = configDir()) {
  const file = path.join(dir, "connector.json");
  if (process.platform !== "win32" && (fs.statSync(file).mode & 0o077)) throw new Error("connector.json must be private (chmod 600)");
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  const problems = [];
  if (c.env !== "production" && c.env !== "staging") problems.push("env must be production or staging");
  let url;
  try { url = new URL(c.url); } catch {}
  if (!url || url.protocol !== "wss:" || url.pathname !== "/connect") problems.push("url must be wss://…/connect");
  if (typeof c.key !== "string" || c.key.length < 32) problems.push("key must be the CONNECTOR_KEY (32+ characters)");
  if (typeof c.napcatToken !== "string" || !c.napcatToken) problems.push("napcatToken is required");
  if (!port(c.listenPort) || !port(c.healthPort) || c.listenPort === c.healthPort) problems.push("listenPort and healthPort must be two different ports");
  if (c.env === "staging" && (!Array.isArray(c.groups) || !c.groups.every((g) => Number.isSafeInteger(g) && g > 0))) problems.push("staging needs groups (its own group ids)");
  if (c.mediaUploadUrl !== undefined) {
    let mediaUrl;
    try { mediaUrl = new URL(c.mediaUploadUrl); } catch { /* checked below */ }
    if (!mediaUrl || mediaUrl.protocol !== "https:" || mediaUrl.pathname !== "/media" || mediaUrl.username || mediaUrl.password || mediaUrl.search) problems.push("mediaUploadUrl must be https://…/media");
  }
  if (c.mediaCacheRoot !== undefined && (typeof c.mediaCacheRoot !== "string" || !path.isAbsolute(c.mediaCacheRoot))) problems.push("mediaCacheRoot must be an absolute path");
  if (problems.length) throw new Error(`connector.json: ${problems.join("; ")}`);
  return c;
}

export async function startRelay(config, dir = configDir(), log = console) {
  const journal = new Journal(dir);
  const recent = new RecentSenders();
  const cloudMessages = new CloudMessages();
  const napcat = new NapCatSide({ port: config.listenPort, token: config.napcatToken, log });
  const policy = botPolicy(repoRoot);
  // #852: only when the switch is on does this host remember who sent a binding code, so only then can a binding reply pass.
  const binders = cloudBindingEnabled(policy?.cloudBinding, config.env) ? new RecentBinders() : undefined;
  const modelDir = process.env.QQBOT_MODEL_DIR || path.join(repoRoot, "data");
  const media = config.mediaUploadUrl
    ? createMediaUploader({ endpoint: config.mediaUploadUrl, key: config.key, cacheRoot: config.mediaCacheRoot, log })
    : null;
  // #964: without it get_image passes NapCat's local result through, and the cloud's see_image never gets an r2Key.
  if (!media) log.warn?.("[connector] mediaUploadUrl is not set: get_image and document reads are not uploaded to R2, so cloud see_image cannot read images");
  const upstream = new Upstream({
    url: config.url, key: config.key, env: config.env, journal, napcat, media, log,
    // The cloud group list is read once at start: after changing cloudGroups, restart the relay with the bot.
    refuse: (action, params) => refusal(action, params, { env: config.env, groups: config.groups ?? [], recent, cloudGroups: policy?.cloudGroups ?? new Set(), cloudMessages, binders, botGroups: policy?.groups ?? [] }),
    annotate: (event) => annotateGroupEvent(event, {
      // No readable bot config is an empty whitelist: the route must not call the model.
      groups: policy?.groups ?? [], admins: policy?.admins ?? [], groupAdmins: policy?.groupAdmins ?? {},
      rateLimit: policy?.rateLimit, modelDir, groupPolicies: policy?.groupPolicies ?? {},
    }),
  });
  let captures = Promise.resolve();
  napcat.on("event", (event, receivedAt) => {
    if (event.post_type === "message" && event.message_type === "private") { recent.note(Number(event.user_id), receivedAt); binders?.note(event, receivedAt); }
    // #334: only messages this host saw arrive from a cloud group may later be withdrawn.
    cloudMessages.note(event, policy?.cloudGroups);
    const entry = journal.append(event);
    // #1036: a cloud group's images go to R2 as they arrive; the event waits for them (bounded) and goes on either way.
    // Captures run one after another, so the strict patch is never asked for two images at once.
    if (media && capturableImages(event, policy?.cloudGroups, napcat.selfId)) {
      const capture = captures.then(() => captureEventImages(event, { napcat, media, log }));
      captures = capture.then(() => {}, () => {});
      upstream.hold(entry.seq, capture);
    }
    upstream.notify();
  });
  await napcat.start();
  upstream.start();
  const health = http.createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/health") { res.writeHead(404).end(); return; }
    const mediaStatus = media ? media.status() : { configured: false };
    // 503 while a cache read is stuck past the threshold (#1691). The body still has upstream, so a caller can tell
    // a wedged open from a dead socket. Staging's waitHealthy requires HTTP 200; a stuck read is the signal to look.
    res.writeHead(healthHttpStatus(mediaStatus), { "content-type": "application/json" }).end(JSON.stringify({
      mode: MODE, cloudGroups: policy?.cloudGroups?.size ?? 0, cloudBinding: !!binders, env: config.env, napcat: napcat.connected, napcatLoggedIn: napcat.loggedIn, upstream: upstream.status(), buffered: journal.size, dropped: journal.dropped,
      media: mediaStatus,
      groupFile: media ? media.groupFileStatus() : { configured: false },
    }));
  });
  await new Promise((resolve) => health.listen(config.healthPort, "127.0.0.1", resolve));
  const heartbeat = startHeartbeat({ dir, environment: config.env, napcat, journal, upstream, media, commit: bootCommit(), log });
  log.log?.(`[connector] ${config.env} relay up (${MODE}): NapCat on 127.0.0.1:${config.listenPort}, health on 127.0.0.1:${config.healthPort}, ${journal.size} buffered`);
  return {
    journal, napcat, upstream, recent,
    async stop() { heartbeat?.stop(); upstream.stop(); try { media?.close?.(); } catch { /* already stopped */ } await napcat.stop(); await new Promise((r) => health.close(() => r())); journal.compact(); },
  };
}

