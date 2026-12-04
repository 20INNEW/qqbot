import test from "node:test";
import assert from "node:assert/strict";
import { redactDigest, redactPublicAccounts } from "../lib/public-accounts.js";

test("public text drops account shapes and keeps aliases and ordinary numbers", () => {
  const cases = [
    ["回复 群友 7（80861001）：看图。", "回复 群友 7：看图。"],
    ["回复 群友 7(80861001)：看图。", "回复 群友 7：看图。"],
    ["回复 群友 7（8086 1001）：看图。", "回复 群友 7：看图。"],
    ["回复 群友 7（8086-1001）：看图。", "回复 群友 7：看图。"],
    ["回复 群友 7（８０８６１００１）：看图。", "回复 群友 7：看图。"],
    ["（100001）", ""],
    ["年份（10001）还在", "年份还在"],
    ["端口 8080 仍在", "端口 8080 仍在"],
    ["比分 3∶0", "比分 3∶0"],
    ["以 0∶3 输给", "以 0∶3 输给"],
    ["3∶0 战胜", "3∶0 战胜"],
    ["列了 AKS", "列了 AKS"],
    ["Agent infra", "Agent infra"],
    ["go -race", "go -race"],
    ["top: 0、left: 0", "top: 0、left: 0"],
    ["top: 0, left: 0", "top: 0, left: 0"],
    ["claim_count=0", "claim_count=0"],
    ["GPT-5.6-sol 7409", "GPT-5.6-sol 7409"],
    ["群友 1234 0", "群友 1234 0"],
    ["群友 7 7409", "群友 7 7409"],
    ["群友 42 7409", "群友 42 7409"],
    ["分隔 8086 1001 结束", "分隔  结束"],
    ["分组 123 456 789 结束", "分组  结束"],
    ["号码 123456789 3∶0", "号码  3∶0"],
    ["版本 v1.2.3", "版本 v1.2.3"],
    ["日期 2026-10-23 还在", "日期 2026-10-23 还在"],
    ["群友 7 还在", "群友 7 还在"],
    ["一群123456789 还在", "一群 还在"],
    ["回复 909090909：看图。", "回复 ：看图。"],
    ["分隔 8086-1001 结束", "分隔  结束"],
    ["见 /entries?id=88888888-1111-4222-8333-555555555555 这里", "见 /entries?id=88888888-1111-4222-8333-555555555555 这里"],
    ["[来源](/entries?id=88888888-1111-4222-8333-555555555555)", "[来源](/entries?id=88888888-1111-4222-8333-555555555555)"],
    ["[回复 909090909](/entries?id=88888888-1111-4222-8333-555555555555)", "[回复 ](/entries?id=88888888-1111-4222-8333-555555555555)"],
    ["裸 id 88888888-1111-4222-8333-555555555555 还在", "裸 id 88888888-1111-4222-8333-555555555555 还在"],
    ["参数 ?id=88888888-1111-4222-8333-555555555555 还在", "参数 ?id=88888888-1111-4222-8333-555555555555 还在"],
    ["消息 0123456789abcdef01234567 还在", "消息 0123456789abcdef01234567 还在"],
    ["https://example.com/a/80861001", "https://example.com/a/80861001"],
    ["看 https://example.com/a/80861001 这里", "看 https://example.com/a/80861001 这里"],
    ["邮箱 person@example.com 之后", "邮箱  之后"],
    ["手机 13800138000", "手机 "],
    ["QQ号 80861001", ""],
    ["@80861001 说", " 说"],
    ["cq:at,qq=909090909", ""],
    ["群号：1000000001", ""],
    ["账号 80861001 停用", " 停用"],
    ["uin:1000000001", ""],
    ["群 1000000001", ""],
    ["全角８０８６１００１", "全角"],
    ["群号码：1000000001", ""],
    ["年份２０２６", "年份２０２６"],
    ["", ""],
  ];
  for (const [input, want] of cases) assert.equal(redactPublicAccounts(input), want, input);
  const once = redactPublicAccounts("回复 群友 7（80861001）：看图。群号：1000000001");
  assert.equal(redactPublicAccounts(once), once);
});

