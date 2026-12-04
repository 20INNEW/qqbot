// Proves a wedged cache open cannot take down the upstream socket (#1691).
// Four children block in open(); the parent must still resolve DNS, read a normal file,
// exchange hello / ping / ack, and reconnect. Run as its own process so a regression
// that opens in the parent can be SIGKILL'd without wedging the test runner.
import assert from "node:assert/strict";
import dns from "node:dns";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createCacheReader } from "../cache-read.js";
import { Journal } from "../journal.js";
import { Upstream } from "../upstream.js";

const quiet = { log() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(15);
  }
  throw new Error(label || "timed out");
}

const watchdog = setTimeout(() => {
  fs.writeSync(2, "watchdog: parent stayed blocked while cache opens hung\n");
  process.exit(2);
}, 14_000);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cache-hang-"));
const fifos = [];
for (let i = 0; i < 4; i++) {
  const fifo = path.join(dir, `hang-${i}`);
  execFileSync("mkfifo", [fifo]);
  fifos.push(fifo);
}
fs.writeFileSync(path.join(dir, "ok.txt"), "ok");

const reader = createCacheReader({
  cacheRoot: dir,
  timeoutMs: 9_000,
  stuckMs: 200,
  killGraceMs: 10_000,
  bypassAfter: 2,
  bypassMs: 60_000,
  workerPath: fileURLToPath(new URL("./block-open.js", import.meta.url)),
});
const reads = fifos.map((file) => reader.read(file, 1024).then(() => ({ reason: "resolved" }), (e) => e));

const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await new Promise((resolve) => wss.on("listening", resolve));
const hellos = [];
const pings = [];
let deflate = false;
wss.on("connection", (ws, req) => {
  if (String(req.headers["sec-websocket-extensions"] ?? "").includes("permessage-deflate")) deflate = true;
  ws.on("message", (data) => {
    let frame;
    try { frame = JSON.parse(String(data)); } catch { return; }
    if (frame.type === "ping") { pings.push(1); ws.send('{"type":"pong"}'); return; }
    if (frame.type === "hello") {
      hellos.push(1);
      ws.send(JSON.stringify({ type: "welcome", version: 1, mode: "cloud" }));
      return;
    }
    if (frame.type === "event") ws.send(JSON.stringify({ type: "ack", upTo: frame.seq }));
  });
});

try {
  await until(() => reader.stats().inFlight === 4 && reader.stats().unhealthy === true, 2_000, "reads did not go unhealthy");
  const during = reader.stats();
  assert.equal(during.inFlight, 4);
  assert.ok(during.oldestMs > 200);

  const looked = await Promise.race([
    dns.promises.lookup("localhost"),
    sleep(1_000).then(() => { throw new Error("lookup stalled"); }),
  ]);
  assert.ok(looked.address);
  const text = await Promise.race([
    fs.promises.readFile(path.join(dir, "ok.txt"), "utf8"),
    sleep(1_000).then(() => { throw new Error("readFile stalled"); }),
  ]);
  assert.equal(text, "ok");

  const journal = new Journal(dir);
  journal.append({ post_type: "message", message_type: "group", message_id: 1, message: [] });
  const napcat = Object.assign(new EventEmitter(), { connected: false, selfId: null, async call() { return { code: "OK" }; } });
  const up = new Upstream({
    url: `ws://127.0.0.1:${wss.address().port}/connect`,
    key: "k".repeat(32),
    env: "staging",
    journal,
    napcat,
    refuse: () => undefined,
    log: quiet,
    random: () => 0,
    media: { readCached: (file, max) => reader.read(file, max) },
  });
  up.start();
  await until(() => hellos.length === 1 && up.ready && up.status().lastAckAt != null, 2_000, "first connection did not ack");
  assert.equal(up.send({ type: "ping" }), true);
  await until(() => pings.length === 1, 1_000, "ping was not received");
  for (const client of wss.clients) client.terminate();
  await until(() => hellos.length >= 2 && up.ready, 3_000, "did not reconnect");
  assert.equal(up.send({ type: "ping" }), true);
  await until(() => pings.length >= 2, 1_000, "ping after reconnect was not received");
  assert.equal(reader.stats().inFlight, 4, "the uplink wait must not have required the cache opens to finish");

  const errors = await Promise.all(reads);
  assert.deepEqual(errors.map((e) => e.reason), ["cache_timeout", "cache_timeout", "cache_timeout", "cache_timeout"]);
  await until(() => reader.stats().inFlight === 0 && reader.stats().unreaped === 0, 2_000, "children were not reaped");
  const after = reader.stats();
  assert.equal(after.timedOut, 4);
  assert.equal(after.unhealthy, false);
  assert.equal(after.bypassed, true);
  assert.equal(deflate, false);
  const fifth = Date.now();
  const skipped = await reader.read(fifos[0], 1024).then(() => ({ reason: "resolved" }), (e) => e);
  assert.equal(skipped.reason, "cache_bypassed");
  assert.ok(Date.now() - fifth < 400, "a bypassed read must not open the file");

  up.stop();
  reader.stop();
  await new Promise((resolve) => wss.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
  clearTimeout(watchdog);
  const line = `RESULT ${JSON.stringify({
    hellos: hellos.length,
    pings: pings.length,
    timedOut: after.timedOut,
    deflate,
    lookup: true,
    readFile: true,
    unhealthyDuring: true,
    unhealthyAfter: false,
    bypassed: true,
  })}\n`;
  fs.writeSync(1, line);
  process.exit(0);
} catch (e) {
  fs.writeSync(2, `${e?.stack || String(e)}\n`);
  try { reader.stop(); } catch { /* already stopping */ }
  process.exit(1);
}
