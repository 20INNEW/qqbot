// #1200: 知识缺口池第一阶段埋点。全部用假数据，不连网络、不连远程 D1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeSql } from '../src/db/sql.js';
import { summarize, type Row } from '../src/analytics/umami-summary.js';
import { redactTerm } from '../src/analytics/umami-summary.js';
import { isNoAnswer } from '../src/knowledge-gap/no-answer.js';
import { partialMissPhrase } from '../src/knowledge-gap/partial-miss.js';
import { cleanTerms, gapWeekSql, weekOf } from '../src/knowledge-gap/weekly.js';
import { indexTurn, type TurnLog } from '../src/web-agent/turn-log.js';

function database() {
  const raw = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync('gateway/migrations').filter((n) => n.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', f), 'utf8'));
  }
  return raw;
}

test('no_answer: only a delivered answer that clearly says it found nothing', () => {
  const miss = ['资料库里没有找到相关内容，建议换个问法。', '这个我不确定，群里没讨论过。', '暂时没有办法回答这个问题。', '没有查到相关资料。'];
  for (const answer of miss) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  const hit = ['Workers 的 CPU 限制是 30 秒，见条目。', '可以用 D1 的批量写入，见下面的步骤。', ''];
  for (const answer of hit) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  // 超时、失败、被拒、中止有自己的 status，不算内容缺失。
  for (const status of ['failed', 'timeout', 'aborted', 'refused', 'dropped']) {
    assert.equal(isNoAnswer({ status, answer: '没有找到相关资料。' }), false, status);
  }
  assert.equal(isNoAnswer({ status: 'ok', answer: undefined }), false);
});

