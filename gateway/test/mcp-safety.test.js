// #1186: returned text safety (https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md「返回内容的安全处理」). Every shared case in
// vendor/jiajia-mcp/safety-cases.json must pass here, including the my_questions one the anonymous tier cannot call yet.
import test from "node:test";
import assert from "node:assert/strict";
import { boundedText, cleanResult, cleanText } from "../worker/mcp-safety.js";
import SAFETY from "../vendor/jiajia-mcp/safety-cases.json" with { type: "json" };

test("every shared safety case: nothing in removed survives cleaning", () => {
  assert.ok(SAFETY.cases.length >= 10);
  for (const c of SAFETY.cases) {
    const out = cleanText(c.input);
    for (const s of c.removed) assert.ok(!out.includes(s), `${c.id}: 「${s}」 survived in ${JSON.stringify(out)}`);
  }
});

test("boundary cases stay inside a fence the content cannot forge", () => {
  for (const c of SAFETY.cases.filter((c) => c.boundary)) {
    const cleaned = cleanText(c.input);
    const text = boundedText("NOTICE", { body: cleaned });
    const [, fence] = /<<<(jiajia-content-[0-9a-f]{8})\n/.exec(text) ?? [];
    assert.ok(fence, c.id);
    const inside = text.slice(text.indexOf(`<<<${fence}\n`) + fence.length + 4, text.lastIndexOf(`\n${fence}>>>`));
    assert.ok(inside.includes(JSON.stringify(cleaned).slice(1, -1)), `${c.id}: content outside the fence`);
    // The content itself can neither close the fence nor open a new one.
    assert.equal(text.split(`${fence}>>>`).length, 2, c.id);
    assert.ok(!cleaned.includes(fence), c.id);
  }
  const a = boundedText("N", {}), b = boundedText("N", {});
  assert.notEqual(/jiajia-content-\w+/.exec(a)[0], /jiajia-content-\w+/.exec(b)[0], "the fence changes every time");
});

test("what is cleaned, and what is left alone", () => {
  assert.equal(cleanText("看 ![图](https://x.example/a.png) 和 ![b][ref]"), "看 [图片] 和 [图片]");
  assert.equal(cleanText("a<iframe src=//x.example></iframe>b<!-- hidden -->c"), "abc");
  assert.equal(cleanText("x < y 且 y > z"), "x < y 且 y > z", "comparisons are not tags");
  assert.equal(cleanText("联系 a.b+c@mail.example.com"), "联系 [邮箱已打码]");
  assert.equal(cleanText("qq号：1234567"), "qq [已打码]");
  // #1296: group numbers, with the words people write them with. Short numbers and unrelated digits stay.
  assert.equal(cleanText("群号：987654321"), "群号 [已打码]");
  assert.equal(cleanText("加群 123456789 一起聊"), "加群 [已打码] 一起聊");
  assert.equal(cleanText("QQ群 12345678"), "QQ群 [已打码]");
  assert.equal(cleanText("群 12345678901 和 QQ 12345678"), "群 [已打码] 和 QQ [已打码]");
  assert.equal(cleanText("群里有 300 人，群友1234"), "群里有 300 人，群友1234");
  assert.equal(cleanText("电话 13800138000"), "电话 [手机号已打码]");
  assert.equal(cleanText("版本 v1.20261006.1，订单 2026102800001"), "版本 v1.20261006.1，订单 2026102800001", "other digit runs stay");
  assert.equal(cleanText("@群友 7557 说得对，@张三，你呢"), "@群友 7557 说得对，@群友，你呢");
  assert.equal(cleanText("（@张三）\n@李四 看看"), "（@群友）\n@群友 看看");
  // Package names and code are technical content, not nicknames.
  assert.equal(cleanText("装 @types/node 和 npm i @scope/pkg"), "装 @types/node 和 npm i @scope/pkg");
  assert.equal(cleanText("用 `@Override` 标注"), "用 `@Override` 标注");
  assert.equal(cleanText("```java\n@Override\nvoid run() {}\n```"), "```java\n@Override\nvoid run() {}\n```");
  // Chinese often glues the @ to the previous word: still a mention. After an ASCII letter, digit or _ it is not.
  assert.equal(cleanText("问题@张三"), "问题@群友");
  assert.equal(cleanText("谢谢@张三，下次见"), "谢谢@群友，下次见");
  assert.equal(cleanText("git checkout HEAD@{1}"), "git checkout HEAD@{1}");
  assert.equal(cleanText("第一行\n第二行\t缩进\u0007"), "第一行\n第二行\t缩进");
  assert.equal(cleanText("参考 [文档](https://docs.example/a)"), "参考 [文档](https://docs.example/a)", "plain links stay; the tool notes say to confirm first");
});

test("structural fields are untouched; prose fields everywhere are cleaned", () => {
  const out = cleanResult({
    contentNotice: "N", url: "https://mcp.example/qa/abc?utm_source=mcp", id: "a@b.example", updatedAt: "2026-10-21T00:00:00Z",
    sources: ["https://mcp.example/qa/x?utm_source=mcp"], nextCursor: "abc",
    answer: { title: "联系 a@b.example", points: ["加 QQ 123456789"], perspectives: [{ label: "@张三", text: "x​y" }] },
    discussion: { messages: [{ role: "user", name: "群友 1", time: "t", text: "<b>粗</b>" }] },
  });
  assert.equal(out.id, "a@b.example");
  assert.equal(out.url, "https://mcp.example/qa/abc?utm_source=mcp");
  assert.deepEqual(out.sources, ["https://mcp.example/qa/x?utm_source=mcp"]);
  assert.equal(out.answer.title, "联系 [邮箱已打码]");
  assert.deepEqual(out.answer.points, ["加 QQ [已打码]"]);
  assert.deepEqual(out.answer.perspectives, [{ label: "@群友", text: "xy" }]);
  assert.equal(out.discussion.messages[0].text, "粗");
  assert.equal(out.discussion.messages[0].role, "user");
});
