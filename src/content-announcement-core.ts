/**
 * Article announcements without Node: which posts, which versions, the ledger state machine and the deployment
 * event steps. The bot (src/content-announcements.ts, state.json) and the cloud group Worker
 * (src/group-agent/content-announce.ts, D1) both run these, so the two cannot drift (#870).
 */
function readRuntimeEnv(key: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const val = proc?.env?.[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

const envGroup = Number(readRuntimeEnv('CONTENT_ANNOUNCE_GROUP'));
export const CONTENT_GROUP = Number.isSafeInteger(envGroup) && envGroup > 0 ? envGroup : 100000001;
export const CONTENT_SEND_INTERVAL = 2_000;
export const DEFAULT_BLOG_ORIGIN = 'https://www.blog.example.com';

export function blogOrigin(): string {
  const raw = readRuntimeEnv('BLOG_ORIGIN');
  if (!raw) return DEFAULT_BLOG_ORIGIN;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_BLOG_ORIGIN;
  }
}
export type Post = { url: string; title: string; published: string; kind: 'blog' | 'notes'; modified?: string };
export type Status = 'baseline' | 'pending' | 'sending' | 'sent' | 'failed' | 'unknown';
export type Entry = Post & { status: Status; messageId?: string | number };
// One ledger row per (article, dateModified) version.
export type UpdateEntry = Omit<Post, 'modified'> & { modified: string; status: Status; messageId?: string | number };
export type State = { version: 1; group: number; initialized: string; lastAttempt: number; entries: Record<string, Entry>; updates?: Record<string, UpdateEntry> };
type Job = { entry: Entry | UpdateEntry; update: boolean; at: string };
// More simultaneous "updates" than this means a site-wide rebuild or metadata change, not editing: record silently.
export const MAX_UPDATES_PER_CHECK = 3;
const STATUSES: Status[] = ['baseline','pending','sending','sent','failed','unknown'];
export const updateKey = (url: string, modified: string) => `${url}@${modified}`;
export function articleUrl(raw: string): string | null {
  try {
    const origin = blogOrigin();
    const u = new URL(raw);
    if (u.origin !== origin || u.username || u.password || u.search || u.hash) return null;
    if (!/^\/(?:blog\/[a-z0-9-]+\/post|notes\/(?!tags(?:\/|$)|\d+(?:\/|$))[a-z0-9-]+)\/?$/.test(u.pathname)) return null;
    if (/(?:^|[-/])(draft|preview|private)(?:[-/]|$)/i.test(u.pathname)) return null;
    return origin + u.pathname.replace(/\/$/, '');
  } catch { return null; }
}
function decode(s: string): string {
  return s.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, m => {
    const named: Record<string,string> = { '&amp;':'&', '&quot;':'"', '&apos;':"'", '&lt;':'<', '&gt;':'>' };
    if (named[m]) return named[m];
    const n = m[2].toLowerCase() === 'x' ? parseInt(m.slice(3,-1),16) : Number(m.slice(2,-1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}
export function sitemapUrls(xml: string): string[] {
  if (!/^\s*<\?xml[^>]*\?>\s*<urlset\b[^>]*>[\s\S]*<\/urlset>\s*$/.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('invalid sitemap');
  const inner = xml.replace(/^\s*<\?xml[^>]*\?>\s*<urlset\b[^>]*>/, '').replace(/<\/urlset>\s*$/, '');
  if (inner.replace(/<url>[\s\S]*?<\/url>/g, '').trim()) throw Error('malformed sitemap');
  const blocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)];
  if (!blocks.length || blocks.length !== (xml.match(/<url>/g) || []).length || blocks.length !== (xml.match(/<loc>/g) || []).length) throw Error('incomplete sitemap');
  const urls = blocks.map(b => {
    const m = b[1].match(/<loc>([^<]+)<\/loc>/); if (!m) throw Error('missing location'); return articleUrl(decode(m[1]));
  }).filter((u): u is string => !!u);
  if (!urls.some(u => u.includes('/blog/')) || !urls.some(u => u.includes('/notes/'))) throw Error('incomplete blog/notes coverage');
  return [...new Set(urls)].sort();
}
export function parsePost(url: string, html: string): Post | null {
  const tags = [...html.matchAll(/<(?:link|meta)\b[^>]*>/gi)].map(m => Object.fromEntries([...m[0].matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map(a => [a[1].toLowerCase(), decode(a[2])])));
  if (tags.some(t => /robots/i.test(t.name ?? '') && /noindex|none/i.test(t.content ?? ''))) return null;
  const canonical = tags.filter(t => t.rel === 'canonical');
  if (canonical.length !== 1 || articleUrl(canonical[0].href) !== url) throw Error('canonical mismatch');
  const nodes: any[] = [];
  function walk(v: any) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { nodes.push(v); if (v['@graph']) walk(v['@graph']); } }
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) walk(JSON.parse(m[1]));
  const post = nodes.find(n => n['@type'] === 'BlogPosting' && (n.mainEntityOfPage === url || n.mainEntityOfPage?.['@id'] === url));
  if (!post || typeof post.headline !== 'string' || !post.headline.trim() || !Number.isFinite(Date.parse(post.datePublished))) throw Error('missing article metadata');
  if (post.draft === true || post.isAccessibleForFree === false || post.creativeWorkStatus === 'Draft') return null;
  if (Date.parse(post.datePublished) > Date.now()) return null;
  const published = new Date(post.datePublished).toISOString();
  const rawModified = typeof post.dateModified === 'string' ? post.dateModified : tags.find(t => t.property === 'article:modified_time')?.content;
  const modifiedMs = Date.parse(rawModified ?? '');
  // dateModified is the only update signal: hashing page HTML would change on every site deployment.
  const modified = Number.isFinite(modifiedMs) && modifiedMs > Date.parse(published) && modifiedMs <= Date.now() ? new Date(modifiedMs).toISOString() : undefined;
  return { url, title: post.headline, published, kind: url.includes('/notes/') ? 'notes' : 'blog', ...(modified ? { modified } : {}) };
}
export async function fetchPublic(url: string): Promise<string> {
  if (url !== blogOrigin() + '/sitemap.xml' && !articleUrl(url)) throw Error('source rejected');
  // `manual`, not `error`: Workers throws on `redirect: "error"`. A 3xx is not ok, so a redirect still fails the fetch.
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'QQbot-ContentMonitor/1.0' } });
  if (!response.ok || /noindex|none/i.test(response.headers.get('x-robots-tag') ?? '')) throw Error('public fetch failed');
  if (!response.body) throw Error('empty response');
  const reader = response.body.getReader(); let body = ''; let bytes = 0;
  const decoder = new TextDecoder();
  try { while (true) { const r = await reader.read(); if (r.done) break; bytes += r.value.length; if (bytes > 4_000_000) throw Error('source too large'); body += decoder.decode(r.value, { stream: true }); } } finally { await reader.cancel(); }
  return body + decoder.decode();
}
export async function discoverPosts(read = fetchPublic): Promise<Post[]> {
  const urls = sitemapUrls(await read(blogOrigin() + '/sitemap.xml'));
  const posts: Post[] = [];
  // Sequential bounded requests: a single failure aborts the entire snapshot.
  for (const url of urls) { const p = parsePost(url, await read(url)); if (p) posts.push(p); }
  if (!posts.some(p => p.kind === 'blog') || !posts.some(p => p.kind === 'notes')) throw Error('incomplete public snapshot');
  return posts.sort((a,b) => a.published.localeCompare(b.published) || a.url.localeCompare(b.url));
}
export function announcementText(p: Post, update = false): string {
  let title = p.title.replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/[\p{Cc}\p{Cf}\p{Cs}@#`*_\[\]<>\\|~]/gu, ' ').replace(/\s+/g, ' ').trim();
  title = [...title].slice(0, 140).join('') || '新内容';
  return `${update ? '【更新】Joye 更新了' : '【新发布】Joye 发布了'}一篇${p.kind === 'notes' ? '笔记' : '博客'}：${title}\n${p.url}`;
}
export function validMessageId(id: unknown): boolean { return typeof id === 'number' ? Number.isSafeInteger(id) && id !== 0 : typeof id === 'string' && /^-?[1-9]\d*$/.test(id); }
/** A stored ledger, as read back from state.json or D1. Anything off-shape throws: never repair silently. */
export function parseState(s: any): State {
  if (!s || s.version !== 1 || s.group !== CONTENT_GROUP || !Number.isFinite(Date.parse(s.initialized)) || !Number.isFinite(s.lastAttempt) || !s.entries || typeof s.entries !== 'object' || Array.isArray(s.entries) || !Object.keys(s.entries).length) throw Error('state corrupt');
  for (const [key, e] of Object.entries(s.entries) as [string, any][]) {
    if (articleUrl(key) !== key || e.url !== key || typeof e.title !== 'string' || !['blog','notes'].includes(e.kind) || !Number.isFinite(Date.parse(e.published)) || !STATUSES.includes(e.status) || (e.status === 'sent' && !validMessageId(e.messageId)) || (e.modified !== undefined && !Number.isFinite(Date.parse(e.modified)))) throw Error('state corrupt');
  }
  if (s.updates !== undefined && (!s.updates || typeof s.updates !== 'object' || Array.isArray(s.updates))) throw Error('state corrupt');
  for (const [key, e] of Object.entries(s.updates ?? {}) as [string, any][]) {
    if (articleUrl(e.url) !== e.url || key !== updateKey(e.url, e.modified) || typeof e.title !== 'string' || !['blog','notes'].includes(e.kind) || !Number.isFinite(Date.parse(e.published)) || !Number.isFinite(Date.parse(e.modified)) || !STATUSES.includes(e.status) || (e.status === 'sent' && !validMessageId(e.messageId))) throw Error('state corrupt');
  }
  return s;
}
// Read-only: which existing articles carry a newer dateModified than the ledger last saw.
function detectUpdates(state: State, posts: Post[]) {
  const adopt: Post[] = [], advance: Post[] = [], updates: Post[] = [];
  for (const p of posts) {
    const e = state.entries[p.url];
    if (!e || !p.modified) continue;
    // Entries written before update tracking have no baseline version: adopt it silently, never announce history.
    if (e.modified === undefined) { adopt.push(p); continue; }
    if (p.modified <= e.modified) continue;
    // An article not yet announced is covered by its 新发布 message; a held send must not gain a second message.
    if (!['baseline', 'sent'].includes(e.status) || state.updates?.[updateKey(p.url, p.modified)]) advance.push(p);
    else updates.push(p);
  }
  return { adopt, advance, updates, burst: updates.length > MAX_UPDATES_PER_CHECK };
}

/** What one send did. Only `sent` carries the QQ message id; `unknown` is never retried. */
export type SendOutcome = { status: 'sent'; messageId: string | number } | { status: 'failed' } | { status: 'unknown' };
export interface AnnouncementCycle {
  /** The stored ledger, or null before the baseline. Throws when it is corrupt. */
  load(): Promise<State | null>;
  save(state: State): Promise<void>;
  target: number;
  discover?: () => Promise<Post[]>;
  connected?: () => boolean;
  send(text: string, group: number): Promise<SendOutcome>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
export type CycleMode = 'status' | 'preview' | 'check';
export type CycleExecution = { requireBaseline?: boolean; drain?: boolean };

/**
 * One status, preview or check against the ledger. The caller holds the ledger's lock (file lock or D1 lease)
 * and has already checked the target group. `authorized` is asked again before every send.
 */
export async function runAnnouncementCycle(io: AnnouncementCycle, mode: CycleMode, authorized: () => boolean, execution: CycleExecution = {}): Promise<any> {
  const now = io.now ?? Date.now;
  const connected = io.connected ?? (() => true);
  const target = io.target;
  let state = await io.load();
  if (execution.requireBaseline && !state) throw Error('existing baseline required');
  if (mode === 'status') return { initialized: state?.initialized ?? null, entries: state?.entries ?? {}, updates: state?.updates ?? {} };
  let posts: Post[];
  try { posts = await (io.discover ?? discoverPosts)(); } catch { throw Error('source fetch/parse failed; state unchanged'); }
  if (!authorized()) throw Error('session expired');
  const fresh = [...new Map(posts.filter(p => !state?.entries[p.url]).map(p => [p.url, p])).values()];
  if (mode === 'preview') {
    const found = state ? detectUpdates(state, posts) : undefined;
    const updated = found && !found.burst ? found.updates : [];
    return { baselineRequired: !state, candidates: state ? [...fresh.map(p => announcementText(p)), ...updated.map(p => announcementText(p, true))] : [], historicalCount: state ? 0 : posts.length, entries: state?.entries ?? {}, updates: state?.updates ?? {}, updateBurstSuppressed: found?.burst ?? false };
  }
  if (!state) {
    state = { version: 1, group: CONTENT_GROUP, initialized: new Date(now()).toISOString(), lastAttempt: 0, entries: Object.fromEntries(posts.map(p => [p.url, { ...p, modified: p.modified ?? p.published, status: 'baseline' }])), updates: {} };
    await io.save(state); return { initialized: true, baseline: posts.length, sent: 0 };
  }
  const found = detectUpdates(state, posts);
  state.updates ??= {};
  for (const p of fresh) state.entries[p.url] = { ...p, modified: p.modified ?? p.published, status: 'pending' };
  for (const p of [...found.adopt, ...found.advance]) state.entries[p.url].modified = p.modified;
  for (const p of found.updates) {
    state.entries[p.url].modified = p.modified;
    state.updates[updateKey(p.url, p.modified!)] = { url: p.url, title: p.title, kind: p.kind, published: p.published, modified: p.modified!, status: found.burst ? 'baseline' : 'pending' };
  }
  await io.save(state);
  const live = new Set(posts.map(p => p.url));
  const isPending = (e: { status: Status }) => ['pending','failed'].includes(e.status);
  const pending: Job[] = [
    ...Object.values(state.entries).filter(e => live.has(e.url) && isPending(e)).map(entry => ({ entry, update: false, at: entry.published })),
    ...Object.values(state.updates).filter(e => live.has(e.url) && isPending(e)).map(entry => ({ entry, update: true, at: entry.modified })),
  ].sort((a,b) => a.at.localeCompare(b.at) || a.entry.url.localeCompare(b.entry.url) || Number(a.update) - Number(b.update));
  const sleep = io.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let sent = 0; let outcome: string | undefined; let url: string | undefined; let type: 'new' | 'update' | undefined;
  for (const { entry, update } of pending.slice(0, execution.drain ? 50 : 1)) {
    if (!connected()) break;
    const delay = Math.max(0, CONTENT_SEND_INTERVAL - (now() - state.lastAttempt));
    if (delay && !execution.drain) break;
    if (delay) await sleep(delay);
    if (!authorized()) throw Error('session expired');
    if (!connected()) break;
    // Persist `sending` before the send: a crash after this point leaves a held row, never a second message.
    entry.status = 'sending'; state.lastAttempt = now(); await io.save(state);
    let result: SendOutcome;
    try { result = await io.send(announcementText(entry, update), target); } catch { result = { status: 'unknown' }; }
    if (result.status === 'sent' && validMessageId(result.messageId)) { entry.status = 'sent'; entry.messageId = result.messageId; }
    else entry.status = result.status === 'failed' ? 'failed' : 'unknown';
    await io.save(state);
    outcome = entry.status; url = entry.url; type = update ? 'update' : 'new';
    if (entry.status === 'sent') sent++;
    if (entry.status === 'failed') break;
  }
  const ledger = [...Object.values(state.entries), ...Object.values(state.updates)];
  return { sent, outcome, url, type,
    pending: ledger.filter(e => live.has(e.url) && isPending(e)).length,
    held: ledger.filter(e => ['sending','unknown'].includes(e.status)).length };
}

/** Deployment events: at most this many checks, the first right away and then after each delay in EVENT_RETRIES. */
export const MAX_ATTEMPTS = 6;
export const EVENT_RETRIES = [15_000, 45_000, 120_000, 300_000, 600_000];
/** At least this many checks, so a post the CDN serves a few minutes after promotion is still seen. */
const VISIBILITY_CHECKS = 4;
export type EventStep = { status: 'done' | 'retry' | 'error'; reason: string; delayMs: number };
/**
 * What happens to a deployment event after its `attempt`-th check. `result` is undefined when the check threw
 * (source, transport or ledger error, or announcements off).
 */
export function eventStep(attempt: number, result: { pending?: number; held?: number } | undefined): EventStep {
  if (result && !result.pending && attempt >= VISIBILITY_CHECKS) return { status: 'done', reason: result.held ? 'completed_with_qq_hold' : 'visibility_window_complete', delayMs: 0 };
  const reason = !result ? 'source_transport_disabled_or_ledger_error' : result.pending ? 'pending_or_transport_unavailable' : 'visibility_window';
  return attempt >= MAX_ATTEMPTS ? { status: 'error', reason, delayMs: 0 } : { status: 'retry', reason, delayMs: EVENT_RETRIES[attempt - 1] };
}
