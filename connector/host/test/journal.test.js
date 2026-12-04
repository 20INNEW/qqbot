import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Journal } from "../journal.js";
import { LIMITS } from "../../lib/protocol.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "connector-journal-"));
const ev = (id) => ({ post_type: "message", message_type: "group", message_id: id });

test("journal: unacknowledged events and the sequence survive a restart; acknowledged ones do not", () => {
  const d = dir();
  const a = new Journal(d);
  const id = a.connectorId;
  for (let i = 1; i <= 5; i++) a.append(ev(i));
  a.ack(3);
  assert.deepEqual(a.after(0).map((e) => e.seq), [4, 5]);
  const b = new Journal(d);
  assert.equal(b.connectorId, id, "the same relay keeps its id");
  assert.deepEqual(b.after(0).map((e) => [e.seq, e.event.message_id]), [[4, 4], [5, 5]]);
  assert.equal(b.append(ev(6)).seq, 6, "numbering continues");
  b.ack(6);
  const c = new Journal(d);
  assert.equal(c.size, 0);
  assert.equal(c.append(ev(7)).seq, 7, "even with nothing left, the sequence is not reused");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(d, "connector-journal.jsonl")).mode & 0o777, 0o600);
});

test("journal: a torn last line after a crash is skipped, the rest is kept", () => {
  const d = dir();
  const a = new Journal(d);
  a.append(ev(1));
  a.append(ev(2));
  fs.appendFileSync(path.join(d, "connector-journal.jsonl"), '{"seq":3,"receivedAt":');
  assert.deepEqual(new Journal(d).after(0).map((e) => e.seq), [1, 2]);
});

test("journal: over the limits the oldest go and are counted, until the router has been told", () => {
  const d = dir(), clock = { now: 1_000_000 };
  const j = new Journal(d, { now: () => clock.now, limits: { ...LIMITS, bufferEvents: 3, bufferMs: 60_000 } });
  for (let i = 1; i <= 5; i++) j.append(ev(i));
  assert.deepEqual(j.after(0).map((e) => e.seq), [3, 4, 5]);
  assert.equal(j.dropped, 2);
  clock.now += 61_000;
  j.append(ev(6));
  assert.deepEqual(j.after(0).map((e) => e.seq), [6], "too old");
  assert.equal(j.dropped, 5);
  assert.equal(new Journal(d, { limits: { ...LIMITS, bufferEvents: 3 } }).dropped, 5, "the count survives a restart");
  j.confirmDropped(5);
  assert.equal(new Journal(d).dropped, 0);
});

test("journal: an acknowledgement that does not advance is ignored; confirming drops only subtracts what was told", () => {
  const d = dir();
  const j = new Journal(d, { limits: { ...LIMITS, bufferEvents: 1 } });
  j.append(ev(1));
  j.append(ev(2));
  assert.equal(j.dropped, 1);
  j.confirmDropped(0);
  assert.equal(j.dropped, 1);
  j.ack(j.ackedUpTo);
  assert.deepEqual(j.after(0).map((e) => e.seq), [2]);
  j.confirmDropped(1);
  assert.equal(j.dropped, 0);
  j.ack(2);
  j.ack(2);
  assert.equal(j.size, 0);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(d, "connector-state.json")).mode & 0o777, 0o600);
});

test("journal: the file is compacted as acknowledgements pile up", () => {
  const d = dir();
  const j = new Journal(d);
  for (let i = 1; i <= 1500; i++) { j.append(ev(i)); j.ack(i); }
  const lines = fs.readFileSync(path.join(d, "connector-journal.jsonl"), "utf8").split("\n").filter(Boolean).length;
  assert.ok(lines < 1100, `${lines} lines`);
  assert.equal(new Journal(d).append(ev(0)).seq, 1501);
});