test('no_answer: short or preamble-led misses still count (#1200)', () => {
  for (const answer of ['这个我搜了一圈，什么都没搜出来。', '没找到。', '没有找到。', '查不到。', '我搜了一圈，没找到相关资料。', 'Nothing found.']) {
    assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  }
  // 有实际内容的不能误判。
  for (const answer of ['我搜了一圈，Workers 的 CPU 限制是 30 秒。', '没找到官方说明，但社区常见做法是用 Queues 分批。', 'Nothing found in the docs, but D1 supports batch writes.']) {
    assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
});

test('no_answer: looks at whether the answer gives content, not at keywords', () => {
  const answered = [
    '这个问题很多人不确定，但主流做法是先用 D1 的批量写入，再按需要加索引。',
    '如果不知道从哪开始，建议先读入门条目，再看迁移说明。',
    '资料库里没有现成条目，不过可以这样做：先建表，再写迁移。',
    'I am not sure about the details, but the usual approach is to batch the writes.',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  const missed = ['群里没人聊过这个话题。', 'I could not find anything about this in the knowledge base.', '不知道。', '没有找到相关内容，建议换个问法。'];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
});

// #1301：先说查过但没找到，再列可能原因、请对方补充、提议换个问题，整体仍是没答上。原文取自 staging 验收。
const LEAD_MISS_ANSWER = `我查了，但没找到「Zorblax 框架」和「flumph 协议」的任何资料：公开搜索里搜不到这个框架、这个协议和 quantum-lattice 缓存的组合，知识库里也没有相关条目。搜索返回的 \`quantum-lattice\` 只是一个无关的物理模拟仓库，跟缓存配置没关系。

所以我没法给你这套配置，硬编一段只会是错的。可能的情况：

- 名字记混了或拼错了（框架名、协议名、缓存组件名其中某个不准）；
- 它是内部项目、私有包或小圈子工具，没公开文档；
- 它是虚构或占位命名，比如某个课程或 demo 里的假框架。

如果你能提供下面任意一项，我可以接着帮你查或者分析：
1. 框架的官网或文档链接、GitHub 仓库（贴链接我可以直接读源码看配置项）；
2. 配置文件片段、报错信息，或者你看到的实际参数名；
3. 这个「flumph 协议」在哪儿看到的（README、教程、同事消息）。

另外，如果你实际想问的是「agent 后端里怎么做缓存」这类工程问题（比如工具调用结果缓存、上下文缓存、命中率评测），说一声，我可以按你校招 AI Agent 后端的方向给你讲通用的做法和可写进简历的方案。`;

test('no_answer: a "searched but found nothing" lead followed by causes and asks is a miss (#1301)', () => {
  assert.equal(isNoAnswer({ status: 'ok', answer: LEAD_MISS_ANSWER }), true);
  const variants = [
    '我搜了一下，但是没查到「Foo 协议」的任何资料。\n\n所以我没法给你这个配置。可能的原因：\n\n- 名字拼错了；\n- 它是内部项目。\n\n如果你能提供文档链接，我可以接着帮你查。',
    '我翻了站内，却没找到相关条目。\n\n可能的情况：\n1. 名字记混了\n2. 是虚构的\n\n如果你有报错信息，告诉我，我再看看。',
    '查了一圈，没有找到这个框架的资料，搜索结果里只有一个无关的仓库。\n\n另外，如果你想问的是通用的缓存做法，说一声，我可以讲讲思路。',
    'I searched, but found nothing about this framework.\n\nPossible reasons: the name is misspelled, or it is internal.\n\nIf you can share a link, I can look again.',
    '我查了，但没找到相关资料。',
  ];
  for (const answer of variants) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  // 开头说没找到，但紧接着给了做法或事实的，仍是有内容。
  const answered = [
    '我查了，但没找到官方说明，不过可以这样做：先建表，再写迁移。',
    '我查了，没找到官方说明。\n\nWorkers 的 CPU 限制是 30 秒，超过会被终止。',
    '我查了，但没找到相关资料。\n\n可以这样配置：把 timeout 设成 60 秒，再开启重试。',
    '我查了，但没找到「Foo」，你可能想问的是 Bar：它的缓存配置在 cache.ttl，默认 60 秒。',
    '我查了站内资料，Workers 的 CPU 限制是 30 秒。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

// #1302 的修正：开头说没找到之后的附言规则不能吞掉后面的实质内容。每条都和「开头」两种写法（有无「我查了」）组合。
const LEADS = ['我查了，但没找到官方说明。', '没找到官方说明。', '搜不到这个配置的说明。'];

test('no_answer: content after a "found nothing" lead stays content (#1301)', () => {
  const contents = [
    // 「没关系/无关的」不在句首也不是指搜索结果：是在讲事实。
    'D1 单库上限是 10 GB，跟你的表数量没关系。',
    // 条件句不是整句请求补充，或不以「我可以/我再/我来」收尾：是做法。
    '如果你的库超过 10 GB，需要拆库，可以发工单申请扩容。',
    '如果你想加缓存，在 wrangler.toml 里提供一个 KV 绑定。',
    // 「没法给你」后面有转折。
    '所以我没法给你官方链接，但配置是这样的：name = "x"',
    '所以我没法给你官方链接，不过配置是这样的：name = "x"',
    // 「可能的情况/原因：」后面是实质内容。
    '可能的情况是：免费套餐每天 10 万次请求，超了就会报 1015。',
    'Possible causes: the free plan allows 100000 requests per day, beyond that you get error 1015.',
    // 列的是做法，后面没有追问。
    '可能的原因：\n\n- 把 ttl 调成 60 秒\n- 在 wrangler.toml 里加 kv_namespaces',
    '可能的原因：\n\n1. 把 ttl 调成 60 秒\n2. 重新部署',
    '可能的原因：\n\n把 ttl 调成 60 秒\n重新部署',
  ];
  for (const lead of LEADS) for (const content of contents) {
    for (const answer of [`${lead}\n\n${content}`, `${lead}${content}`]) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
});

test('no_answer: causes, asks and lists after a "found nothing" lead are a miss, marked or not (#1301)', () => {
  const tails = [
    '所以我没法给你这个配置。\n\n可能的原因：\n\n- 名字拼错了；\n- 它是内部项目。\n\n如果你能提供文档链接，我可以接着帮你查。',
    // 去掉圆点和序号的纯文本。
    '所以我没法给你这个配置。\n\n可能的原因：\n\n名字拼错了\n它是内部项目\n\n如果你能提供文档链接，我可以接着帮你查。',
    '可能的原因：名字拼错了；它是内部项目。',
    '可能的情况：\n1. 名字记混了\n2. 是虚构的\n\n如果你有报错信息，告诉我，我再看看。',
    '搜索返回的 quantum-lattice 只是一个无关的物理模拟仓库，跟缓存配置没关系。',
    // 做法列表，但后面还有追问。
    '可能的原因：\n\n- 把 ttl 调成 60 秒\n\n如果你能提供报错信息，我可以接着帮你查。',
  ];
  for (const lead of LEADS) for (const tail of tails) assert.equal(isNoAnswer({ status: 'ok', answer: `${lead}\n\n${tail}` }), true, tail);
  const missed = [
    '没找到相关资料。\n\n可能的原因：\n\n- 名字拼错了；\n- 它是内部项目。\n\n如果你能提供文档链接，我可以接着帮你查。',
    '没查到这个框架。可能的情况：\n名字拼错了\n是内部项目\n如果你有链接，贴给我，我再看看。',
    '搜不到。\n\n如果你有报错信息，告诉我，我再看看。',
    '没有找到相关资料。\n\n可能的原因：名字拼错了，或者它是内部项目。\n\nIf you can share a link, I can look again.',
    'I couldn\'t find anything about this framework.\n\nPossible reasons: the name is misspelled, or it is internal.\n\nIf you can share a link, I can look again.',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
});

// #1304：两类附言漏判。issue 里只摘录了片段，这里按片段复原完整回答（人名、链接、群号一律不出现）。
const ASK_LIST_ANSWER = `我查了，没找到「Zorblax」和「flumph」的任何资料。

如果想继续排查，能补充这些信息会更有帮助：

- 这几个名字是在哪里看到的（文章、同事消息、面试题）；
- 相关文档的链接或仓库地址；
- 报错信息或配置片段。

我拿到 URL 可以直接读正文再解读。`;
const SOURCE_GUESS_ANSWER = `站内知识库没有「Zorblax」「flumph」相关的内容，搜索引擎也没返回对得上的资料。

看起来这几个名字不是公开可查的技术栈，也可能是内部或自研组件的命名。`;

test('no_answer: an ask-for-info list or a source guess after "found nothing" is a miss (#1304)', () => {
  for (const answer of [ASK_LIST_ANSWER, SOURCE_GUESS_ANSWER]) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  const lead = '我查了，没找到「Zorblax」的任何资料。';
  const guess = '看起来这个名字不是公开可查的技术栈，也可能是内部或自研组件的命名。';
  assert.equal(isNoAnswer({ status: 'ok', answer: `${lead}\n\n${guess}` }), true);
  assert.equal(isNoAnswer({ status: 'ok', answer: `${lead}${guess}` }), true);
  assert.equal(isNoAnswer({ status: 'ok', answer: '我拿到 URL 可以直接读正文再解读。\n\n没找到相关资料。' }), true);
});

test('no_answer: concrete numbers, configs or steps next to those cues stay answered (#1304)', () => {
  const answered = [
    '站内知识库没有这方面的专门说明，不过 Workers 的 CPU 限制是 30 秒，超过会被终止。',
    '我查了，没找到官方说明。\n\n如果想继续排查，能补充这些信息会更有帮助：\n\n- 把 wrangler.toml 里 compatibility_date 设成 2025-01-01\n- 把 timeout 调成 60 秒\n\n我拿到 URL 可以直接读正文再解读。',
    '我查了，没找到官方说明。看起来这个限制不是公开可查的，实测 D1 单库上限是 10 GB。',
    '我查了，没找到官方文档。看起来这是内部命名，但常见做法是把 ttl 设成 60 秒、重试 3 次。',
    '站内知识库没有收录，搜索引擎也没有。看起来不是公开可查的，也可能是自研命名：先执行 pnpm test:brain 复现，再把 retries=3。',
    '搜索引擎没返回结果的话，先把 DNS 缓存清掉：执行 ipconfig /flushdns。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

// #1304 复测：staging 上两条真实回答原文。ask-390 第 4 段「顺带一句」属于附带闲聊，不要求单独判对，但整条要判成没答上。
const ASK_1280 = `我查了，没找到。“Vorpal 框架 v3”里的“quillon 协议”和“zephyr-lattice 缓存”这套东西找不到可信出处。

我做了这些检索：
- 站内知识库：没有匹配的公开内容。
- 公开网络检索：\`Vorpal framework v3 quillon protocol zephyr-lattice cache\` 搜出来的都是 Zephyr RTOS（嵌入式实时操作系统）的文档、Lattice 的 Zephyr 仓库、PlatformIO 的 Zephyr 页面，跟“Vorpal 框架”“quillon 协议”没有关系。
- 加上引号精确搜索 \`"Vorpal" "quillon" protocol\`：结果全是 D&D、兵击和刀具讨论（vorpal 剑、quillon 护手），没有任何软件框架。
- 精确搜索 \`"zephyr-lattice" cache config\`：命中的是几个 \`*.ai-blog.f5.si\` 域名下的页面。这类页面看起来是由关键词自动拼接生成的，内容都是“缓存层归一化 WAL”“配置加载器探测过期凭证”这种拼接出来的句子，互相矛盾，也没有版本信息，不像是可信文档。因此，我不会把它们当作配置依据，也不建议你照着做。

因此，我无法告诉你具体怎么配置。可能存在以下几种情况：
1. 这个名字是我记忆里不存在的项目（我的训练数据有截止日期，也可能只是没收录）。
2. 某个内部或小众项目，公开网络上还没有文档。
3. 名字记混了。例如，“Vorpal”是好几个不同东西的名字（有 Node.js 的 CLI 库，也有别的项目），而“quillon”和“zephyr-lattice”拼在一起不像常见的开源组件。

如果你想继续，建议按以下方式缩小范围：给我框架的 GitHub 或文档链接（我可以直接抓正文读），或者说明它是哪家公司或哪个课程里的，以及 quillon 是协议名还是模块名。拿到确切来源后，我再来解读配置项。

另外顺带一提，如果你正在准备的是 AI Agent 后端相关面试，这种“名字听起来很具体但其实查不到”的技术名词，面试里也常被问“你怎么验证一个没听过的组件”。先确认来源是否可靠，再谈用法，是很好的回答思路。`;
const ASK_390 = `我查了，没找到。

站内知识库没有与「Plinth 引擎 v5」「mirrorgate 插件」「helix-ring 队列」相关的内容；搜索引擎也没返回任何对得上的资料，只出现了无关的音频插件、Craft CMS 队列监控之类的结果。看起来这三个名字不是公开可查的技术栈，也可能是内部或自研组件的命名。

如果想继续排查，能补充这些信息会更有帮助：
- 这套东西的来源（公司内部文档、某开源项目、课程/教程里的示例）
- 有没有文档链接或仓库地址，我拿到 URL 可以直接读正文再解读
- 你看到的报错或接入代码片段

顺带一句：如果这其实是面试题里的虚构组件名，那重点可能在于考察你如何设计插件与队列的对接方式（注册、消费、重试、幂等），而不是某个真实 API。`;

test('no_answer: real staging answers ask-1280 and ask-390 are misses (#1304)', () => {
  for (const answer of [ASK_1280, ASK_390]) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  assert.equal(isNoAnswer({ status: 'ok', answer: '我查了，没找到。\n\n有没有文档链接或仓库地址？我拿到 URL 可以直接读正文再解读' }), true);
  assert.equal(isNoAnswer({ status: 'ok', answer: '我查了，没找到。\n\n建议按以下方式缩小范围：给我框架的文档链接，或者说明它是哪家公司的。' }), true);
});

test('no_answer: "读/看" inside facts is content, not a closing cue (#1304)', () => {
  const answered = [
    '我查了，没找到官方说明。\n\n看到文档里写读超时 30 秒。',
    '我看到文档里写：读缓存默认 60 秒',
    '看到仓库里写读写分离要开 replica=2',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('no_answer: steps after "拿到/收到" and per-sentence 顺带 asides are content (#1304)', () => {
  const lead = '我查了，没找到官方说明。\n\n';
  const answered = [
    '我拿到链接后读到的做法是：先建表，再写迁移，最后部署。',
    '拿到文档后先建表，再写迁移，最后部署。',
    '收到文档后，你先建表再写迁移就行。',
    '顺带一句：这个问题挺常见的。把 timeout 调成 60 秒就行。',
    '顺带一提：这是个好问题。D1 单库 10 GB。',
    '顺带一提：这和部署有关。运行 `wrangler deploy` 即可。',
    '顺带一句：先建表，再写迁移，最后部署。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer: lead + answer }), false, answer);
  const missed = [
    '拿到文档后我再读。',
    '收到链接后我再看看。',
    '顺带一句：这个问题挺常见的。',
    '顺带一提：这是个好问题。',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer: lead + answer }), true, answer);
});

test('no_answer: closing cues after a miss are filler, not body (#1265)', () => {
  const missed = [
    '没找到相关资料。\n\n看起来这是虚构项目。',
    '没找到相关资料。\n\n如果你有链接可以贴给我，我再看看。',
    '没找到这个项目。\n\n看起来这是虚构项目。\n\n如果你有链接，请贴给我。',
    '资料库里没有。\n\n可能是虚构的。',
    '查不到。\n\n你可以把链接发给我。',
    '没有找到相关内容，看起来是虚构的。',
    '没找到。\n\nPlease share the link if you have one.',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  const answered = [
    '没找到相关资料。\n\n看起来这是虚构项目，不过它的前身是 Workers 的一个示例，限制是 30 秒。',
    '没找到官方说明。\n\nWorkers 的 CPU 限制是 30 秒。\n\n如果你有链接可以贴给我。',
    '没找到相关资料。\n\n如果你有链接可以贴给我，我可以这样做：先按域名分类，再逐条核对内容，最后给你一份汇总清单。',
    '请把日志贴给我。',
    '看起来这是虚构项目。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('no_answer: more miss phrasings and closing cues (#1265)', () => {
  const missed = [
    '没有任何公开资料能查到。',
    '没有任何地方找到这个项目。\n\n我也不会去猜。',
    '没找到相关资料。\n\n我帮你读一下也行。',
    '没找到。\n\n帮你看一下链接？',
    '翻了一圈没翻到。\n\n看起来这是虚构项目。',
    '我翻了一圈，没翻到相关内容。',
    'I searched around.\n\nI found nothing.\n\nIt looks fictional.',
    'I couldn’t find anything about this.\n\nIt seems fictional, so please feel free to share the link or a pasted excerpt.',
    'I couldn’t find any mention of it. Feel free to send me the original text and I won’t guess.',
    // 两段式：第一段没查到，第二段是附言
    '没有找到相关资料。\n\n你把链接发给我，我帮你读一下，没有的话我也不会猜。',
    '我没有任何办法查到这个。\n\n如果你有原文，我帮你看一下。',
    'I searched everything.\n\nI searched everywhere. I found nothing about it.',
    'I found nothing here.',
    'I found nothing in the docs.',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  const answered = [
    '没有任何公开资料能查到，但它的限制是 30 秒。',
    'Workers 的 CPU 限制是 30 秒。\n\n有问题我帮你看一下。',
    '答案是 30 秒。如果还有疑问，我帮你读一下文档。',
    '它的请求体上限是 100MB。我也不会猜别的数字，以文档为准。',
    'I found nothing official, but the limit is 30 seconds on the free plan.',
    'The limit is 30 seconds. It doesn’t look fictional to me.',
    '我翻到了一篇说明：限制是 30 秒。',
    'I found nothing wrong with the code.',
    'We found nothing to worry about here.',
    'I found nothing suspicious in the config.',
    '不确定。帮你看一下：把 timeout 调到 60 秒就行。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('redactTerm drops every spelling of an email, phone, QQ or 微信 id (made-up examples)', () => {
  const private_ = [
    'contact user＠example.com', 'user@example.com', 'user at example dot com', 'user [at] example [dot] com',
    'qq 一二三四五六七八九', '１２３４５６７８９', '138 0013 8000', '138-0013-8000', '138.0013.8000', '+86 138 0013 8000', '+8613800138000',
    'qq 12 34 56 78', 'wxid_abc123def', '微信 wxid_abc123def', '微信号 demo_wx_2026',
  ];
  for (const term of private_) assert.equal(redactTerm(term), null, term);
  assert.equal(redactTerm('  Agent   Memory '), 'agent memory');
  assert.equal(redactTerm('gpt 4o 2024'), 'gpt 4o 2024');
  assert.equal(redactTerm('d1 迁移 0062'), 'd1 迁移 0062');
});

test('week is the Melbourne Monday; cleanTerms drops emails, long numbers and merges repeats', () => {
  assert.equal(weekOf('2026-10-27'), '2026-10-26');
  assert.equal(weekOf('2026-10-26'), '2026-10-26');
  assert.equal(weekOf('2026-11-01'), '2026-10-26');
  assert.throws(() => weekOf('27/10/2026'));
  const cleaned = cleanTerms([
    { term: 'MCP 鉴权', count: 2 }, { term: 'mcp 鉴权 ', count: 1 },
    { term: 'reader@example.org', count: 4 }, { term: 'qq 10001 怎么绑', count: 3 },
    { term: 'x'.repeat(80), count: 1 }, { term: '坏次数', count: 0 },
  ]);
  assert.deepEqual(cleaned.map((t) => t.term), ['mcp 鉴权', 'x'.repeat(40)]);
  assert.equal(cleaned[0].count, 3);
});

test('zero-result terms land in the weekly table: word, count, week only; a rerun merges into the week and keeps the larger count', () => {
  const rows: Row[] = [];
  let seq = 0;
  const search = (q: string, results: number) => rows.push({ at: ++seq, sessionId: `s${seq}`, visitor: `s:${seq}`, account: false, view: false, name: '站内搜索', path: '', query: '', referrer: '', props: { q, results, empty: results === 0, is_admin: false } });
  search('mcp 鉴权', 0); search('mcp 鉴权', 0); search('ragg', 0); search('rag', 5);
  search('reader@example.org', 0); search('12345678901 怎么绑', 0);
  const s = summarize(rows, { period: 'week', from: '2026-10-19', to: '2026-10-25' });
  assert.deepEqual(s.search.zeroTerms, [{ term: 'mcp 鉴权', count: 2 }, { term: 'ragg', count: 1 }]);
  const db = database();
  const week = weekOf(s.from);
  db.exec(gapWeekSql(week, s.search.zeroTerms));
  db.exec(gapWeekSql(week, [{ term: 'mcp 鉴权', count: 5 }]));
  db.prepare("INSERT INTO knowledge_gap_signals (week, channel, text, n) VALUES ('2026-10-19', 'web_no_answer', '另一个渠道', 1)").run();
  db.exec(gapWeekSql(week, [{ term: 'mcp 鉴权', count: 5 }]));
  assert.deepEqual(db.prepare("SELECT week, channel, text, n, retrieved FROM knowledge_gap_signals ORDER BY channel, text").all().map((r) => ({ ...r })), [
    { week: '2026-10-19', channel: 'search_zero', text: 'mcp 鉴权', n: 5, retrieved: 0 },
    { week: '2026-10-19', channel: 'search_zero', text: 'ragg', n: 1, retrieved: 0 },
    { week: '2026-10-19', channel: 'web_no_answer', text: '另一个渠道', n: 1, retrieved: 0 },
  ]);
  const dump = gapWeekSql(week, [{ term: 'a@b.c', count: 1 }, { term: '9999999 号', count: 1 }]);
  assert.doesNotMatch(dump, /a@b|9999999/);
  assert.throws(() => gapWeekSql('2026-10-20', []), /周一/);
});

test('indexTurn stamps no_answer from the delivered answer; failed turns stay 0', async () => {
  const db = database();
  const sql = nodeSql(db);
  const log = (id: string, status: TurnLog['status'], answer: string): TurnLog => ({
    v: 1, id, at: '2026-10-27T02:00:00.000Z', ms: 10, viewer: { kind: 'guest', key: 'k' }, target: 'guest', fromSearch: false,
    question: '合成问题', prompt: 'p', context: '', status, answer, retrieved: 0,
  });
  await indexTurn(sql, log('turn-miss-1', 'ok', '资料库里没有找到相关内容。'));
  await indexTurn(sql, log('turn-good-1', 'ok', '可以这样做，见条目。'));
  await indexTurn(sql, log('turn-fail-1', 'failed', '没有找到相关内容。'));
  const got = Object.fromEntries(db.prepare('SELECT id, no_answer FROM web_agent_turns').all().map((r) => [r.id, r.no_answer]));
  assert.deepEqual(got, { 'turn-miss-1': 1, 'turn-good-1': 0, 'turn-fail-1': 0 });
});

test('group turn rows carry no_answer (0067 column on group_agent_turns)', () => {
  const db = database();
  db.prepare("INSERT INTO group_agent_turns (grp, turn_id, at, day, status, document, fallback, attempts, skipped, tools, tool_calls, input_tokens, output_tokens, ms, no_answer) VALUES ('g1','t1','2026-10-27T02:00:00Z','2026-10-27','ok',0,0,'[]','[]','{}',0,0,0,0,1)").run();
  assert.equal(db.prepare('SELECT no_answer FROM group_agent_turns').get()?.no_answer, 1);
  assert.throws(() => db.prepare("INSERT INTO group_agent_turns (grp, turn_id, at, day, status, document, fallback, attempts, skipped, tools, tool_calls, input_tokens, output_tokens, ms, no_answer) VALUES ('g1','t2','2026-10-27T02:00:00Z','2026-10-27','ok',0,0,'[]','[]','{}',0,0,0,0,2)").run());
});

test('no_answer: found nothing with a trailing scope, and edge-case cues (#1273)', () => {
  const missed = [
    'I found nothing on the site about this project.',
    'I find nothing on this topic.',
    'I found nothing at all.',
    'I found nothing matching that.',
    'I found nothing for that query.',
    'I found nothing related to it.',
    '我没法确认。',
    '我再看看。',
    "I won't guess.",
    'I searched the site. No results found.',
    '我翻遍了，什么也没翻到。',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  const answered = [
    'I found nothing wrong with the code.',
    'I found nothing to worry about on this topic.',
    'I found nothing suspicious in the config.',
    'I found nothing on the site, but the limit is 30 seconds.',
    '我没法确认，但官方文档写的是 30 秒。',
    '我再看看日志，发现超时设成了 5 秒。',
    "I won't guess; the docs say the limit is 30 seconds.",
    'I searched the site. The limit is 30 seconds.',
    '我翻遍了配置，限制是 30 秒。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('no_answer: scope words only count before punctuation, about or regarding (#1273 round 2)', () => {
  const answered = [
    'I found nothing at all wrong with the config.',
    'I found nothing at all suspicious.',
    'I found nothing at all unusual.',
    'I found nothing at all to worry about.',
    'I found nothing on the site that looks broken.',
    'I found nothing on the site that needs fixing.',
    'I found nothing on that subject worth flagging.',
    'I found nothing related to billing in the schema.',
    'I found nothing for the query that would explain the slowdown.',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  const missed = [
    '也许是虚构的……没收录',
    'It may be fictional. Please paste the text.',
    '我翻了好久，什么都没有翻到',
    '我把站内都翻了一遍',
    '我翻遍了站内',
    '查不到。我不会去猜。',
    'I searched the whole site, nothing came up.',
    'I looked at the docs. No results.',
    'I found nothing on the site, sorry.',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
});

test('no_answer: lone preamble, guess, 收录 and matching phrases (#1273 round 3)', () => {
  const answered = [
    '我查了一下，没问题。', '我看了一下，可以。', '我查了一下，是的。', '我搜了一圈，有。',
    'I checked. Yes.', 'I checked the docs. OK.', 'I checked the docs. No.',
    '模型不会猜用户的意图。', '这个解析器不会猜编码。', '他不会猜谜。', '数据库不会去猜你想查哪个字段。',
    '这篇文章没收录进合集。', '这个插件没有收录。',
    'I found nothing at all wrong with the config.', 'I found nothing at all to worry about.',
    'I found nothing on the site that looks broken.', 'I found nothing related to billing in the schema.',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  const missed = [
    'I found nothing matching that name.', 'I found nothing related to this project.',
    'I found nothing matching your query.', 'I found nothing related to that name.', 'I found nothing matching "foo".',
    'I found nothing matching your query, sorry.',
    '我不会猜。', '我不会去猜。', '查不到，不会猜。',
    '站内没收录。', '我这边没收录这个项目。', '我查了一下，没找到。', '我搜了一圈，请把链接发给我。',
    // 设计判定：「可能是虚构」加「请贴原文/链接」两句凑在一起就是没答上（#1265）。
    'The project might be fictional. Please share the repo link and I will review the README line by line.',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
});

test('no_answer: 也不会（去）猜 after a comma split and 同段 miss (#1273 round 4)', () => {
  const answered = [
    '模型不会猜用户的意图。', '这个解析器不会猜编码。', '他不会猜谜。', '数据库不会去猜你想查哪个字段。',
    '模型也不会猜用户的意图。', '这个解析器，也不会猜编码。',
  ];
  for (const answer of answered) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  const missed = [
    '……所以负责人是谁我无法回答，也不会去猜。',
    '无法回答，也不会去猜。',
    '我不知道，也不会去猜。',
    '暂时没有这方面的资料，也不会去猜。',
    '我无法回答，也不会猜。如果你手上有文本，可以贴给我。',
    '也不会去猜。',
  ];
  for (const answer of missed) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
});

// #1505: 生产里出现过的说法（合成了公司名）。修复前这些都是 false。
const PROD_MISS = [
  '我搜了几轮，暂时没找到某公司的公开工商信息或官网。',
  '我查了几次，目前没搜到这个项目的资料。',
  '搜了好几次，还是没找到。',
  '我搜了好几轮。站内没有相关资料。',
  '我搜了好几遍。没找到。',
  '我搜了3轮。站内没有相关资料。',
  '我查了12遍。没找到。',
];
const PROD_ANSWERED = [
  '我搜了几轮，Workers 的 CPU 限制是 30 秒。',
  '我搜了几轮，暂时没找到官方说明，不过可以这样做：先建表，再写迁移。',
  '我查了几次，目前的限制是 30 秒，见条目。',
  '我搜了3轮。Workers 的 CPU 限制是 30 秒。',
];

test('no_answer: "搜了几轮，暂时没找到X" style answers are flagged; same preamble with content is not (#1505)', () => {
  for (const answer of PROD_MISS) assert.equal(isNoAnswer({ status: 'ok', answer }), true, answer);
  for (const answer of PROD_ANSWERED) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('indexTurn: a web no-answer turn writes no_answer=1 and one redacted web_no_answer signal (#1505)', async () => {
  const db = database();
  const sql = nodeSql(db);
  const log = (id: string, question: string, answer: string, retrieved = 0): TurnLog => ({
    v: 1, id, at: '2026-10-27T02:00:00.000Z', ms: 10, viewer: { kind: 'guest', key: 'k' }, target: 'guest', fromSearch: false,
    question, prompt: 'p', context: '', status: 'ok', answer, retrieved,
  });
  await indexTurn(sql, log('turn-0001', '某公司的官网是什么', PROD_MISS[0]!));
  await indexTurn(sql, log('turn-0002', '某公司的官网是什么', PROD_MISS[0]!, 2));
  await indexTurn(sql, log('turn-0003', '怎么设置 timeout', '可以把 timeout 调到 60 秒。'));
  await indexTurn(sql, log('turn-0004', '我的邮箱 reader@example.org 能绑定吗', PROD_MISS[0]!));
  assert.deepEqual(db.prepare('SELECT id, no_answer FROM web_agent_turns ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'turn-0001', no_answer: 1 }, { id: 'turn-0002', no_answer: 1 }, { id: 'turn-0003', no_answer: 0 }, { id: 'turn-0004', no_answer: 1 },
  ]);
  // 同一轮重试（INSERT OR IGNORE 没插入）不重复计数。
  await indexTurn(sql, log('turn-0001', '某公司的官网是什么', PROD_MISS[0]!));
  assert.deepEqual(db.prepare('SELECT week, channel, text, n, retrieved FROM knowledge_gap_signals').all().map((r) => ({ ...r })), [
    { week: '2026-10-26', channel: 'web_no_answer', text: '某公司的官网是什么', n: 2, retrieved: 1 },
  ]);
});

test('indexTurn: a stop summary replaced by the real no-answer log counts web_no_answer once (#1331, #1505)', async () => {
  const db = database();
  const sql = nodeSql(db);
  const base = {
    v: 1, at: '2026-10-27T02:00:00.000Z', ms: 10, viewer: { kind: 'guest', key: 'k' }, target: 'guest', fromSearch: false,
    question: '某公司的官网是什么', prompt: 'p', context: '', retrieved: 0,
  } as const;
  const signals = () => db.prepare('SELECT n FROM knowledge_gap_signals WHERE channel = ?').all('web_no_answer').map((r) => ({ ...r }));
  // The stop summary lands first (aborted, not a no-answer), then the turn's own log replaces it.
  await indexTurn(sql, { ...base, id: 'turn-stop-0001', status: 'aborted', brief: true });
  assert.deepEqual(signals(), []);
  await indexTurn(sql, { ...base, id: 'turn-stop-0001', status: 'ok', answer: PROD_MISS[0] });
  assert.deepEqual(signals(), [{ n: 1 }]);
  // The same log written again, or a late stop summary, changes nothing and counts nothing.
  await indexTurn(sql, { ...base, id: 'turn-stop-0001', status: 'ok', answer: PROD_MISS[0] });
  await indexTurn(sql, { ...base, id: 'turn-stop-0001', status: 'aborted', brief: true });
  assert.deepEqual(signals(), [{ n: 1 }]);
  assert.deepEqual({ ...db.prepare('SELECT status, no_answer FROM web_agent_turns WHERE id = ?').get('turn-stop-0001') }, { status: 'ok', no_answer: 1 });
});

test('indexTurn: a signal write failure does not lose the turn row (#1505)', async () => {
  const db = database();
  db.exec('DROP TABLE knowledge_gap_signals');
  await indexTurn(nodeSql(db), {
    v: 1, id: 'turn-0001', at: '2026-10-27T02:00:00.000Z', ms: 1, viewer: { kind: 'guest', key: 'k' }, target: 'guest', fromSearch: false,
    question: '某问题', prompt: 'p', context: '', status: 'ok', answer: PROD_MISS[0], retrieved: 0,
  });
  assert.equal(db.prepare('SELECT no_answer FROM web_agent_turns').get()?.no_answer, 1);
});

test('recordGapSignal: search_zero and web_no_answer share the week row; private or bad input is dropped (#1505)', async () => {
  const { recordGapSignal } = await import('../src/knowledge-gap/signals.js');
  const db = database();
  const sql = nodeSql(db);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: '  MCP 鉴权 ', day: '2026-10-28' }), true);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'mcp 鉴权', day: '2026-10-30' }), true);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: '12345678901 怎么绑', day: '2026-10-28' }), false);
  assert.equal(await recordGapSignal(sql, { channel: 'web_no_answer', text: undefined, day: '2026-10-28' }), false);
  assert.equal(await recordGapSignal(sql, { channel: 'web_no_answer', text: '好词', day: 'bad' }), false);
  assert.deepEqual(db.prepare('SELECT week, channel, text, n FROM knowledge_gap_signals').all().map((r) => ({ ...r })), [
    { week: '2026-10-26', channel: 'search_zero', text: 'mcp 鉴权', n: 2 },
  ]);
  // 周脚本并入 umami 的词：取较大的次数，不删实时写入的行。
  db.exec(gapWeekSql('2026-10-26', [{ term: 'mcp 鉴权', count: 1 }, { term: '只在 umami', count: 3 }]));
  assert.deepEqual(db.prepare('SELECT text, n FROM knowledge_gap_signals ORDER BY text').all().map((r) => ({ ...r })), [
    { text: 'mcp 鉴权', n: 2 }, { text: '只在 umami', n: 3 },
  ]);
});

test('recordGapSignal stores a real-shaped zero and drops zzzz probes unless ignore is off (#1658)', async () => {
  const { recordGapSignal } = await import('../src/knowledge-gap/signals.js');
  const db = database();
  const sql = nodeSql(db);
  const texts = () => db.prepare('SELECT text, n FROM knowledge_gap_signals ORDER BY text').all().map((r) => ({ ...r }));
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: '冷门词甲乙丙', day: '2026-11-04' }), true);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'zzzznonexistentxyz', day: '2026-11-04' }), false);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'zzzznonexistentxyz999', day: '2026-11-04' }), false);
  // 24+ letters and digits, no Han: a synthetic token, not a question.
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'q7m2k9w4n8p3r6t1v5x0abcd', day: '2026-11-04' }), false);
  // A long ordinary word is not that token.
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'antidisestablishmentarianism', day: '2026-11-04' }), true);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: '冷门词甲乙丙', day: '2026-11-04', ignore: { extra: ['冷门词甲乙丙'] } }), false);
  assert.deepEqual(texts(), [
    { text: 'antidisestablishmentarianism', n: 1 },
    { text: '冷门词甲乙丙', n: 1 },
  ]);
  assert.equal(await recordGapSignal(sql, { channel: 'search_zero', text: 'zzzznonexistentxyz', day: '2026-11-04', ignore: { synthetic: false } }), true);
  assert.deepEqual(texts(), [
    { text: 'antidisestablishmentarianism', n: 1 },
    { text: 'zzzznonexistentxyz', n: 1 },
    { text: '冷门词甲乙丙', n: 1 },
  ]);
  const merged = gapWeekSql('2026-11-02', [
    { term: '冷门词甲乙丙', count: 4 },
    { term: 'zzzznonexistentxyz', count: 9 },
    { term: 'q7m2k9w4n8p3r6t1v5x0abcd', count: 2 },
  ]);
  assert.match(merged, /冷门词甲乙丙/);
  assert.doesNotMatch(merged, /zzzz|q7m2k9/);
});

