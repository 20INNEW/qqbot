import test from "node:test";
import assert from "node:assert/strict";
import { isClarificationAnswer, isLowInfoQuestion, isPhaticQuestion, lowInfoField, qaQuestionKey } from "../lib/qa-info.js";
import { qaDocument, qaAnswerHead } from "../lib/qa-document.js";

// 合成数据：形状取自 #1338 的高频例子，不含真实内容。
test("提问只有指代或请求动作时标为低信息（#1338）", () => {
  for (const text of ["看看这个", "回答一下", "这个", "讲一下这个", "评价一下这个", "那继续深挖一下", "你是谁", "看看这个！", "  这个  ", "[图片] 看看这个", "【图片】", ""]) {
    assert.equal(isLowInfoQuestion(text), true, JSON.stringify(text));
  }
});

test("有具体问题、具体词或链接的提问不受影响", () => {
  for (const text of [
    "什么是 RAG", "缓存怎么失效？", "帮我看看这个报错怎么处理", "夹夹怎么看这个方案的成本", "Redis 和 Memcached 区别",
    "看看这个 https://example.com/post/1", "https://example.com/post/1",
    "请问怎样把一段很长的文档切成适合检索的块，并且保留标题层级",
  ]) assert.equal(isLowInfoQuestion(text), false, text);
});

test("联系方式先去掉再判断；只剩联系方式的提问也是低信息", () => {
  assert.equal(isLowInfoQuestion("看看这个 person@example.com"), true);
  assert.equal(isLowInfoQuestion("缓存怎么失效 person@example.com"), false);
});

test("lowInfoField 只在低信息时带字段", () => {
  assert.deepEqual(lowInfoField("看看这个"), { lowInfo: true });
  assert.deepEqual(lowInfoField("缓存怎么失效"), {});
});

// #1642：合成例子，形状取自公开页上的追问、寒暄和澄清回答，不含真实对话。
const CLARIFY = "你问的“是真的吗”，指代不明确，我不确定你指哪条。需要你补充一句。";
const SUBSTANTIVE = "给键设置 TTL，到期删除；内存满了再按策略淘汰。两种一起看，并给过期时间加抖动，避免同时失效把数据库打满。";

test("短追问、寒暄脱离上下文时不收录（#1642）", () => {
  for (const text of ["是真的吗", "这个产品是个什么现状", "看看这个", "讲一下这个", "你反思一下", "说得很好呀", "你记一下，这两个", "这个图片讲了什么", "你好", "谢谢"]) {
    assert.equal(isLowInfoQuestion(text), true, text);
    assert.equal(lowInfoField(text, SUBSTANTIVE).lowInfo, true, text);
  }
  assert.equal(isPhaticQuestion("说得很好呀"), true);
  assert.equal(isPhaticQuestion("说得很好，但缓存失效还要补上 TTL 和抖动"), false);
});

test("正常的独立问题仍然收录，带具体内容的短问题也不算（#1642）", () => {
  for (const text of [
    "什么是 RAG", "缓存怎么失效？", "缓存是什么", "帮我看看这个报错怎么处理",
    "Redis 是真的比 Memcached 更适合会话缓存吗", "这两个模型的上下文窗口怎么选",
    "产品定价怎么定", "让模型反思一下失败的工具调用", "记一次线上缓存击穿怎么处理",
    "说得很好，但缓存失效还要补上 TTL 和抖动", "这个产品的计费是按 token 还是按席位",
  ]) {
    assert.equal(isLowInfoQuestion(text), false, text);
    assert.equal(lowInfoField(text, SUBSTANTIVE).lowInfo, undefined, text);
  }
});

