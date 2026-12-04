// #922: history_search reads 30 days: the cloud group's own rows (history day objects plus later parts), and before the
// group moved to the cloud, the bot's archive in the same bucket. The seal job writes the history day objects.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createGroupTools, groupToolDeps, HISTORY_DAYS } from "../src/group-agent/host-tools.js";
import { SEAL_DAYS, sealCloudDays } from "../src/group-agent/seal-days.js";
import { clearRawCache, readCloudRaw } from "../src/dashboard/cloud-projection.js";

const GROUP = 20002, OTHER = 20009, ASKER = 30003;
const NOW = Date.parse("2026-10-25T04:00:00.000Z");
const iso = (day: string, time = "02:00:00") => `${day}T${time}.000Z`;

/** An R2 binding: list with prefix/startAfter, get, head and put-if-absent, counting reads. */
function bucket() {
  const objects = new Map<string, { bytes: Uint8Array; sha256: string }>();
  const reads: string[] = [];
  const binding = {
    reads,
    keys: () => [...objects.keys()].sort(),
    async list({ prefix, startAfter }: { prefix: string; startAfter?: string; cursor?: string }) {
      return { objects: [...objects.keys()].filter(k => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort().map(key => ({ key })), truncated: false };
    },
    async get(key: string) {
      reads.push(key);
      const hit = objects.get(key);
      return hit ? { arrayBuffer: async () => hit.bytes.slice().buffer } : null;
    },
    async head(key: string) {
      const hit = objects.get(key);
      return hit ? { size: hit.bytes.byteLength, customMetadata: { sha256: hit.sha256 } } : null;
    },
    async put(key: string, bytes: Uint8Array, opts?: { onlyIf?: unknown; customMetadata?: { sha256?: string } }) {
      if (objects.has(key)) return null;
      objects.set(key, { bytes, sha256: opts?.customMetadata?.sha256 ?? "" });
      return {};
    },
  };
  return binding;
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const lines = (rows: object[]) => new TextEncoder().encode(rows.map(r => JSON.stringify(r)).join("\n") + "\n");
function part(b: ReturnType<typeof bucket>, root: string, day: string, seq: number, rows: object[]) {
  const bytes = lines(rows);
  const key = `${root}sessions/${day}/part-${seq}-${sha(bytes)}.jsonl`;
  return b.put(key, bytes, { customMetadata: { sha256: sha(bytes) } });
}
function sealedDay(b: ReturnType<typeof bucket>, root: string, day: string, rows: object[]) {
  const bytes = lines(rows);
  return b.put(`${root}sessions/${day}.jsonl`, bytes, { customMetadata: { sha256: sha(bytes) } });
}
const row = (t: string, text: string, extra: object = {}) => ({ t, kind: "group", role: "user", groupId: GROUP, userId: ASKER, nick: "小明", text, ...extra });
const cloud = `cloud-groups/${GROUP}/`;

async function search(b: ReturnType<typeof bucket>, query: string) {
  const tool = createGroupTools({ groupId: String(GROUP) }, { ...groupToolDeps({}), sessions: b, now: () => NOW }).find(t => t.name === "history_search")!;
  return (await tool.execute("c", { query })).content.map(c => (c as { text?: string }).text ?? "").join("");
}

test("#922: history_search finds the group's rows from before it moved to the cloud, once each, and nothing older than 30 days", async () => {
  clearRawCache();
  const b = bucket();
  assert.equal(HISTORY_DAYS, 30);
  // The bot's archive: an imported old day (every chat of the bot) and the parts it kept writing after the switch.
  await sealedDay(b, "", "2026-10-05", [
    row(iso("2026-10-05"), "向量数据库选型讨论 上云前"),
    row(iso("2026-10-05", "03:00:00"), "向量数据库 另一个群", { groupId: OTHER }),
    { t: iso("2026-10-05", "04:00:00"), kind: "private", role: "user", userId: ASKER, text: "向量数据库 私聊" },
    row(iso("2026-10-05", "05:00:00"), "向量数据库 私有资料", { privateKnowledge: true }),
  ]);
  await sealedDay(b, "", "2026-09-10", [row(iso("2026-09-10"), "向量数据库 太久以前")]);
  await part(b, "", "2026-10-18", 1, [row(iso("2026-10-18", "01:00:00"), "向量数据库 切换当天早上"), row(iso("2026-10-18", "12:00:00"), "向量数据库 切换之后")]);
  // The cloud group's own parts start at the switch; the bot logged the same later message too.
  await part(b, cloud, "2026-10-18", 1, [row(iso("2026-10-18", "12:00:00"), "向量数据库 切换之后")]);
  await part(b, cloud, "2026-10-24", 1, [row(iso("2026-10-24"), "向量数据库 昨天")]);
  const found = await search(b, "向量数据库");
  assert.match(found, /上云前/);
  assert.match(found, /切换当天早上/);
  assert.match(found, /昨天/);
  // Each hit is a 【time】 line (context lines below it are indented); the message both sides logged is one hit.
  assert.equal(found.split("\n").filter(line => /^【[^】]+】小明\(30003\): 向量数据库 切换之后$/.test(line)).length, 1, "the message both sides logged appears once");  assert.doesNotMatch(found, /另一个群|私聊|私有资料|太久以前/);
});

test("#922: the seal job joins finished days into history day objects, and history_search reads them instead of the parts", async () => {
  clearRawCache();
  const b = bucket();
  for (let seq = 1; seq <= 5; seq++) await part(b, cloud, "2026-10-20", seq, [row(iso("2026-10-20", `0${seq}:00:00`), `第 ${seq} 条 例会`)]);
  await part(b, cloud, "2026-10-24", 1, [row(iso("2026-10-24"), "昨天的例会")]);
  await part(b, cloud, "2026-10-25", 1, [row(iso("2026-10-25", "00:30:00"), "今天的例会")]);
  assert.deepEqual(await sealCloudDays({ CLOUD_GROUPS: `${GROUP}` }, NOW, () => {}), { status: "not_configured", sealed: 0, failed: 0 });
  const result = await sealCloudDays({ SESSION_BUCKET: b as any, CLOUD_GROUPS: `${GROUP}` }, NOW, () => {});
  // #1001: yesterday has ended, so it is sealed too (before the report Workflow reads it); today is not.
  assert.deepEqual(result, { status: "done", sealed: 2, failed: 0 }, "the finished days are sealed, today is not");
  assert.ok(b.keys().includes(`${cloud}history/2026-10-20/upto-5.jsonl`));
  assert.ok(b.keys().includes(`${cloud}history/2026-10-24/upto-1.jsonl`));
  assert.ok(!b.keys().some(key => key.startsWith(`${cloud}history/2026-10-25/`)));
  assert.deepEqual(await sealCloudDays({ SESSION_BUCKET: b as any, CLOUD_GROUPS: `${GROUP}` }, NOW, () => {}), { status: "done", sealed: 0, failed: 0 }, "nothing new, nothing written");
  // A late part is read after the day object, and the next run writes a higher one.
  await part(b, cloud, "2026-10-20", 6, [row(iso("2026-10-20", "09:00:00"), "第 6 条 例会 晚到")]);
  clearRawCache();
  b.reads.length = 0;
  const found = await search(b, "例会");
  assert.match(found, /第 6 条 例会 晚到/);
  assert.ok(!b.reads.some(key => /2026-10-20\/part-[1-5]-/.test(key)), "the sealed parts are not read again");
  assert.ok(b.reads.includes(`${cloud}history/2026-10-20/upto-5.jsonl`));
  assert.deepEqual(await sealCloudDays({ SESSION_BUCKET: b as any, CLOUD_GROUPS: `${GROUP}` }, NOW, () => {}), { status: "done", sealed: 1, failed: 0 });
  assert.ok(b.keys().includes(`${cloud}history/2026-10-20/upto-6.jsonl`));
  // #1001: the review and the reports read the day object and the later parts too: the same six rows, one read
  // for the sealed day instead of one per part.
  clearRawCache();
  b.reads.length = 0;
  const review = await readCloudRaw(b as any, [GROUP], "2026-10-20", "2026-10-20");
  assert.equal(review.entries.length, 6);
  assert.deepEqual(review.entries.map(e => e.text), [1, 2, 3, 4, 5].map(seq => `第 ${seq} 条 例会`).concat("第 6 条 例会 晚到"));
  assert.deepEqual(b.reads, [`${cloud}history/2026-10-20/upto-6.jsonl`], "one read for the whole day");
  assert.equal(SEAL_DAYS, HISTORY_DAYS);
});