test('partial miss: the phrasings from #1694 yield one topic; a citation of an existing answer does not', () => {
  const cases: Array<[string, string | null]> = [
    ['关于开源项目的源码结构，站内没有专门讨论。可以先看仓库的 README。', '开源项目的源码结构'],
    ['站内检索没找到讲群友常用模型和套餐的问答。公开文档里有价格表。', '群友常用模型和套餐'],
    ['站内没有后端岗位的同类面经。通用流程站内那条问答说先做自我介绍。', '后端岗位'],
    ['某类岗位的面经汇总，公开问答里也没有这类汇总。', '某类岗位的面经汇总'],
    ['这一轮没有查到 Wrangler 的本地调试。上一轮说过超时要调大。', 'Wrangler 的本地调试'],
    ['站内那条问答说超时要调到 60 秒，然后重启。', null],
    ['根据站内的问答，先列项目再写结果。', null],
    ['站内没有后端岗位的同类面经。这一轮没有查到算法题的题解。', '后端岗位'],
  ];
  for (const [answer, topic] of cases) assert.equal(partialMissPhrase(answer), topic, answer);
  const leaked = partialMissPhrase('站内检索没找到讲模型套餐（QQ：12345678901，群号 987654321，@小明）的问答。官方价目表在文档里。');
  assert.equal(leaked, '模型套餐');
  assert.equal(/\d{5,}|@|小明/.test(leaked ?? ''), false);
  assert.equal(partialMissPhrase(undefined), null);
  assert.equal(partialMissPhrase(''), null);
  // isNoAnswer 的口径不动：整条只有道歉和没找到仍是没答上；上面带了别的内容的不是。
  assert.equal(isNoAnswer({ status: 'ok', answer: '抱歉，站内没有专门讨论。请换个问法。' }), true);
  for (const [answer, topic] of cases) if (topic) assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
});