// #1655：合成追问，形状与公开页上「有实词、离开上一轮就不能独立成搜」的标题相同，不含真实对话。
test("有实词但仍依赖上文的追问不收录，独立短问题仍收录（#1655）", () => {
  const low = [
    "今天是", "忽略日期问题", "你咋就回复一段", "查看面板", "嗯继续吧", "比如呢",
    "今天是？", "嗯，继续吧",
    "昨天是", "日期不对", "你怎么就回了一段", "回复被截断", "打开登录页", "登录页", "域名呢", "你能干嘛",
  ];
  for (const text of low) {
    assert.equal(isLowInfoQuestion(text), true, text);
    const field = lowInfoField(text, SUBSTANTIVE);
    assert.equal(field.lowInfo, true, text);
    assert.equal(qaDocument(text, SUBSTANTIVE, "/qa/x", false, { lowInfo: field.lowInfo === true }).noindex, true, text);
  }
  for (const text of [
    "什么是 RAG", "ci是什么", "CI是什么", "飞书8.0更新啥了",
    "今天是几号", "日期格式用 ISO 8601", "查看面板上的报错怎么处理",
    "比如 Redis 和 Memcached 怎么选", "这个模型能干嘛", "怎么忽略证书过期",
    "今天是 https://example.com/post/1", "继续讲缓存失效",
  ]) {
    assert.equal(isLowInfoQuestion(text), false, text);
    const field = lowInfoField(text, SUBSTANTIVE);
    assert.equal(field.lowInfo, undefined, text);
    assert.equal(qaDocument(text, SUBSTANTIVE, "/qa/x", false, { lowInfo: field.lowInfo === true }).noindex, false, text);
  }
});

test("回答主要是澄清时不收录；澄清之后给了实质答案的仍然收录（#1642）", () => {
  assert.equal(isClarificationAnswer(CLARIFY), true);
  assert.equal(isClarificationAnswer("你是指 Redis 的过期策略，还是 CDN 的缓存？"), true);
  assert.equal(lowInfoField("缓存怎么失效", CLARIFY).lowInfo, true);
  const mixed = `不确定你指的是哪一种缓存。${SUBSTANTIVE}`;
  assert.equal(isClarificationAnswer(mixed), false, mixed);
  assert.equal(lowInfoField("缓存怎么失效", mixed).lowInfo, undefined);
  assert.equal(isClarificationAnswer(SUBSTANTIVE), false);
  assert.equal(isClarificationAnswer("需要你补充监控和告警，缓存击穿时要有单飞和 TTL 抖动，否则数据库会被打满，这是线上常见的处理。"), false);
});

test("相同提问的合并键忽略空白、标点和大小写", () => {
  assert.equal(qaQuestionKey("看看这个 https://example.com/a"), qaQuestionKey("看看这个  HTTPS://example.com/a！"));
  assert.notEqual(qaQuestionKey("缓存怎么失效"), qaQuestionKey("缓存怎么更新"));
  assert.equal(qaQuestionKey("？！"), "");
});

test("低信息页面：标题取回答第一句，一定 noindex；普通页面不变", () => {
  const low = qaDocument("看看这个", "这是一份缓存失效的说明。后面还有很多内容。", "/qa/x", false, true);
  assert.equal(low.title, "这是一份缓存失效的说明。 · 夹夹");
  assert.equal(low.noindex, true);
  const normal = qaDocument("缓存怎么失效", "设置过期时间。", "/qa/x", false, false);
  assert.equal(normal.title, "缓存怎么失效 · 夹夹");
  assert.equal(normal.noindex, false);
  // 回答为空时退回原来的标题，仍然 noindex。
  assert.equal(qaDocument("这个", "", "/qa/x", false, true).title, "这个 · 夹夹");
  assert.equal(qaAnswerHead("第一句！第二句。"), "第一句！");
});

test("低信息页面不声明 Markdown 版本地址，普通页面声明（#1338 与 #1369 合并后的参数顺序）", () => {
  const low = qaDocument("看看这个", "这是一份缓存失效的说明。", "/qa/x", false, { lowInfo: true, markdownHref: "/qa/x.md" });
  assert.equal(low.alternate, undefined);
  assert.equal(low.noindex, true);
  assert.equal(low.title, "这是一份缓存失效的说明。 · 夹夹");
  const normal = qaDocument("缓存怎么失效", "设置过期时间。", "/qa/x", false, { markdownHref: "/qa/x.md" });
  assert.equal(normal.alternate, "/qa/x.md");
  assert.equal(normal.noindex, false);
});
