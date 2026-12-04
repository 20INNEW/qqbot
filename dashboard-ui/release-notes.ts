// 更新公告（#1002）的构建时数据。
//
// 版本列表在构建时从这次构建的提交里读：仓库根目录的 release-notes/v<版本>.md（发版公告 PR 新增，
// 也是 GitHub Release 的正文，#997），加上 dashboard-ui/release-history/v<版本>.md（release-notes
// 出现之前的旧版本）。同一版本两边都有时以 release-notes/ 为准。网站 Worker 的生产版只从 production
// 构建，所以生产页面上的就是已经发布到生产的版本；不在运行时请求 GitHub。
//
// 解析用 scripts/ci/release-tag.mjs 的同一个函数，所以文件名、front matter 的规则和 hygiene 一致；
// 出错时构建失败，不发半份。构建另出一份 updates.html（同一个外壳写好标题、描述、canonical 和
// 正文），给不跑脚本的爬虫和链接预览；Worker 对 /updates 发这一份。
import fs from 'node:fs'
import path from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { remarkLinkifyBounds } from './src/public/linkify.ts'
import { parseReleaseNotes, versionFromPath } from '../scripts/ci/release-tag.mjs'
import { applyQaDocument } from '../gateway/lib/qa-document.js'
import { publicNavHtml } from '../gateway/lib/public-nav.js'
import { newestFirst, releaseAnchor, releaseDate, releaseHeading, type Release } from './src/public/updates.ts'

export const RELEASES_MODULE = 'virtual:release-notes'
const RESOLVED = `\0${RELEASES_MODULE}`
export const UPDATES_PAGE = 'updates.html'
export const UPDATES_TITLE = '更新公告 · 夹夹'

/** Every v<semver>.md in one directory. `label` is the directory as error messages name it. */
export function readReleaseDir(dir: string, label: string): Release[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).map(entry => {
    const file = `${label}${entry.name}`
    const version = entry.isFile() ? versionFromPath(`release-notes/${entry.name}`) : null
    if (!version) throw new Error(`${file}：这里只放 v<semver>.md，例如 v0.2.4.md。`)
    const notes = parseReleaseNotes(fs.readFileSync(path.join(dir, entry.name), 'utf8'), version, file)
    return { version, name: notes.name, ...(notes.date && { date: notes.date }), body: notes.body }
  })
}

/** The releases shown on /updates, newest first. `repo` is the repository root. */
export function collectReleases(repo: string): Release[] {
  const byVersion = new Map<string, Release>()
  for (const release of readReleaseDir(path.join(repo, 'dashboard-ui', 'release-history'), 'dashboard-ui/release-history/')) byVersion.set(release.version, release)
  for (const release of readReleaseDir(path.join(repo, 'release-notes'), 'release-notes/')) byVersion.set(release.version, release)
  return newestFirst([...byVersion.values()])
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** Same rules as SafeText: no HTML, no images, only https links and links to this site. */
function markdownHtml(body: string, site: string): string {
  const a = ({ href, children }: { href?: string; children?: ReactNode }) => {
    let url: URL | undefined
    try { url = href && !href.startsWith('//') ? new URL(href, site) : undefined } catch { url = undefined }
    if (url && url.origin === new URL(site).origin) return createElement('a', { href: url.pathname + url.search + url.hash }, children)
    if (url && href?.startsWith('https://')) return createElement('a', { href, rel: 'noopener noreferrer nofollow' }, children)
    return createElement('span', null, children)
  }
  const img = () => createElement('span', null, '[图片不公开展示]')
  return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkLinkifyBounds], skipHtml: true, components: { a, img } }, body))
}

/** What a crawler reads at /updates without running the app. React replaces it inside #root. */
export function updatesArticle(releases: readonly Release[], site: string): string {
  let out = '<article id="updates-ssr" style="max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"><h1 style="font-size:1.6rem;line-height:1.35">更新公告</h1><p>夹夹每一版新增和改动了什么。最新的在最上面。</p>' + publicNavHtml('/updates')
  for (const release of newestFirst(releases)) {
    const { version, title } = releaseHeading(release)
    out += `<section id="${releaseAnchor(version)}"><h2>${esc(title ? `${version} · ${title}` : version)}</h2>`
    if (release.date) out += `<p><time datetime="${release.date}">${releaseDate(release.date)}</time></p>`
    out += `${markdownHtml(release.body, site)}</section>`
  }
  return `${out}</article>`
}

export function updatesDescription(releases: readonly Release[]): string {
  const latest = newestFirst(releases)[0]
  if (!latest) return '夹夹每一版新增和改动了什么。'
  const day = releaseDate(latest.date)
  return `夹夹每一版新增和改动了什么。最新一版是 ${latest.version}${day ? `，${day}发布` : ''}。`
}

/** index.html with the /updates title, description, canonical, Open Graph and article. */
export function updatesDocument(indexHtml: string, releases: readonly Release[], site: string): string {
  return applyQaDocument(indexHtml, {
    title: UPDATES_TITLE,
    description: updatesDescription(releases),
    canonical: `${site}/updates`,
    article: updatesArticle(releases, site),
    noindex: false,
  })
}

/** The site Worker's release mail (#1035) reads this next to index.html through its ASSETS binding; it is not a public path. */
export const RELEASE_MAIL_FILE = 'release-latest.json'

/** The newest release as the mail sends it: the same body, and the HTML the /updates page renders. Null without releases. */
export function latestReleaseMail(releases: readonly Release[], site: string) {
  const latest = newestFirst(releases)[0]
  if (!latest) return null
  return { version: latest.version, name: latest.name, ...(latest.date && { date: latest.date }), anchor: releaseAnchor(latest.version), body: latest.body, html: markdownHtml(latest.body, site) }
}

/** Vite plugin: `import releases from 'virtual:release-notes'`, and updates.html and release-latest.json next to index.html. */
export function releaseNotes({ root, url }: { root: string; url: string }) {
  const repo = path.resolve(root, '..')
  return {
    name: 'release-notes',
    resolveId: (id: string) => (id === RELEASES_MODULE ? RESOLVED : undefined),
    load: (id: string) => (id === RESOLVED ? `export default ${JSON.stringify(collectReleases(repo))}` : undefined),
    writeBundle(options: { dir?: string }) {
      const index = options.dir && path.join(options.dir, 'index.html')
      if (!index || !fs.existsSync(index)) return
      const releases = collectReleases(repo)
      fs.writeFileSync(path.join(options.dir!, UPDATES_PAGE), updatesDocument(fs.readFileSync(index, 'utf8'), releases, url))
      const mail = latestReleaseMail(releases, url)
      if (mail) fs.writeFileSync(path.join(options.dir!, RELEASE_MAIL_FILE), JSON.stringify(mail))
    },
  }
}