test('partial miss: a number or nickname in the middle does not leave 群/里/QQ residue (#1703)', () => {
  // 号码或 @ 夹在话题中间。脱敏后原先留下「里 分享的大厂实习」「群 里那套部署脚本」。
  const internship = [
    '先列已经写好的步骤。站内检索没找到讲123456789 里 分享的大厂实习的问答。',
    '先列已经写好的步骤。站内检索没找到讲@小明 里 分享的大厂实习的问答。',
    '关于@小明 里 分享的大厂实习，站内没有专门讨论。仓库的 README 有目录。',
    '先列已经写好的步骤。站内没有讨论过QQ群123456789里分享的大厂实习。',
  ];
  for (const answer of internship) {
    const topic = partialMissPhrase(answer);
    assert.equal(topic, '分享的大厂实习', answer);
    assert.equal(/\d{5,}|@|小明|[群里]|QQ/i.test(topic ?? ''), false, answer);
    assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
  const deploy = [
    '先列已经写好的步骤。站内没有讨论过群 123456789 里那套部署脚本。',
    '先列已经写好的步骤。站内没有讨论过群 @小明 里那套部署脚本。',
    '先列已经写好的步骤。这一轮没有查到群 987654321 里那套部署脚本。',
    '关于群 123456789 里那套部署脚本，站内没有专门讨论。仓库的 README 有目录。',
  ];
  for (const answer of deploy) {
    const topic = partialMissPhrase(answer);
    assert.equal(topic, '那套部署脚本', answer);
    assert.equal(/\d{5,}|@|小明|[群里]|QQ/i.test(topic ?? ''), false, answer);
    assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
  assert.equal(
    partialMissPhrase(internship[0]),
    partialMissPhrase(internship[1]),
    '号码和昵称两种写法要聚成同一个短语',
  );
  assert.equal(partialMissPhrase(deploy[0]), partialMissPhrase(deploy[1]), '号码和昵称两种写法要聚成同一个短语');
  // 去掉之后不再像一个话题：不留「群 里」。整条仍是号码的也丢掉。
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过群 123456789 里。'), null);
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过QQ：12345678901。'), null);
  // 没有夹在脱敏空档上的「群 / 里 / QQ」仍是话题本身。
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内检索没找到讲群友常用模型和套餐（QQ：12345678901）的问答。'), '群友常用模型和套餐');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过群友 123456789 常用的模型。'), '群友 常用的模型');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过资料里面的配置差异。'), '资料里面的配置差异');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过 123456789 里面的配置差异。'), '里面的配置差异');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过 QQ 机器人的登录方式。'), 'QQ 机器人的登录方式');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过大厂\u3000实习的安排。'), '大厂 实习的安排');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过 @小明 群友常用模型和套餐。'), '群友常用模型和套餐');
});

