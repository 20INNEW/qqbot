// Reads under mediaCacheRoot run in a child process (#1691). On macOS, open() of QQ's app container can block
// forever inside the kernel. fs.promises uses the
// shared libuv pool (4 threads unless UV_THREADPOOL_SIZE is set). A capture timeout only stops waiting; the
// thread stays in __open. Once all four are stuck, DNS and websocket compression cannot run, and the upstream
// socket never reconnects. The child is SIGKILL'd on a deadline, so the parent's pool is not involved.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CATEGORY = /^[a-z0-9_]{1,40}$/;
const CODE = /^[A-Za-z_]{1,40}$/;

export const CACHE_LIMITS = Object.freeze({
  /** A local read that does not finish in this time is killed. SSD reads of an image are far shorter. */
  timeoutMs: 3_000,
  /** /health is unhealthy when a read has been running longer than this (the kill did not stick). */
  stuckMs: 8_000,
  /** SIGKILL'd children still alive after this also make /health unhealthy. */
  killGraceMs: 2_000,
  /** At the cap, further reads fail immediately instead of queueing behind a stuck child. */
  maxInFlight: 4,
  /** This many kills in a row means the directory is wedged: stop spawning until bypassMs elapses. */
  bypassAfter: 2,
  bypassMs: 10 * 60_000,
});

export class CacheReadError extends Error {
  constructor(reason, code) {
    super(reason);
    this.reason = reason;
    if (code) this.code = code;
  }
}

function errorCode(e) {
  const code = e?.cause?.code ?? e?.code ?? e?.name;
  return typeof code === "string" && CODE.test(code) ? code : undefined;
}

/**
 * The checks get_image used to run in-process (#933). `fsPromises` is injectable for unit tests; production
 * and the worker use the real fs. Returns null when there is no absolute cache root (the caller then skips
 * the cache). Throws CacheReadError otherwise, including when the file is missing.
 */
export async function readCachedFile(cacheRoot, file, maxBytes, fsPromises = fs.promises) {
  if (typeof cacheRoot !== "string" || !path.isAbsolute(cacheRoot)) return null;
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new CacheReadError("cache_bad_path");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new CacheReadError("cache_bad_path");
  let root;
  let real;
  try { root = await fsPromises.realpath(cacheRoot); } catch (e) { throw new CacheReadError("cache_root_unreadable", errorCode(e)); }
  try { real = await fsPromises.realpath(file); } catch (e) {
    throw e?.code === "ENOENT" ? new CacheReadError("cache_missing") : new CacheReadError("cache_unreadable", errorCode(e));
  }
  if (real !== root && !real.startsWith(root + path.sep)) throw new CacheReadError("cache_outside_root");
  let stat;
  let bytes;
  try {
    stat = await fsPromises.lstat(real);
    bytes = stat.isFile() && stat.size >= 1 && stat.size <= maxBytes ? await fsPromises.readFile(real) : null;
  } catch (e) { throw new CacheReadError("cache_unreadable", errorCode(e)); }
  if (!bytes) throw new CacheReadError(stat.size > maxBytes ? "cache_too_large" : "cache_not_file");
  if (bytes.length !== stat.size || bytes.length > maxBytes) throw new CacheReadError("cache_changed");
  return bytes;
}

const allLive = new Set();
let exitHooked = false;
function track(child, local) {
  allLive.add(child);
  local.add(child);
  const drop = () => { allLive.delete(child); local.delete(child); };
  child.once("close", drop);
  if (!exitHooked) {
    exitHooked = true;
    // SIGTERM/SIGINT (pm2 restart) runs this. A stuck open is in the child, so killing the child is what
    // releases it; the parent must not wait for that open to return.
    process.on("exit", () => { for (const c of allLive) { try { c.kill("SIGKILL"); } catch { /* already gone */ } } });
  }
}

/** First stdout line is JSON; on success the declared number of raw bytes follows. Never a path. */
export function parseCacheStdout(buf, maxBytes) {
  const nl = buf.indexOf(0x0a);
  if (nl < 0 || nl > 1024) throw new CacheReadError("cache_unreadable");
  let header;
  try { header = JSON.parse(buf.subarray(0, nl).toString("utf8")); } catch { throw new CacheReadError("cache_unreadable"); }
  if (!header || typeof header !== "object") throw new CacheReadError("cache_unreadable");
  if (header.ok !== true) {
    const reason = typeof header.reason === "string" && CATEGORY.test(header.reason) ? header.reason : "cache_unreadable";
    const code = typeof header.code === "string" && CODE.test(header.code) ? header.code : undefined;
    const err = new CacheReadError(reason, code);
    err.parsed = true;
    throw err;
  }
  const size = header.size;
  const bytes = buf.subarray(nl + 1);
  if (!Number.isSafeInteger(size) || size < 1 || size !== bytes.length || size > maxBytes) throw new CacheReadError("cache_changed");
  return Buffer.from(bytes);
}

