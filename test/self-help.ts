import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tokenize } from '../src/corpus-tokens.js';
import { CORPUS_SEARCH_DESCRIPTION } from '../src/group-agent/corpus-core.js';
import { loadCorpus, searchCorpus, isUsageHelpQuery } from './helpers/corpus-local.js';
import { PERSONA } from '../src/persona.js';
import { buildChatPersona, withWebAskIdentity, ADMIN_CHAT_POLICY, GROUP_ENTERTAINMENT_ALLOWED, GROUP_ENTERTAINMENT_RESTRICTED } from '../src/chat-persona.js';
import { fileURLToPath } from 'node:url';

const help = ['你怎么用', '你能做什么', '机器人有哪些功能', '群友怎么用', '群管有什么权限', '管理员怎么操作', '群管能做什么', 'about-usage 使用说明 本群管理员', '你有没有读md和pdf的能力', '你能读pdf附件吗', '群里支持上传哪些文件', '能读文件吗'];
for (const query of help) test(`help retrieval: ${query}`, () => {
  assert(isUsageHelpQuery(query));
  assert(searchCorpus(query, 3)[0]?.source.startsWith('about-usage'));
});
for (const query of ['React 缓存怎么用', 'Transformer 注意力机制', '数据库管理员怎么配置权限', 'Linux 用户权限', '你是怎么做的', 'bot 开发 SDK 怎么用', 'React 支持 md 渲染吗', 'pdf 解析怎么实现', 'Python 读取 pdf 文件']) {
  test(`technical retrieval unchanged: ${query}`, () => {
    assert(!isUsageHelpQuery(query));
    const actual = searchCorpus(query, 10);
    assert(actual.every(hit => !hit.source.startsWith('about-usage')));
    // Reconstruct the pre-change scorer on the corpus without the new document.
    const expected = loadCorpus(fileURLToPath(new URL('../corpus/', import.meta.url)))
      .filter(chunk => !chunk.source.startsWith('about-usage') && !chunk.source.startsWith('about-site') && chunk.sourceScope !== 'legacy')
      .map(chunk => ({ source: chunk.source, text: chunk.text, sourceScope: chunk.sourceScope,
        score: tokenize(query).reduce((sum, token) => sum + (chunk.tokens.get(token) ?? 0), 0)
          + (chunk.source.startsWith('about-') ? 4 : 0) }))
      .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 10);
    assert.deepEqual(actual, expected);
  });
}
test('OSS corpus keeps system help docs and removes private personal files', () => {
  for (const removed of ['about-joye-stack.md', 'about-joye-takes.md', 'about-group-glossary.md', 'soa-competition.md', 'soon.md']) {
    assert.equal(existsSync(new URL(`../corpus/${removed}`, import.meta.url)), false, `${removed} must be removed`);
  }
  const userNotes = readdirSync(new URL('../corpus/user-notes/', import.meta.url)).filter(name => name.endsWith('.md'));
  assert.deepEqual(userNotes, [], 'corpus/user-notes must contain no personal .md files');
  const off = searchCorpus('夹夹的安全和权限', 10, { publicEnabled: false });
  assert(off.some(hit => hit.source === 'about-bot · 安全和权限怎么做的'));
  const chunks = loadCorpus(fileURLToPath(new URL('../corpus/', import.meta.url)));
  assert(chunks.some(c => c.source.startsWith('about-bot')));
  assert(chunks.some(c => c.source.startsWith('about-usage')));
  assert(chunks.some(c => c.source.startsWith('about-site')));
});
test('help prompt explains without granting permissions or asking for identity proof', () => {
  for (const phrase of ['about-usage 使用说明', '2～3 个可复制例子', '不要只丢手册链接', '说明权限不等于授予权限', '不要要求用户重新提供群号证明身份', '仅在确有机器人帮助意图', '固定规则不得阻止已核验本群管理员合法调用']) assert(PERSONA.includes(phrase), phrase);
  // The bot must not deny a shipped capability when asked directly.
  assert.match(PERSONA, /文件读取能力（照实说，不要说没有）/);
  assert(!PERSONA.includes('只有消息标头确认为 Joye'));
  assert.match(PERSONA, /9\. 当全局管理员（owner）或本群管理员直接说/);
  assert.match(PERSONA, /save_to_corpus：owner 或当前授权群管/);
  for (const name of ['save_correction', 'token_stats', 'forward_to_agent']) assert.match(PERSONA, new RegExp(`- ${name}：仅全局管理员（owner）`));
});
test('handwritten usage distinguishes all roles and current limitations', () => {
  const usage = readFileSync(new URL('../corpus/about-usage.md', import.meta.url), 'utf8');
  for (const phrase of ['owner', 'group-manager', 'member', '不是全局管理员', '不继承群管权限', '截图', 'QQ 平台角色', '默认不开定时小报', '不公开聊天到网页', '十分钟', '保留历史归档', '当前不支持群管持久纠错']) assert(usage.includes(phrase), phrase);
  assert(!/https?:|\/Users\/|\b\d{5,}\b|\/help/.test(usage.replace(/\d{5,} 字/g, '若干字')));
});

const OLD_SELF_INTRO = /面试手记\s*bot/;
const PRODUCT_PROMO = /面试手记|预约阶段|上线后邮件通知|「面试手记」产品介绍/;

test('runtime prompt text and usage guide name the bot 夹夹 and omit legacy 面试手记 copy', () => {
  const member = buildChatPersona(PERSONA, '', { senderId: 7 }, []);
  const web = withWebAskIdentity(member);
  const help = readFileSync(new URL('../corpus/about-usage.md', import.meta.url), 'utf8');
  for (const prompt of [member, web]) {
    assert.match(prompt, /夹夹/);
    assert.doesNotMatch(prompt, PRODUCT_PROMO);
  }
  assert.doesNotMatch(CORPUS_SEARCH_DESCRIPTION, PRODUCT_PROMO);
  for (const text of [PERSONA, member, web, CORPUS_SEARCH_DESCRIPTION, ADMIN_CHAT_POLICY, GROUP_ENTERTAINMENT_ALLOWED, GROUP_ENTERTAINMENT_RESTRICTED, help]) {
    assert.doesNotMatch(text, OLD_SELF_INTRO);
  }
  assert.doesNotMatch(help, /面试手记/);
});
