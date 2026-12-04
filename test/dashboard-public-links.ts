import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanPublicUrl, replacePublicLinks } from '../src/dashboard/public-links.js';
import { cleanPublicText } from '../src/dashboard/public-sanitizer.js';

test('ordinary article/docs links no longer require a host allowlist', () => {
  for (const url of [
    'https://docs.vllm.ai/en/latest/design/v1/prefix_caching.html#design',
    'https://docs.sglang.ai/advanced_features/radix_attention.html',
    'https://www.dbreunig.com/2025/06/22/how-contexts-fail.html',
    'https://blog.cloudflare.com/code-review/',
    'https://simonwillison.net/2026/Sep/8/context-engineering/',
    'https://www.anthropic.com/engineering/token-efficient-tools',
    'http://www.paulgraham.com/articles.html',
    'https://en.wikipedia.org/wiki/Cache_(computing)',
    'https://medium.com/@peakji/context-engineering-for-ai-agents-lessons-from-building-manus-71883f0a67f2',
    'https://aws.amazon.com/cn/blogs/china/agentic-ai-infrastructure-practice-series-nine-context-engineering/',
    'https://www.spheron.network/blog/context-engineering-production-ai-agents-kv-cache-long-context/',
  ]) assert.equal(cleanPublicUrl(url), url);
});
test('preserves content query selectors, video IDs, article IDs and anchors', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=abc123&t=42#chapter',
    'https://news.ycombinator.com/item?id=12345678',
    'https://wordpress.com/?p=12345',
    'https://mp.weixin.qq.com/s?__biz=MzABC&mid=2247481234&idx=1&sn=0123456789abcdef0123456789abcdef',
    'https://developer.mozilla.org/en-US/docs/Web/API#interfaces',
  ]) assert.equal(cleanPublicUrl(url), url);
  assert.equal(cleanPublicUrl('https://example.com/article?page=2&utm_source=qq&userId=123&redirect=https://elsewhere.com'), 'https://example.com/article?page=2');
});
test('local hosts, IP encodings, credentials, signed and capability URLs remain hidden', () => {
  for (const url of [
    'http://localhost/a', 'https://foo.local/a', 'https://foo.internal/a', 'http://intranet/a',
    'http://127.0.0.1/a', 'http://2130706433/a', 'http://0x7f000001/a', 'http://0177.0.0.1/a',
    'http://[::1]/a', 'http://[::ffff:127.0.0.1]/a', 'https://10.0.0.1/a', 'https://192.168.0.1/a',
    'https://example.com:8443/a', 'https://user:pass@example.com/article',
    'https://example.com/private/doc', 'https://example.com/%70rivate/doc',
    'https://example.com/invite/abcdef', 'https://example.com/password-reset/test-only', 'https://internal.example.com/docs', 'https://example.com/sk-testonly123456789', 'https://github.com/settings/tokens',
    'https://example.com/article?token=canary', 'https://example.com/article?%74oken=canary',
    'https://example.com/article?%2574oken=canary', 'https://example.com/article?X-Amz-Signature=canary',
    'https://example.com/article?code=canary', 'https://example.com/article?session_id=canary',
    'https://example.com/article#access_token=canary', 'https://example.com/article#auth/canary',
    'https://docs.google.com/document/d/example/edit', 'https://drive.google.com/file/d/example/view',
    'https://tenant.feishu.cn/docx/example', 'https://my.notion.site/example',
    `https://example.com/${'a'.repeat(50)}`, 'https://example.com/%00test',
    'https://example.com/?q=test-only%40example.net',
    'https://example.com/user/test-only@example.net',
    'https://example.com/#test-only%40example.net',
    'file:///Users/test/doc', 'javascript:alert(1)',
  ]) assert.equal(cleanPublicUrl(url), '[链接已隐藏]', url);
});
test('markdown, punctuation, parentheses and nickname replacement keep URLs intact', () => {
  const url = 'https://en.wikipedia.org/wiki/Cache_(computing)';
  assert.equal(replacePublicLinks(`[缓存](${url})。`), `[缓存](${url})。`);
  assert.equal(replacePublicLinks('参考 https://blog.cloudflare.com/article/，以及 https://example.com/doc.'), '参考 https://blog.cloudflare.com/article/，以及 https://example.com/doc.');
  assert.equal(cleanPublicText('engine http://example.com/engine?q=engine#engine', ['engine']), 'engine http://example.com/engine?q=engine#engine');
});

test('article mapping uses the same Markdown punctuation and privacy rules as text cleaning', async () => {
  const { extractPublicUrls } = await import('../src/dashboard/public-links.js');
  assert.deepEqual(extractPublicUrls('[文档](https://react.dev/reference/react/useMemo?utm_source=chat)，以及 https://en.wikipedia.org/wiki/Function_(mathematics).'), ['https://react.dev/reference/react/useMemo', 'https://en.wikipedia.org/wiki/Function_(mathematics)']);
  assert.deepEqual(extractPublicUrls('https://docs.google.com/document/d/private-share-id https://example.com/reset?token=secret'), []);
});
