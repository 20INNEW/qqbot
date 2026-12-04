// The relay's local buffer (#327 "投递保证"): every NapCat event is written here before it goes upstream,
// and leaves only when the router acknowledges it. A restart keeps unacknowledged events and the sequence.
//
// Files in the private config directory (0600):
//   connector-state.json    { connectorId, nextSeq, dropped }
//   connector-journal.jsonl one line per event { seq, receivedAt, event }, and { upTo } when everything up to
//                           that sequence has left (acknowledged, or dropped over the limits)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LIMITS } from "../lib/protocol.js";

function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class Journal {
  constructor(dir, { now = Date.now, limits = LIMITS } = {}) {
    this.dir = dir;
    this.now = now;
    this.limits = limits;
    this.stateFile = path.join(dir, "connector-state.json");
    this.journalFile = path.join(dir, "connector-journal.jsonl");
    /** Unacknowledged entries, oldest first. */
    this.queue = [];
    this.lines = 0;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const state = fs.existsSync(this.stateFile) ? JSON.parse(fs.readFileSync(this.stateFile, "utf8")) : {};
    this.connectorId = typeof state.connectorId === "string" ? state.connectorId : crypto.randomUUID();
    this.nextSeq = Number.isSafeInteger(state.nextSeq) && state.nextSeq > 0 ? state.nextSeq : 1;
    this.dropped = Number.isSafeInteger(state.dropped) ? state.dropped : 0;
    if (fs.existsSync(this.journalFile)) {
      for (const line of fs.readFileSync(this.journalFile, "utf8").split("\n")) {
        if (!line) continue;
        let rec;
        try { rec = JSON.parse(line); } catch { continue; } // a torn last line after a crash
        if (Number.isSafeInteger(rec.upTo)) this.removeUpTo(rec.upTo);
        else if (Number.isSafeInteger(rec.seq)) { this.queue.push(rec); this.nextSeq = Math.max(this.nextSeq, rec.seq + 1); }
      }
    }
    this.compact();
  }

  get size() { return this.queue.length; }
  /** The highest sequence that has left the buffer. */
  get ackedUpTo() { return this.queue.length ? this.queue[0].seq - 1 : this.nextSeq - 1; }
  /** Entries after a sequence, in order. */
  after(seq, max = Infinity) {
    const out = [];
    for (const e of this.queue) { if (e.seq > seq) { out.push(e); if (out.length >= max) break; } }
    return out;
  }

  append(event) {
    const entry = { seq: this.nextSeq++, receivedAt: this.now(), event };
    this.queue.push(entry);
    fs.appendFileSync(this.journalFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    this.lines++;
    this.enforceLimits();
    return entry;
  }

  /** Everything up to `upTo` was received upstream. */
  ack(upTo) {
    if (upTo <= this.ackedUpTo) return;
    this.removeUpTo(upTo);
    fs.appendFileSync(this.journalFile, `${JSON.stringify({ upTo })}\n`, { mode: 0o600 });
    if (++this.lines > 2 * this.queue.length + 1000) this.compact();
  }

  /** Drops reported in the next hello; confirmed once the router has welcomed it. */
  confirmDropped(n) {
    if (!n) return;
    this.dropped = Math.max(0, this.dropped - n);
    this.saveState();
  }

  removeUpTo(upTo) {
    while (this.queue.length && this.queue[0].seq <= upTo) this.queue.shift();
  }

  /** Too many, or too old: the oldest go, and are counted. They cannot be recovered. */
  enforceLimits() {
    const now = this.now();
    let gone = 0, last = 0;
    while (this.queue.length && (this.queue.length > this.limits.bufferEvents || now - this.queue[0].receivedAt > this.limits.bufferMs)) {
      last = this.queue.shift().seq;
      gone++;
    }
    if (!gone) return;
    this.dropped += gone;
    fs.appendFileSync(this.journalFile, `${JSON.stringify({ upTo: last })}\n`, { mode: 0o600 });
    this.lines++;
    this.saveState();
  }

  saveState() {
    writePrivate(this.stateFile, JSON.stringify({ connectorId: this.connectorId, nextSeq: this.nextSeq, dropped: this.dropped }));
  }

  /** Rewrites the journal with only the remaining entries. */
  compact() {
    this.saveState();
    writePrivate(this.journalFile, this.queue.map((e) => `${JSON.stringify(e)}\n`).join(""));
    this.lines = this.queue.length;
  }
}