test("a report digest is copied with accounts removed", () => {
  const digest = {
    version: 1,
    overview: "回复 群友 7（80861001）：本周",
    items: [{ sourceId: "a", title: "群号：1000000001", reason: "端口 8080", originalUrls: [] }],
  };
  const out = redactDigest(digest);
  assert.equal(out.overview, "回复 群友 7：本周");
  assert.equal(out.items[0].title, "");
  assert.equal(out.items[0].reason, "端口 8080");
  assert.equal(digest.overview.includes("80861001"), true);
  assert.equal(digest.items[0].title, "群号：1000000001");
  assert.equal(redactDigest("QQ号 80861001"), "");
});

test("empty parens in code stay, empty parens left by redaction still go (#1287)", () => {
  const kept = [
    "用 `uuid.uuid4().hex` 生成。",
    "`random.random()` 和 `super().__init__(msg)`",
    "```python\ntuple = ()\nimport uuid\nprint(uuid.uuid4().hex)\n```",
    "```\nfoo( )\n```\n后面还有 `bar()`。",
    "~~~js\nrun()\n~~~",
    "```py\nx = f()",
  ];
  for (const text of kept) assert.equal(redactPublicAccounts(text), text);
  assert.equal(redactPublicAccounts("`foo()` 账号（123456789）"), "`foo()` 账号");
  assert.equal(redactPublicAccounts("```\nfoo()\n```\n（123456789）"), "```\nfoo()\n```\n");
  assert.equal(redactPublicAccounts("正文（）和 `a()` 以及()"), "正文和 `a()` 以及");
  assert.equal(redactPublicAccounts("```\nfoo()\n```\n正文（ ）"), "```\nfoo()\n```\n正文");
});

test("code empty parens do not end a link or ?id= guard early (#1287)", () => {
  const mail = "someone@example.com";
  for (const paren of ["()", "（）", "( )", "（ ）"]) {
    for (const text of [
      `/entries?id=abc\`f${paren}\`联系${mail}`,
      `/entries?id=abc\`f${paren}\` 联系 ${mail}`,
      `[看](/entries/a\`f${paren}\`b)联系${mail}`,
      `见 /docs/a\`f${paren}\`联系${mail}`,
    ]) {
      const out = redactPublicAccounts(text);
      assert.ok(!out.includes("@example.com"), `leaked: ${text} -> ${out}`);
    }
  }
});

test("fullwidth empty parens in inline code keep their width (#1287)", () => {
  for (const text of ["调用 `foo（）` 即可", "`（）` 和 `()`", "```\nfoo（ ）\n```"]) {
    assert.equal(redactPublicAccounts(text), text);
  }
});

