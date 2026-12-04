/** #1023: bare autolinks must not swallow fullwidth punctuation or Chinese brackets. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { isAutolinkTailChar, trimAutolinkUrl } from '../src/public/linkify.ts'

const punct = ['，', '。', '！', '？', '、', '；', '：', '\u201c', '\u201d', '\u2018', '\u2019', '（', '）', '【', '】', '《', '》', '「', '」', '『', '』', '…', '—']

test('isAutolinkTailChar: fullwidth punctuation and Han characters', () => {
  for (const ch of punct) assert.equal(isAutolinkTailChar(ch), true, ch)
  assert.equal(isAutolinkTailChar('简'), true)
  assert.equal(isAutolinkTailChar('a'), false)
  assert.equal(isAutolinkTailChar('/'), false)
  assert.equal(isAutolinkTailChar('-'), false)
})

test('trimAutolinkUrl: strips trailing fullwidth punctuation after path', () => {
  const base = 'https://site.example/qa/9faa8d49'
  for (const ch of punct) {
    assert.equal(trimAutolinkUrl(`${base}${ch}`), base, ch)
    assert.equal(trimAutolinkUrl(`${base}${ch}继续`), base, `${ch} + Han`)
  }
})

test('trimAutolinkUrl: issue #1023 example', () => {
  const url = 'https://site.example/qa/9faa8d49'
  assert.equal(trimAutolinkUrl(`${url}）。简单说几句：`), url)
})

test('trimAutolinkUrl: keeps balanced parentheses inside URL', () => {
  assert.equal(trimAutolinkUrl('https://en.wikipedia.org/wiki/Foo_(bar)'), 'https://en.wikipedia.org/wiki/Foo_(bar)')
})

test('trimAutolinkUrl: drops unpaired closing paren at end', () => {
  assert.equal(trimAutolinkUrl('https://example.com/path)'), 'https://example.com/path')
  assert.equal(trimAutolinkUrl('https://example.com/path）'), 'https://example.com/path')
})

test('trimAutolinkUrl: fullwidth punctuation then ASCII stays outside the link (#1075)', () => {
  const updates = 'https://site.example/updates'
  assert.equal(trimAutolinkUrl(`${updates}），LangMem`), updates, '）， + English')
  assert.equal(trimAutolinkUrl(`${updates}）。LangMem`), updates, '）。 + English')
  assert.equal(trimAutolinkUrl('https://github.com/letta-ai/letta），LangMem'), 'https://github.com/letta-ai/letta')
  assert.equal(trimAutolinkUrl(`${updates}），。LangMem`), updates, 'consecutive fullwidth punctuation')
  assert.equal(trimAutolinkUrl(`${updates}」，next`), updates)
  assert.equal(trimAutolinkUrl(`${updates}】、next`), updates)
  assert.equal(trimAutolinkUrl('https://example.com/a），、English'), 'https://example.com/a')
  assert.equal(trimAutolinkUrl('https://example.com/updates（note，English'), 'https://example.com/updates')
})

test('trimAutolinkUrl: paired fullwidth parentheses at the end stay in the link (#1075)', () => {
  const paired = 'https://example.com/wiki/Foo（bar）'
  assert.equal(trimAutolinkUrl(paired), paired)
  assert.equal(trimAutolinkUrl(`${paired}，English`), paired)
  assert.equal(trimAutolinkUrl('https://example.com/Foo_(bar）'), 'https://example.com/Foo_(bar）')
  assert.equal(trimAutolinkUrl('https://example.com/Foo_(bar)）'), 'https://example.com/Foo_(bar)')
})

test('trimAutolinkUrl: halfwidth URL characters stay (#1075)', () => {
  for (const url of [
    'https://en.wikipedia.org/wiki/Foo_(bar)',
    'https://example.com/path?q=a&b=c#frag',
    'https://example.com/a-b_c~d',
    'https://news.ycombinator.com/item?id=41234567',
    'https://example.com/foo)bar',
  ]) assert.equal(trimAutolinkUrl(url), url, url)
})

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
after(async () => { await vite.close() })

test('SafeText: autolink href stops before fullwidth punctuation (#1023)', async () => {
  globalThis.location = new URL('https://site.example/') as unknown as Location
  const { default: SafeText } = await vite.ssrLoadModule('/src/components/site/SafeMarkdown.tsx') as typeof import('../src/components/site/SafeMarkdown.tsx')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const text = '（https://site.example/qa/9faa8d49）。简单说几句：'
  const html = renderToStaticMarkup(createElement(SafeText, { text }))
  assert.match(html, /href="\/qa\/9faa8d49"/)
  assert.doesNotMatch(html, /9faa8d49%/)
  assert.match(html, /。简单说几句：/)
})

test('SafeText: fullwidth punctuation then English stays outside the href (#1075)', async () => {
  globalThis.location = new URL('https://site.example/') as unknown as Location
  const { default: SafeText } = await vite.ssrLoadModule('/src/components/site/SafeMarkdown.tsx') as typeof import('../src/components/site/SafeMarkdown.tsx')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const text = '参考（https://site.example/updates），LangMem 文档也可以看。讨论帖 https://news.ycombinator.com/item?id=41234567 里有人提过。说明 https://example.com/wiki/Foo（bar）。'
  const html = renderToStaticMarkup(createElement(SafeText, { text }))
  assert.match(html, /<a href="\/updates">https:\/\/site\.example\/updates<\/a>），LangMem/)
  assert.doesNotMatch(html, /href="[^"]*LangMem/)
  assert.match(html, /href="https:\/\/news\.ycombinator\.com\/item\?id=41234567"/)
  assert.match(html, /href="https:\/\/example\.com\/wiki\/Foo%EF%BC%88bar%EF%BC%89"/)
  assert.match(html, /Foo（bar）<svg/)
  const wrapped = renderToStaticMarkup(createElement(SafeText, { text: '参考（https://site.example/updates）' }))
  assert.match(wrapped, /参考（<a href="\/updates">https:\/\/site\.example\/updates<\/a>）/)
  const chained = '来源：（https://site.example/qa/9faa8d49）。参考（https://site.example/updates），LangMem'
  const chainedHtml = renderToStaticMarkup(createElement(SafeText, { text: chained }))
  assert.match(chainedHtml, /href="\/qa\/9faa8d49"/)
  assert.match(chainedHtml, /<a href="\/updates">https:\/\/site\.example\/updates<\/a>），LangMem/)
})

// #1307
const ENC = '/qa/0714a575-%E6%A0%A1%E5%87%86%E8%AF%84%E6%B5%8B'
const DEC = '/qa/0714a575-校准评测'
async function renderSafe(text: string) {
  globalThis.location = new URL('https://site.example/') as unknown as Location
  const { default: SafeText } = await vite.ssrLoadModule('/src/components/site/SafeMarkdown.tsx') as typeof import('../src/components/site/SafeMarkdown.tsx')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  return renderToStaticMarkup(createElement(SafeText, { text }))
}

test('SafeText: a bare encoded 出处 path is a link with a decoded label (#1307)', async () => {
  const html = await renderSafe(`结论一。出处：${ENC}\n\n结论二。出处：${ENC}。后续`)
  assert.equal(html.match(new RegExp(`<a href="${ENC}">${DEC}</a>`, 'g'))?.length, 2, html)
  assert.match(html, /<\/a>。后续/)
  assert.doesNotMatch(html, />[^<]*%E6/)
})

test('SafeText: an encoded path as its own link text is shown decoded (#1307)', async () => {
  const html = await renderSafe(`出处：[${ENC}](${ENC})`)
  assert.match(html, new RegExp(`<a href="${ENC}">${DEC}</a>`))
})

test('SafeText: code, external URLs and written links are not re-linked (#1307)', async () => {
  const html = await renderSafe(`出处：\`${ENC}\`。\n\n出处：https://example.com/a/%E6 \n\n出处：[标题](/qa/0714a575-%E6)`)
  assert.equal(html.match(/<a /g)?.length, 2, html) // the external URL and the written link; the code span adds none
  assert.match(html, /<a href="https:\/\/example\.com\/a\/%E6" target="_blank"/)
  assert.match(html, /<code>\/qa\/0714a575-%E6%A0/)
  assert.match(html, /<a href="\/qa\/0714a575-%E6">标题<\/a>/)
})

// #1316
test('SafeText: a markdown link to an unencoded CJK /qa/ path is linked whole', async () => {
  const p = '/qa/079216e5-orca是啥产品来着'
  const html = await renderSafe(`出处：[${p}](${p})，后续`)
  assert.equal(html.match(/<a /g)?.length, 1, html)
  assert.match(html, new RegExp(`<a href="/qa/079216e5-orca%E6%98%AF[^"]*">${p}</a>，后续`))
  assert.doesNotMatch(html, /<\/a>是啥/)
})

test('SafeText: an inline /entries?id= path is a link, in code and inside links it is not (#1316)', async () => {
  const id = 'e5900446-f7f7-42e8-bd7e-c92b33eee3fb'
  const html = await renderSafe(`长期记忆见（/entries?id=${id}）。另见 /entries?id=${id}，结束`)
  assert.equal(html.match(new RegExp(`<a href="/entries\\?id=${id}">/entries\\?id=${id}</a>`, 'g'))?.length, 2, html)
  assert.match(html, /<\/a>）。/)
  const code = await renderSafe(`\`/entries?id=${id}\` 与 [x](/entries?id=${id}) 与 https://example.com/entries?id=${id}`)
  assert.equal(code.match(/<a /g)?.length, 2, code) // the written link and the external URL
  assert.match(code, /<code>\/entries\?id=/)
})

test('SafeText: adjacent /entries?id= paths are all linked after empty text segments are dropped (#1322)', async () => {
  const id = 'e5900446-f7f7-42e8-bd7e-c92b33eee3fb'
  const count = (html: string) => html.match(new RegExp(`<a href="/entries\\?id=${id}">`, 'g'))?.length
  const hard = await renderSafe(`/entries?id=${id}  \n/entries?id=${id}`)
  assert.equal(count(hard), 2, hard)
  const bold = await renderSafe(`/entries?id=${id} **加粗 /entries?id=${id}**`)
  assert.equal(count(bold), 2, bold)
})

// #1325
test('SafeText: /qa/ paths are linked wherever they appear, not only right after 出处：', async () => {
  const a = '/qa/07632dcf-如果让你来做这个项目-你会怎么做'
  const b = '/qa/09c6525f-如果想让这个项目更有价值-你会给出什么建议'
  const link = (p: string) => new RegExp(`<a href="${encodeURI(p)}">${p}</a>`)
  const two = await renderSafe(`出处：${a} 和 ${b}`)
  assert.match(two, link(a), two)
  assert.match(two, link(b), two)
  assert.equal(two.match(/<a /g)?.length, 2, two)
  const prose = await renderSafe(`这一点在 ${b} 里也提到过`)
  assert.match(prose, link(b), prose)
  assert.match(prose, /<\/a> 里也提到过/)
  const paren = await renderSafe('见（/qa/18cccd24）。另见 /qa/691648c2 那轮，以及 /qa/691648c2.')
  assert.equal(paren.match(/<a href="\/qa\/18cccd24">/g)?.length, 1, paren)
  assert.equal(paren.match(/<a href="\/qa\/691648c2">/g)?.length, 2, paren)
  assert.match(paren, /<\/a>）。/)
  assert.match(paren, /<\/a>\.$|<\/a>\.<\/p>/)
})

test('SafeText: /qa/ paths in code, written links, other URLs and mid-word stay as they were (#1325)', async () => {
  const code = await renderSafe('`/qa/18cccd24` 与 [x](/qa/18cccd24) 与 https://example.com/qa/18cccd24 与 a/qa/18cccd24')
  assert.equal(code.match(/<a /g)?.length, 2, code)
  assert.match(code, /<code>\/qa\/18cccd24<\/code>/)
})

// #1328
test('SafeText: fullwidth closers end a /qa/ path instead of joining the link', async () => {
  for (const c of '》〉“”‘’：…—～') {
    const html = await renderSafe(`见${c}/qa/0a1b2c3d${c}续`)
    assert.match(html, new RegExp(`<a href="/qa/0a1b2c3d">/qa/0a1b2c3d</a>${c}续`), `${c}: ${html}`)
  }
  const book = await renderSafe('见《/qa/0a1b2c3d》续')
  assert.match(book, /<a href="\/qa\/0a1b2c3d">\/qa\/0a1b2c3d<\/a>》续/, book)
  const cite = await renderSafe('出处：/qa/0a1b2c3d：后文')
  assert.match(cite, /<a href="\/qa\/0a1b2c3d">\/qa\/0a1b2c3d<\/a>：后文/, cite)
})

test('SafeText: paths written end to end become separate links', async () => {
  const html = await renderSafe('见 /qa/aaaa1111/qa/bbbb2222 两条')
  assert.match(html, /<a href="\/qa\/aaaa1111">\/qa\/aaaa1111<\/a><a href="\/qa\/bbbb2222">\/qa\/bbbb2222<\/a> 两条/, html)
  const cite = await renderSafe('出处：/qa/aaaa1111/qa/bbbb2222/qa/cccc3333')
  assert.equal(cite.match(/<a /g)?.length, 3, cite)
  const single = await renderSafe('见 /qa/aaaa1111-x 一条')
  assert.equal(single.match(/<a /g)?.length, 1, single)
})

test('SafeText: splitting end-to-end paths never makes an empty or invalid-id link', async () => {
  for (const bad of ['/qa/x/qa/', '/qa/x/qa/-', '/qa/x/qa/_x']) {
    const html = await renderSafe(`出处：${bad}`)
    assert.equal(html.match(/<a /g)?.length, 1, `${bad}: ${html}`)
    assert.ok(!/href="\/qa\/"/.test(html) && !/href="\/qa\/[-_]/.test(html), `${bad}: ${html}`)
  }
})

test('SafeText: a second /qa/ inside a query, a deeper path or a fragment stays one link', async () => {
  for (const p of ['/qa/x?next=/qa/y', '/qa/x/extra/qa/y', '/qa/x#/qa/y']) {
    const html = await renderSafe(`见 ${p} 后文`)
    assert.equal(html.match(/<a /g)?.length, 1, `${p}: ${html}`)
    assert.ok(html.includes(`href="${p}"`), `${p}: ${html}`)
  }
})

test('SafeText: ASCII punctuation right before Han text is not swallowed into the path', async () => {
  for (const c of ['!', '?', ':', '"', "'", '.']) {
    const html = await renderSafe(`出处：/qa/0a1b2c3d${c}后文`)
    assert.match(html, /<a href="\/qa\/0a1b2c3d">\/qa\/0a1b2c3d<\/a>/, `${c}: ${html}`)
    assert.ok(html.includes('后文') && !/<a[^>]*>[^<]*后文/.test(html), `${c}: ${html}`)
  }
})

test('SafeText: server output and dashboard agree on a bare path next to fullwidth punctuation', async () => {
  const { relativizeSiteLinks } = await import('../../src/web-agent/site-links.ts')
  const html = await renderSafe(relativizeSiteLinks('出处：/qa/0a1b2c3d》后文，另见 /qa/a/qa/b'))
  assert.match(html, /<a href="\/qa\/0a1b2c3d">\/qa\/0a1b2c3d<\/a>》后文/, html)
  assert.equal(html.match(/<a /g)?.length, 3, html)
})

// #1328: public-text redaction runs on the same text and must not eat digits of a bare path in fullwidth parentheses.
test('SafeText: （出处：/qa/<id>） with an id that starts with six digits stays a working link', async () => {
  const id = '079216e5-1111-4222-8333-944455556666'
  const html = await renderSafe(`结论（出处：/qa/${id}）后文`)
  assert.ok(html.includes(`href="/qa/${id}"`), html)
  assert.ok(!html.includes('href="/qa/e5-'), html)
})

test('SafeText: · } | \\ right before Han text end a /qa/ path', async () => {
  for (const c of ['·', '}', '|', '\\']) {
    const html = await renderSafe(`出处：/qa/0a1b2c3d${c}后文`)
    assert.match(html, /<a href="\/qa\/0a1b2c3d">\/qa\/0a1b2c3d<\/a>/, `${c}: ${html}`)
    assert.ok(!/<a[^>]*>[^<]*后文/.test(html), `${c}: ${html}`)
  }
})

test('SafeText: a number right after a 出处 path and a half-width ; ) ? : . is not shown (#1328)', async () => {
  const html = await renderSafe('出处：/qa/0a1b2c3d:13800138000')
  assert.ok(!html.includes('13800138000'), html)
  assert.match(html, /href="\/qa\/0a1b2c3d/, html)
  for (const sep of [';', ')', '?', ':', '.']) {
    const out = await renderSafe(`出处：/qa/0a1b2c3d${sep}13800138000`)
    assert.ok(!out.includes('13800138000'), `${sep}: ${out}`)
    assert.match(out, /href="\/qa\/0a1b2c3d/, `${sep}: ${out}`)
  }
})
