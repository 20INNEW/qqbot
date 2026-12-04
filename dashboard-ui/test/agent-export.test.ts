/** 问夹夹 copy / export the whole conversation (#1462). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { absolutizeLinks, buildMarkdown, stripInternalMarkers, canExport, exportDate, exportFilename, exportRounds, type ExportMessage } from '../src/public/agent-export.ts'
import { EXPORT_ACTIONS, EXPORT_SCOPE_LABELS, exportEvent } from '../src/public/analytics.ts'

const ORIGIN = 'https://site.example'
const NOW = new Date('2026-10-31T17:30:00Z') // 2026-11-01 01:30 in Beijing
const turn = (q: string, a: string, state = 'done'): ExportMessage[] => [{ role: 'user', text: q, state: 'done' }, { role: 'agent', text: a, state }]
const chat: ExportMessage[] = [...turn('毕设选什么题', '看 [这个答案](/entry/abc123) 和 [外部](https://ex.example/x)'), ...turn('学习路线', '先读 [专题](/topics/t1?x=1#h)'), ...turn('再细一点', '第三轮回答'), ...turn('最后一问', '第四轮回答')]

test('Markdown has the title, the Beijing export date, every round in order, and full internal links', () => {
  const md = buildMarkdown(chat, { title: '毕设规划', origin: ORIGIN, now: NOW })
  assert.match(md, /^# 毕设规划\n/)
  assert.match(md, /导出日期：2026-11-01/)
  const at = ['毕设选什么题', '学习路线', '再细一点', '最后一问'].map(q => md.indexOf(q))
  assert.ok(at.every(i => i > 0) && at.every((v, i) => i === 0 || v > at[i - 1]))
  assert.match(md, /\[这个答案\]\(https:\/\/site\.example\/entry\/abc123\)/)
  assert.match(md, /\(https:\/\/site\.example\/topics\/t1\?x=1#h\)/)
  assert.match(md, /\(https:\/\/ex\.example\/x\)/)
  assert.doesNotMatch(md, /\]\(\//)
})

test('last N rounds keeps the original numbering and says how many were left out', () => {
  const md = buildMarkdown(chat, { title: 't', origin: ORIGIN, now: NOW, scope: 'last', lastRounds: 2 })
  assert.match(md, /共 4 轮，这里只导出最后 2 轮/)
  assert.match(md, /## 第 3 轮/); assert.match(md, /## 第 4 轮/)
  assert.doesNotMatch(md, /毕设选什么题|学习路线/)
})

test('answers only drops the questions', () => {
  const md = buildMarkdown(chat, { title: 't', origin: ORIGIN, now: NOW, scope: 'answers' })
  assert.doesNotMatch(md, /毕设选什么题|### 提问/)
  assert.match(md, /## 回答 1/); assert.match(md, /第四轮回答/)
})

test('a very long conversation is generated whole', () => {
  const long = Array.from({ length: 60 }, (_, i) => turn(`问${i}`, `答${i}${'字'.repeat(14000)}`)).flat()
  const md = buildMarkdown(long, { title: 't', origin: ORIGIN, now: NOW })
  assert.equal((md.match(/^## 第 \d+ 轮$/gm) ?? []).length, 60)
  assert.ok(md.includes('答59') && md.length > 60 * 14000)
})

test('examples, failed, streaming and empty answers are not exported; a stopped answer keeps its text', () => {
  const rounds = exportRounds([
    { role: 'user', text: '示例问', state: 'done', example: 'x' }, { role: 'agent', text: '示例答', state: 'done', example: 'x' },
    ...turn('失败', '半截', 'failed'), ...turn('空', ''), ...turn('停止', '已显示的部分', 'stopped'),
    { role: 'user', text: '进行中', state: 'done' }, { role: 'agent', text: '正在', state: 'streaming' },
  ])
  assert.deepEqual(rounds, [{ question: '停止', answer: '已显示的部分' }])
})

test('guests and empty conversations get no entry', () => {
  assert.equal(canExport(false, chat), false)
  assert.equal(canExport(true, []), false)
  assert.equal(canExport(true, chat), true)
})

test('absolutizeLinks only touches site-internal paths', () => {
  assert.equal(absolutizeLinks('[a](/x) [b](//evil.example/x) [c](#h) [d](mailto:a@b.c) `/x`', ORIGIN), `[a](${ORIGIN}/x) [b](//evil.example/x) [c](#h) [d](mailto:a@b.c) \`/x\``)
  assert.equal(absolutizeLinks('[r]: /entry/1', ORIGIN), `[r]: ${ORIGIN}/entry/1`)
  assert.equal(absolutizeLinks('<a href="/qa/1">q</a>', ORIGIN), `<a href="${ORIGIN}/qa/1">q</a>`)
})

test('untitled conversation falls back to the first question; file name is safe and dated', () => {
  assert.match(buildMarkdown(chat, { title: '', origin: ORIGIN, now: NOW }), /^# 毕设选什么题\n/)
  assert.equal(exportDate(NOW), '2026-11-01')
  assert.equal(exportFilename('a/b:c*?"<>|\n..d', NOW), 'abc ..d-2026-11-01.md')
  assert.equal(exportFilename('', NOW), '和夹夹的对话-2026-11-01.md')
})

test('问夹夹导出 counts the action and scope, never the text', () => {
  assert.deepEqual(exportEvent('复制', '全部轮次', 6, true), { name: '问夹夹导出', data: { action: '复制', scope: '全部轮次', rounds: 6, is_admin: true } })
  assert.equal(exportEvent('偷看', '全部轮次', 1), null)
  assert.equal(exportEvent('下载', '随便', 1), null)
  assert.equal(exportEvent('下载', '只要回答', Number.NaN)?.data.rounds, 0)
})

test('问夹夹导出 allowlist covers every action/scope and emits fixed metadata keys (#1462)', () => {
  assert.deepEqual([...EXPORT_ACTIONS], ['复制', '下载', '分享'])
  assert.deepEqual([...EXPORT_SCOPE_LABELS], ['全部轮次', '最后几轮', '只要回答'])
  for (const action of EXPORT_ACTIONS) {
    for (const scope of EXPORT_SCOPE_LABELS) {
      const ev = exportEvent(action, scope, 3, false)
      assert.ok(ev)
      assert.equal(ev.name, '问夹夹导出')
      assert.deepEqual(Object.keys(ev.data).sort(), ['action', 'is_admin', 'rounds', 'scope'])
      assert.equal(ev.data.action, action)
      assert.equal(ev.data.scope, scope)
      assert.equal(ev.data.rounds, 3)
      assert.equal(ev.data.is_admin, false)
    }
  }
})

test('internal 【q:…】/【e:…】 markers are removed from the export (#1474)', () => {
  const raw = '先看这个结论【e:abc12345】，再看问答【q:9f8e7d6c】。多个一起【e:a1，q:b2】结束。\n\n来源 [条目](/entry/abc12345)【e:abc12345】'
  const md = buildMarkdown(turn('问', raw), { title: 't', origin: ORIGIN, now: NOW })
  assert.doesNotMatch(md, /【[eq][:：]/)
  assert.match(md, /先看这个结论，再看问答。多个一起结束。/)
  assert.match(md, /\[条目\]\(https:\/\/site\.example\/entry\/abc12345\)/)
  // nine markers in one answer, as seen on staging
  const nine = Array.from({ length: 9 }, (_, i) => `第${i}点【e:id${i}】`).join('；')
  assert.doesNotMatch(buildMarkdown(turn('问', nine), { title: 't', origin: ORIGIN, now: NOW, scope: 'answers' }), /【[eq]:/)
})

test('marker removal keeps spacing, ordinary brackets and code', () => {
  assert.equal(stripInternalMarkers('见 【e:x1】 这里'), '见 这里')
  assert.equal(stripInternalMarkers('结论 【q:x1】。'), '结论。')
  assert.equal(stripInternalMarkers('【e:x1】开头'), '开头')
  assert.equal(stripInternalMarkers('【引用】e:x1 和 【提示】别丢'), '【引用】e:x1 和 【提示】别丢')
  assert.equal(stripInternalMarkers('写成 `【e:x1】` 即可'), '写成 `【e:x1】` 即可')
  assert.equal(stripInternalMarkers('```\n【q:x1】\n```'), '```\n【q:x1】\n```')
})

test('indentation in front of a removed marker is kept (#1480)', () => {
  assert.equal(stripInternalMarkers('  【e:x1】开头'), '  开头')
  assert.equal(stripInternalMarkers('- 一\n  - 二\n    【q:x1】三'), '- 一\n  - 二\n    三')
  assert.equal(stripInternalMarkers('正文\n  【e:x1】\n后文'), '正文\n\n后文')
  assert.equal(stripInternalMarkers('见 【e:x1】 这里'), '见 这里')
})

test('~~~ fences and 4-space indented code keep their markers (#1480)', () => {
  assert.equal(stripInternalMarkers('~~~\n【q:x1】\n~~~\n后【e:y2】'), '~~~\n【q:x1】\n~~~\n后')
  assert.equal(stripInternalMarkers('~~~md\n[e:x1]\n```\n~~~~\n之后【e:y2】'), '~~~md\n[e:x1]\n```\n~~~~\n之后')
  assert.equal(stripInternalMarkers('```\n~~~\n【q:x1】\n```\n外【e:y2】'), '```\n~~~\n【q:x1】\n```\n外')
  assert.equal(stripInternalMarkers('说明：\n\n    【e:x1】 代码\n\t(q:x2)\n\n正文【e:y2】'), '说明：\n\n    【e:x1】 代码\n\t(q:x2)\n\n正文')
  // not code: indented line glued to a paragraph, or the continuation of a list item
  assert.equal(stripInternalMarkers('段落\n    续行【e:x1】'), '段落\n    续行')
  assert.equal(stripInternalMarkers('- 项\n\n    续段【e:x1】'), '- 项\n\n    续段')
})

test('half-width [e:…] and (e:…) markers are removed, Markdown links are not (#1480)', () => {
  assert.equal(stripInternalMarkers('结论[e:abc123]。再看 (q:9f8e) 和 [e:a1, q:b2] 结束'), '结论。再看 和 结束')
  assert.equal(stripInternalMarkers('[e:abc](/entry/abc) [e:r][ref] (e:x)'), '[e:abc](/entry/abc) [e:r][ref]')
  assert.equal(stripInternalMarkers('[e:ref]: /entry/abc\n[条目](e:abc) f(e:1) e.g. (e.g. this)'), '[e:ref]: /entry/abc\n[条目](e:abc) f(e:1) e.g. (e.g. this)')
  assert.equal(stripInternalMarkers('写成 `[e:x1]` 或 `(q:x1)`'), '写成 `[e:x1]` 或 `(q:x1)`')
})

test('copy and export are the same text, source links unchanged (#1480)', () => {
  const raw = '前言\n  结论[e:abc12345]（见 (q:9f8e)）\n\n~~~\n【e:keep】\n~~~\n\n    [q:keep]\n\n来源 [条目](/entry/abc12345)'
  const md = buildMarkdown(turn('问', raw), { title: 't', origin: ORIGIN, now: NOW })
  assert.equal(md, buildMarkdown(turn('问', raw), { title: 't', origin: ORIGIN, now: NOW }))
  assert.match(md, /\n {2}结论（见）\n/)
  assert.match(md, /~~~\n【e:keep】\n~~~/)
  assert.match(md, /\n {4}\[q:keep\]\n/)
  assert.match(md, /\[条目\]\(https:\/\/site\.example\/entry\/abc12345\)/)
})