test("empty-paren handling never leaks more than the same text without code parens (#1287)", () => {
  let seed = 20260101;
  const rand = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const pieces = [
    "/entries?id=abc", "[看](/x/y", "`f()`", "`g（）`", "`h( )`", "```\nk()\n```\n", "()", "（）",
    "联系", " ", "，", "abc", ")", "）", "`", "https://example.com/a?id=1", "QQ号 12345678",
    "someone@example.com", "群号：10000001", "12345678",
  ];
  const leaks = (s) => (s.match(/@example\.com|(?<![\d])\d{8}(?!\d)/g) ?? []).length;
  for (let i = 0; i < 3000; i++) {
    let text = "";
    for (let n = 1 + rand(8); n > 0; n--) text += pieces[rand(pieces.length)];
    // Same text with the code parens swapped for a neutral letter: a baseline with no paren special-casing.
    const neutral = text.replace(/`[^`\n]*`/g, (c) => c.replace(/[（(][\s　]*[）)]/g, "x"));
    const out = redactPublicAccounts(text);
    assert.ok(leaks(out) <= leaks(redactPublicAccounts(neutral)), `leaked more: ${JSON.stringify(text)}`);
  }
});

test("digits on both sides of an empty paren are redacted before the paren goes (#1291)", () => {
  const cases = [
    ["甲12345()123456789乙", "甲乙"],
    ["甲12345（）123456789乙", "甲乙"],
    ["甲1234567( )1234567乙", "甲乙"],
    ["甲１２３４５６７（　）１２３４５６７乙", "甲乙"],
    ["甲123()4567乙", "甲乙"],
    ["甲12()34乙", "甲1234乙"],
    ["甲（123456）()987654乙", "甲乙"],
  ];
  for (const [text, want] of cases) assert.equal(redactPublicAccounts(text), want, text);
  // #1288：代码里的空括号保留，全角括号原样不动。
  assert.equal(redactPublicAccounts("`f()` 12345()123456789"), "`f()` ");
  assert.equal(redactPublicAccounts("`g（）` 1234567（）1234567"), "`g（）` ");
});

test("digit blocks beside empty parens never survive as 5+ digit runs (#1291)", () => {
  let seed = 1291;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  const pieces = ["1234567", "98765", "123456789", "12", "345", "()", "（）", "( )", "（ ）", " ", "，", "。", "`f()`", "`g（）`", "１２３４５６７"];
  const ascii = (s) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  for (let i = 0; i < 5000; i++) {
    let text = "";
    for (let n = 1 + rand(8); n > 0; n--) {
      const piece = pieces[rand(pieces.length)];
      // 数字块之间不直接相邻：相邻本身就是一个长数字，和括号无关。
      if (/\d$/.test(ascii(text)) && /^\d/.test(ascii(piece))) continue;
      text += piece;
    }
    const out = redactPublicAccounts(text);
    // 代码段里没有数字，去掉后剩下的数字都来自正文。
    for (const run of ascii(out.replace(/`[^`]*`/g, "|")).match(/\d+/g) ?? []) {
      assert.ok(run.length < 5, `leaked ${run}: ${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
    }
  }
});

// #1328: a bare 出处 path inside fullwidth parentheses is an address; its leading digits are not an account.
test("public text keeps digits in a bare 出处 path written inside fullwidth parentheses", () => {
  const id = "079216e5-1111-4222-8333-944455556666";
  for (const path of [`/qa/${id}`, `/qa/${id}-%E6%A0%A1%E5%87%86`, `/qa/079216e5`, "/entries?id=079216e5-aaaa"]) {
    assert.equal(redactPublicAccounts(`（出处：${path}）`), `（出处：${path}）`, path);
    assert.equal(redactPublicAccounts(`（出处： ${path}）后文`), `（出处： ${path}）后文`, path);
    assert.equal(redactPublicAccounts(`(出处:${path})`), `(出处:${path})`, path);
  }
  assert.equal(redactPublicAccounts("（出处：/qa/079216e5-1111）和（123456789）"), "（出处：/qa/079216e5-1111）和");
});

// #1328 P2: the 出处 path stops at Han and at , | · } ! so an account glued after it is still redacted.
test("a QQ number or mobile glued after a bare 出处 path is redacted and the path stays intact", () => {
  const path = "/qa/079216e5-1111-4222-8333-944455556666";
  const accounts = ["12345678", "13812345678"];
  for (const tail of ["校准", "，", ",", "|", "·", "}", "!", "！", "）"]) {
    for (const acct of accounts) {
      const out = redactPublicAccounts(`出处：${path}${tail}${acct}`);
      assert.ok(!out.includes(acct), `${tail} ${acct}: ${out}`);
      assert.ok(out.includes(`出处：${path}`), `${tail} ${acct}: ${out}`);
    }
  }
  assert.equal(redactPublicAccounts("出处：/entries?id=079216e5-aaaa，联系13812345678"), "出处：/entries?id=079216e5-aaaa，联系");
});

// #1328 P2: half-width ; ) ? : . ( end a bare 出处 path too; a number glued right after must still be redacted.
test("a number glued after a bare 出处 path by a half-width ; ) ? : . is redacted", () => {
  const paths = ["/qa/0a1b2c3d", "/qa/079216e5-1111-4222-8333-944455556666", "/entries?id=079216e5-aaaa"];
  for (const sep of [";", ")", "?", ":", "."]) {
    for (const path of paths) {
      for (const acct of ["12345678", "13800138000"]) {
        const out = redactPublicAccounts(`出处：${path}${sep}${acct}`);
        assert.ok(!out.includes(acct), `${sep} ${path} ${acct}: ${out}`);
        assert.ok(out.includes(`出处：${path}`), `${sep} ${path}: ${out}`);
      }
    }
  }
});

test("fullwidth closers and Han glued after a 出处 path still redact the number (no regression)", () => {
  const path = "/qa/0a1b2c3d";
  for (const sep of ["：", "，", "。", "；", "）", "校准", "》"]) {
    const out = redactPublicAccounts(`出处：${path}${sep}13800138000`);
    assert.ok(!out.includes("13800138000"), `${sep}: ${out}`);
    assert.ok(out.includes(`出处：${path}`), `${sep}: ${out}`);
  }
});

test("arXiv ids are kept only in arXiv context; bare dotted 5+ digits are accounts (#1604)", () => {
  const keep = [
    "arXiv:2609.29204",
    "arxiv 2609.29204v2",
    "ARXIV:2609.2920",
    "arxiv.org/abs/2609.29204",
    "来源：arXiv 2609.29204v2",
    "版本 1.2.345 发布",
    "v1.2.3",
    "1.2.34567",
    "圆周率 3.14159 左右",
    "hep-th/9901001",
    "见 math.GT/0309136 一文",
  ];
  for (const text of keep) assert.equal(redactPublicAccounts(text), text, text);
  // P2-1: no arXiv context, the id is an account shape. P3: a fullwidth ａｒＸｉｖ is not a label.
  for (const text of [
    "这篇 2301.12345 很有名。", "2301.12345v2 也一样", "编号 2301.12345", "联系 2301.12345", "我的号是 2301.12345",
    "ａｒＸｉｖ 2301.12345", "ａｒＸｉｖ:2301.12345v2", "QQ 2301.12345v2", "QQ 2609.29204", "1.123456789",
    "[REDACTED]9.5", "1.[REDACTED]9", "[REDACTED]901.5", "12345.6789", "arXiv 12345.6789", "arXiv 2609.29204.5",
  ]) {
    const out = redactPublicAccounts(text);
    assert.ok(!/[0-9０-９]{5}|[0-9]{4}[.．][0-9]{4}|REDACTED|[0-9０-９]\.[0-9]\b|v2/.test(out), `${text} -> ${out}`);
  }
  assert.equal(redactPublicAccounts("这篇 2301.12345 很有名。"), "这篇  很有名。");
  assert.equal(redactPublicAccounts("论文 arXiv:2609.29204，联系 12345678").trim(), "论文 arXiv:2609.29204，");
});

test("a keyword and the number may be split by connectors or symbols and stay redacted (#1604)", () => {
  const numbers = ["12345678", "1234.56789", "2301.12345", "2301.12345v2", "123.456789"];
  const heads = ["QQ号是", "QQ=", "QQ＝", "uin=", "我的QQ是", "微信", "微信号：", "手机", "联系我", "加我", "QQ号：", `QQ${" ".repeat(6)}`, "我的号是"];
  for (const n of numbers) {
    for (const head of heads) {
      const out = redactPublicAccounts(`${head}${n}`);
      assert.ok(!/[0-9]{4,}|[0-9][.][0-9]/.test(out), `${head}${n} -> ${out}`);
      const mid = redactPublicAccounts(`说明 ${head}${n} 谢谢`);
      assert.ok(!/[0-9]{4,}|[0-9][.][0-9]/.test(mid), `${head}${n} -> ${mid}`);
    }
    const paren = redactPublicAccounts(`QQ(${n})`);
    assert.ok(!/[0-9]{4,}|[0-9][.][0-9]/.test(paren), `QQ(${n}) -> ${paren}`);
  }
});

test("a sentence that is only a keyword and a dotted number keeps one placeholder (#1604)", () => {
  for (const text of ["QQ 2301.12345v2", "联系 2301.12345", "QQ号是 1234.56789", "群 1234．56789"]) {
    assert.equal(redactPublicAccounts(text), "[已隐藏]", text);
    assert.equal(redactPublicAccounts("[已隐藏]"), "[已隐藏]");
  }
  assert.equal(redactPublicAccounts("QQ号 80861001"), "");
});