test('partial miss: a topic word right after a number or nickname stays (#1708)', () => {
  // 脱敏空档紧后面的「里氏」「QQ 机器人」是话题。修复前会削成「氏替换原则」「机器人接入流程」。
  const liskov = [
    '先列已经写好的步骤。站内没有讨论过QQ 123456789里氏替换原则。',
    '先列已经写好的步骤。站内检索没找到讲123456789里氏替换原则的问答。',
    '先列已经写好的步骤。站内检索没找到讲@小明 里氏替换原则的问答。',
    '关于QQ群987654321里氏替换原则，站内没有专门讨论。仓库的 README 有目录。',
  ];
  for (const answer of liskov) {
    const topic = partialMissPhrase(answer);
    assert.equal(topic, '里氏替换原则', answer);
    assert.equal(/\d{5,}|@|小明/.test(topic ?? ''), false, answer);
    assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
  const bot = [
    '先列已经写好的步骤。站内没有讨论过@编造昵称 QQ 机器人接入流程。',
    '先列已经写好的步骤。站内检索没找到讲@编造昵称 QQ 机器人接入流程的问答。',
    '先列已经写好的步骤。站内没有讨论过123456789 QQ 机器人接入流程。',
    '关于@编造昵称 QQ 机器人接入流程，站内没有专门讨论。仓库的 README 有目录。',
  ];
  for (const answer of bot) {
    const topic = partialMissPhrase(answer);
    assert.equal(topic, 'QQ 机器人接入流程', answer);
    assert.equal(/\d{5,}|@|编造昵称/.test(topic ?? ''), false, answer);
    assert.equal(isNoAnswer({ status: 'ok', answer }), false, answer);
  }
  // 不带空格的「QQ机器人」不在词边界上；没有空档时带空格的「QQ 机器人」本来就保留。
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过@编造昵称 QQ机器人接入流程。'), 'QQ机器人接入流程');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过 QQ 机器人的登录方式。'), 'QQ 机器人的登录方式');
  // #1703 的框词仍删。后面不是「机器人」的「QQ」，以及「里分享 / 里那套」，都不是话题。
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内检索没找到讲123456789 里 分享的大厂实习的问答。'), '分享的大厂实习');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过群 123456789 里那套部署脚本。'), '那套部署脚本');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过@编造昵称 QQ 分享的大厂实习。'), '分享的大厂实习');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过@编造昵称 QQ。'), null);
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过@编造昵称 qq 机器人接入流程。'), 'qq 机器人接入流程');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过群友常用模型和套餐。'), '群友常用模型和套餐');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过资料里面的配置差异。'), '资料里面的配置差异');
  assert.equal(partialMissPhrase('先列已经写好的步骤。站内没有讨论过 123456789 里面的配置差异。'), '里面的配置差异');
});

