import assert from "node:assert/strict";
import test from "node:test";
import { collapseDuplicateQa, dedupeQaEntries, qaListSubtitle } from "../lib/qa-list.js";

const row = (question, answer, at, askedOn = at.slice(0, 10)) => ({ question, answer, at, askedOn });

test("a concrete question keeps the longer answer, then the newer one", () => {
  const question = "metabot这个项目有啥优点吗，对比astrbot";
  const kept = dedupeQaEntries([
    row(question, "短回答，只有一句。", "2026-09-20T13:00:00.000Z"),
    row(question, "长回答。".repeat(40), "2026-09-20T01:00:00.000Z"),
  ]);
  assert.deepEqual(kept.map((item) => item.index), [1]);
  assert.equal(kept[0].subtitle, undefined);
  const tied = dedupeQaEntries([
    row(question, "一样长的回答甲。", "2026-09-20T01:00:00.000Z"),
    row(question, "一样长的回答乙。", "2026-09-20T13:00:00.000Z"),
  ]);
  assert.deepEqual(tied.map((item) => item.index), [1]);
});

test("short prompts with different answers stay, and carry the date plus the opening", () => {
  const first = "先看仓库的目录结构，再决定从哪读。";
  const second = "这条是在讲缓存怎么失效，不是仓库。";
  const kept = dedupeQaEntries([
    row("看看这个", first, "2026-09-20T02:00:00.000Z", "2026-09-20"),
    row("看看这个", second, "2026-10-01T02:00:00.000Z", "2026-10-01"),
  ]);
  assert.deepEqual(kept.map((item) => item.index), [0, 1]);
  assert.equal(kept[0].subtitle, qaListSubtitle("2026-09-20", first));
  assert.match(kept[0].subtitle, /^2026-09-20 · 先看仓库的目录结构/);
  assert.match(kept[1].subtitle, /^2026-10-01 · 这条是在讲缓存怎么失效/);
  assert.notEqual(kept[0].subtitle, kept[1].subtitle);
});

test("short prompts whose date and opening match keep only the longer answer", () => {
  const opening = "先看仓库的目录结构，后面还有更多说明。";
  const kept = dedupeQaEntries([
    row("看看这个", opening, "2026-09-20T01:00:00.000Z", "2026-09-20"),
    row("看看这个", `${opening}另外补了一整段做法，所以更完整。`, "2026-09-20T02:00:00.000Z", "2026-09-20"),
  ]);
  assert.deepEqual(kept.map((item) => item.index), [1]);
  assert.match(kept[0].subtitle, /^2026-09-20 · /);
});

test("a short concrete title still shows the date after the duplicate is dropped", () => {
  const kept = dedupeQaEntries([
    row("ci是什么", "短。", "2026-10-02T02:00:00.000Z"),
    row("ci是什么", "持续集成，每次提交都跑一遍检查。", "2026-10-01T02:00:00.000Z"),
  ]);
  assert.deepEqual(kept.map((item) => item.index), [1]);
  assert.match(kept[0].subtitle, /^2026-10-01 · 持续集成/);
});

test("a reply prefix is not the answer opening or the length", () => {
  const question = "缓存失效应该怎么设计才比较稳妥";
  const kept = dedupeQaEntries([
    row(question, "回复 群友 1：只有这几个字。", "2026-10-03T02:00:00.000Z"),
    row(question, "给键设置 TTL，到期删除，并给过期时间加抖动。", "2026-10-02T02:00:00.000Z"),
  ]);
  assert.deepEqual(kept.map((item) => item.index), [1]);
  assert.equal(qaListSubtitle("2026-10-02", "回复 群友 1：给键设置 TTL，到期删除。"), "2026-10-02 · 给键设置 TTL，到期删除。");
});

test("collapse keeps non-qa rows, drops the shorter duplicate, and does not invent ids", () => {
  const question = "metabot这个项目有啥优点吗，对比astrbot";
  const items = [
    { kind: "standalone", id: "note", t: "2026-09-21T00:00:00.000Z", message: { text: question } },
    { kind: "qa", id: "short", t: "2026-09-20T13:00:00.000Z", question: { text: question }, answer: { text: "短。" } },
    { kind: "qa", id: "long", t: "2026-09-20T01:00:00.000Z", question: { text: question }, answer: { text: "长回答。".repeat(20) } },
    { kind: "qa", id: "other", t: "2026-09-19T00:00:00.000Z", question: { text: "另一个完全不同的问题怎么做" }, answer: { text: "另一条。" } },
  ];
  const listed = collapseDuplicateQa(items, (item) => item.t.slice(0, 10));
  assert.deepEqual(listed.map((item) => item.id), ["note", "long", "other"]);
  assert.equal(listed.some((item) => item.id === "withdrawn"), false);
  assert.equal(listed.find((item) => item.id === "long").listSubtitle, undefined);
  assert.equal(listed.find((item) => item.id === "other").listSubtitle, undefined);
});

test("pages of a collapsed search do not repeat or skip", () => {
  const items = [];
  for (let i = 0; i < 4; i++) {
    const question = `缓存怎么设计才不会同时失效 ${i}`;
    items.push({ kind: "qa", id: `new-${i}`, t: `2026-11-0${i + 1}T02:00:00.000Z`, question: { text: question }, answer: { text: "短。" } });
    items.push({ kind: "qa", id: `old-${i}`, t: `2026-10-0${i + 1}T02:00:00.000Z`, question: { text: question }, answer: { text: "给每个键单独的过期时间，并错开失效。".repeat(3) } });
  }
  const listed = collapseDuplicateQa(items, (item) => item.t.slice(0, 10));
  assert.equal(listed.length, 4);
  const page = (n) => listed.slice((n - 1) * 2, n * 2);
  assert.deepEqual(page(1).map((item) => item.id), ["old-0", "old-1"]);
  assert.deepEqual(page(2).map((item) => item.id), ["old-2", "old-3"]);
  assert.equal(new Set([...page(1), ...page(2)].map((item) => item.id)).size, 4);
});
