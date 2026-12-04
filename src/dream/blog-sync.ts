/**
 * Cloud-native sync of public blog & notes (`BLOG_ORIGIN`) into D1 `group_corpus` (#1718). No Node imports.
 * Uses `sitemap.xml`'s `<lastmod>` so daily checks fetch only missing or updated articles, and writes clean
 * section-chunkable Markdown under `file:cloud-site/<kind>-<slug>.md`.
 */
import type { SqlDb } from "../db/sql.js";
import { articleUrl, blogOrigin, fetchPublic, parsePost, type Post } from "../content-announcement-core.js";
import { sanitizeDreamText } from "./sanitize.js";

const CLOUD_SITE_PREFIX = "file:cloud-site/";
const MAX_ARTICLE_CHARS = 80_000;

export interface SitemapArticle {
  url: string;
  lastmod?: string;
}

export interface SyncedArticle {
  key: string;
  url: string;
  title: string;
  kind: "blog" | "notes";
  published: string;
  modified?: string;
  markdown: string;
}

export interface BlogSyncResult {
  checked: number;
  fetched: number;
  written: number;
  updatedArticles: SyncedArticle[];
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, (m) => {
    const lower = m.toLowerCase();
    if (lower === "&amp;") return "&";
    if (lower === "&quot;") return '"';
    if (lower === "&apos;") return "'";
    if (lower === "&lt;") return "<";
    if (lower === "&gt;") return ">";
    if (lower === "&nbsp;") return " ";
    const cp = lower[2] === "x" ? parseInt(lower.slice(3, -1), 16) : Number(lower.slice(2, -1));
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Extract Chinese canonical blog/notes entries with their optional <lastmod> from sitemap.xml. */
export function parseSitemapArticles(xml: string): SitemapArticle[] {
  const seen = new Map<string, string | undefined>();
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1]!;
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1];
    if (!loc) continue;
    const url = articleUrl(decodeEntities(loc.trim()));
    if (!url) continue;
    const lastmod = block.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim();
    const prev = seen.get(url);
    if (!prev || (lastmod && lastmod > prev)) seen.set(url, lastmod);
  }
  return [...seen.entries()]
    .map(([url, lastmod]) => ({ url, ...(lastmod ? { lastmod } : {}) }))
    .sort((a, b) => a.url.localeCompare(b.url));
}

/** Deterministic group_corpus key for a blog/notes article URL. */
export function corpusKeyForUrl(url: string): string {
  const u = new URL(url);
  const blog = u.pathname.match(/^\/blog\/([a-z0-9-]+)\/post$/);
  if (blog) return `${CLOUD_SITE_PREFIX}blog-${blog[1]}.md`;
  const note = u.pathname.match(/^\/notes\/([a-z0-9-]+)$/);
  if (note) return `${CLOUD_SITE_PREFIX}notes-${note[1]}.md`;
  throw new Error(`unsupported article url: ${url}`);
}

/** Convert Astro's <div id="content"> article HTML into clean, heading-preserved Markdown for corpus_search. */
export function htmlToArticleMarkdown(post: Post, html: string): string {
  const contentIdx = html.indexOf('id="content"');
  const mainEnd = html.indexOf("</main>", contentIdx > 0 ? contentIdx : 0);
  let slice = contentIdx > 0
    ? html.slice(contentIdx, mainEnd > contentIdx ? mainEnd : undefined)
    : html;
  const firstTagClose = contentIdx > 0 ? slice.indexOf(">") : -1;
  if (firstTagClose >= 0) slice = slice.slice(firstTagClose + 1);

  const body = decodeEntities(
    slice
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<svg[\s\S]*?<\/svg>/gi, "")
      .replace(/<a[^>]*class=["'][^"']*anchor[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, "")
      .replace(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi, (_m, code) => `\n\`\`\`\n${String(code).replace(/<[^>]+>/g, "")}\n\`\`\`\n`)
      .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n## $1\n")
      .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
      .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
      .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n")
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|section|article|blockquote|ul|ol|tr)>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const dateLine = `发布：${post.published.slice(0, 10)}${post.modified ? ` · 更新：${post.modified.slice(0, 10)}` : ""}`;
  const header = `# ${post.title}\n\n> 来源：${post.url} · ${dateLine}\n\n`;
  return sanitizeDreamText(header + body, MAX_ARTICLE_CHARS);
}

/**
 * Sync missing or updated blog & notes into D1 `group_corpus`.
 * When all sitemap articles are present under `file:cloud-site/`, stale Mac-mini `file:site/me-blog-*` and
 * `file:site/me-notes-*` duplicates are removed so `corpus_search` never returns two copies of the same article.
 */
export async function syncBlogToCorpus(
  sql: SqlDb,
  options: { read?: (url: string) => Promise<string>; now?: () => number; maxFetches?: number } = {},
): Promise<BlogSyncResult> {
  const read = options.read ?? fetchPublic;
  const nowIso = new Date((options.now ?? Date.now)()).toISOString();
  const maxFetches = options.maxFetches ?? 50;

  const sitemapXml = await read(blogOrigin() + "/sitemap.xml");
  const articles = parseSitemapArticles(sitemapXml);
  const existingRows = await sql
    .prepare("SELECT key, hash, updated_at FROM group_corpus WHERE key GLOB 'file:cloud-site/*'")
    .all<{ key: string; hash: string; updated_at: string }>();
  const existing = new Map(existingRows.filter((r) => r && typeof r.key === "string").map((r) => [r.key, r]));

  let fetched = 0;
  let written = 0;
  const updatedArticles: SyncedArticle[] = [];

  for (const item of articles) {
    if (fetched >= maxFetches) break;
    const key = corpusKeyForUrl(item.url);
    const cur = existing.get(key);
    if (cur && (!item.lastmod || cur.updated_at >= item.lastmod)) continue;

    fetched++;
    const html = await read(item.url);
    const post = parsePost(item.url, html);
    if (!post) continue;
    const markdown = htmlToArticleMarkdown(post, html);
    if (markdown.length < 80) continue;
    const hash = await sha256Hex(markdown);
    const stamp = nowIso > (item.lastmod ?? "") ? nowIso : item.lastmod!;
    if (cur?.hash === hash) {
      await sql.prepare("UPDATE group_corpus SET updated_at = ? WHERE key = ?").bind(stamp, key).run();
      continue;
    }
    await sql
      .prepare("INSERT INTO group_corpus(key, value, hash, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, hash = excluded.hash, updated_at = excluded.updated_at")
      .bind(key, markdown, hash, stamp)
      .run();
    written++;
    updatedArticles.push({ key, url: post.url, title: post.title, kind: post.kind, published: post.published, ...(post.modified ? { modified: post.modified } : {}), markdown });
  }

  // Deduplicate old June-2026 static copies once cloud-site covers both blogs and notes.
  const syncedKeys = new Set([...existing.keys(), ...updatedArticles.map((a) => a.key)]);
  if ([...syncedKeys].some((k) => k.includes("/blog-")) && [...syncedKeys].some((k) => k.includes("/notes-"))) {
    await sql.prepare("DELETE FROM group_corpus WHERE key GLOB 'file:site/me-blog-*' OR key GLOB 'file:site/me-notes-*'").run();
  }

  return { checked: articles.length, fetched, written, updatedArticles };
}