const defaultWorker = fileURLToPath(new URL("./cache-read-worker.js", import.meta.url));

/**
 * One child per read. `workerPath` is the production worker; tests point it at a process whose open never returns.
 * `stop` kills this reader's children. The process-exit hook covers readers nobody stopped.
 */
export function createCacheReader({
  cacheRoot,
  timeoutMs = CACHE_LIMITS.timeoutMs,
  stuckMs = CACHE_LIMITS.stuckMs,
  killGraceMs = CACHE_LIMITS.killGraceMs,
  maxInFlight = CACHE_LIMITS.maxInFlight,
  bypassAfter = CACHE_LIMITS.bypassAfter,
  bypassMs = CACHE_LIMITS.bypassMs,
  spawnImpl = spawn,
  execPath = process.execPath,
  workerPath = defaultWorker,
  now = Date.now,
  log,
} = {}) {
  if (typeof cacheRoot !== "string" || !path.isAbsolute(cacheRoot)) throw new CacheReadError("cache_bad_path");
  const inFlight = new Map();
  const kills = new Map();
  const local = new Set();
  let seq = 0;
  let timedOut = 0;
  let recentTimeouts = 0;
  let bypassUntil = 0;
  let bypassLogged = false;

  const stats = () => {
    const t = now();
    let oldestMs = 0;
    for (const started of inFlight.values()) oldestMs = Math.max(oldestMs, t - started);
    let unreaped = 0;
    let unreapedStuck = 0;
    for (const at of kills.values()) {
      unreaped++;
      if (t - at >= killGraceMs) unreapedStuck++;
    }
    return {
      inFlight: inFlight.size,
      oldestMs,
      timedOut,
      unreaped,
      bypassed: t < bypassUntil,
      unhealthy: unreapedStuck > 0 || oldestMs > stuckMs,
    };
  };

  const noteTimeout = () => {
    timedOut++;
    recentTimeouts++;
    if (recentTimeouts >= bypassAfter) {
      bypassUntil = now() + bypassMs;
      recentTimeouts = 0;
      if (!bypassLogged) {
        bypassLogged = true;
        log?.warn?.("[connector] cache reads bypassed after repeated timeouts");
      }
    }
  };

  function read(file, maxBytes) {
    if (typeof file !== "string" || !path.isAbsolute(file) || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      return Promise.reject(new CacheReadError("cache_bad_path"));
    }
    if (now() < bypassUntil) return Promise.reject(new CacheReadError("cache_bypassed"));
    if (inFlight.size >= maxInFlight) return Promise.reject(new CacheReadError("cache_busy"));
    let child;
    try {
      child = spawnImpl(execPath, [workerPath], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch (e) {
      return Promise.reject(new CacheReadError("cache_unreadable", errorCode(e)));
    }
    if (!child?.stdout || !child?.stdin || typeof child.kill !== "function" || typeof child.once !== "function") {
      try { child?.kill?.("SIGKILL"); } catch { /* not a process */ }
      return Promise.reject(new CacheReadError("cache_unreadable"));
    }
    const id = ++seq;
    inFlight.set(id, now());
    track(child, local);
    child.stdout.on("error", () => {});
    child.stdin.on("error", () => {});
    child.on("error", () => {});
    const chunks = [];
    let length = 0;
    let over = false;
    const cap = maxBytes + 2048;
    child.stdout.on("data", (chunk) => {
      length += chunk.length;
      if (length > cap) { over = true; try { child.kill("SIGKILL"); } catch { /* already dead */ } return; }
      chunks.push(chunk);
    });
    let finished = false;
    let timer;
    const done = new Promise((resolve, reject) => {
      const fail = (err) => { if (finished) return; finished = true; clearTimeout(timer); reject(err); };
      timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        noteTimeout();
        kills.set(child, now());
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
        reject(new CacheReadError("cache_timeout"));
      }, timeoutMs);
      timer.unref?.();
      child.once("close", () => {
        inFlight.delete(id);
        kills.delete(child);
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (over) { reject(new CacheReadError("cache_too_large")); return; }
        try {
          const bytes = parseCacheStdout(Buffer.concat(chunks), maxBytes);
          recentTimeouts = 0;
          bypassLogged = false;
          resolve(bytes);
        } catch (e) {
          if (e instanceof CacheReadError && e.parsed) { recentTimeouts = 0; bypassLogged = false; }
          reject(e instanceof CacheReadError ? e : new CacheReadError("cache_unreadable", errorCode(e)));
        }
      });
    });
    try { child.stdin.end(JSON.stringify({ cacheRoot, file, maxBytes })); } catch { try { child.kill("SIGKILL"); } catch { /* already dead */ } }
    return done;
  }

  return {
    stats,
    read,
    stop() {
      for (const child of local) { try { child.kill("SIGKILL"); } catch { /* already dead */ } }
    },
  };
}