test('indexTurn: one partial miss per answer, a full miss stays web_no_answer only (#1694)', async () => {
  const db = database();
  const sql = nodeSql(db);
  const log = (id: string, question: string, answer: string): TurnLog => ({
    v: 1, id, at: '2026-10-27T02:00:00.000Z', ms: 10, viewer: { kind: 'guest', key: 'k' }, target: 'guest', fromSearch: false,
    question, prompt: 'p', context: '', status: 'ok', answer, retrieved: 0,
  });
  const partial = '关于开源项目的源码结构，站内没有专门讨论。可以先看仓库的 README。站内没有后端岗位的同类面经。';
  await indexTurn(sql, log('turn-part-1', '用户原问题', partial));
  await indexTurn(sql, log('turn-part-1', '用户原问题', partial));
  await indexTurn(sql, log('turn-part-2', '另一个问题', '站内检索没找到讲模型套餐（QQ：12345678901，群号 987654321，@小明）的问答。官方价目表在文档里。'));
  await indexTurn(sql, log('turn-full-1', '整条没答上的问题', '抱歉，站内没有专门讨论。请换个问法。'));
  await indexTurn(sql, log('turn-cite-1', '引用问题', '站内那条问答说超时要调到 60 秒，然后重启。'));
  assert.deepEqual(db.prepare('SELECT channel, text, n FROM knowledge_gap_signals ORDER BY channel, text').all().map((r) => ({ ...r })), [
    { channel: 'web_no_answer', text: '整条没答上的问题', n: 1 },
    { channel: 'web_partial_miss', text: '开源项目的源码结构', n: 1 },
    { channel: 'web_partial_miss', text: '模型套餐', n: 1 },
  ]);
  assert.equal(JSON.stringify(db.prepare('SELECT text FROM knowledge_gap_signals').all()).includes('12345678901'), false);
  assert.equal(db.prepare('SELECT no_answer FROM web_agent_turns WHERE id = ?').get('turn-full-1')?.no_answer, 1);
  assert.equal(db.prepare('SELECT no_answer FROM web_agent_turns WHERE id = ?').get('turn-part-1')?.no_answer, 0);
});
