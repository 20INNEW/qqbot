// #1186: local /mcp for client checks and the search read-cost measurement.
// Synthetic data only, wrangler's local workerd and D1, no account, no remote resources. Not run in CI.
//   node scripts/mcp-local.mjs serve     seed, run wrangler dev, print the URL; Ctrl-C to stop. Prints each
//                                        client's self-reported clientInfo.name to this terminal only (never stored).
//   node scripts/mcp-local.mjs measure   seed, run wrangler dev, compare GET /api/public/search with MCP search.
//                                        Every request must succeed, MCP ones with result.isError false; otherwise it
//                                        prints the failed requests and exits 1 without a cost report (#1530).
//   --fault no-hash-key                  run without MCP_CLIENT_HASH_KEY: every MCP search is HTTP 200 with isError and
//                                        `unavailable`, the failure measure must report (mcp-synthetic.mjs FAULTS).
// Both wrap env.DB in a counter (in the temp entry below, not in the deployed Worker) and report per request:
// D1 statements, rows read (D1's meta.rows_read), latency and response bytes. Statements on rate_counters
// (or legacy mcp_quota_daily / mcp_usage_daily) and the mcp_oauth_* token lookup are counted apart from content reads.
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WRANGLER, root, startLocalWorker } from './local-workerd.mjs';
import { FAULTS, accountSeed, accountVars, toolCallFailure } from './mcp-synthetic.mjs';

const usage = `usage: node scripts/mcp-local.mjs serve|measure [--fault ${Object.keys(FAULTS).join('|')}]`;
let mode, fault;
try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { fault: { type: 'string' } } });
  [mode] = positionals;
  fault = values.fault;
  if ((mode !== 'serve' && mode !== 'measure') || positionals.length !== 1) throw new Error(usage);
  accountVars(fault);
} catch (error) {
  console.error(error.message === usage ? usage : `${error.message}\n${usage}`);
  process.exit(2);
}
const MODERN = '2026-07-28';
// #1297: /mcp has no anonymous tier; the seed holds one synthetic account with an OAuth access token
// (mcp-synthetic.mjs). `serve` prints it so a real client can send it as a Bearer token.
const TOKEN = 'jjo_synthetic-local-token';
const VERSIONS = '2026-07-28,2025-11-25,2025-06-18,2025-03-26';

// ---- synthetic data: sizes are written into the measurement output ----
const SIZE = { qa: 1000, entries: 200, interviews: 50, reports: 30, topics: 5 };
const WORDS = ['缓存', '评测', '工具调用', '记忆', '检索', '提示词', '上下文', '多智能体', '部署', '成本'];
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const hex = (n, len = 24) => n.toString(16).padStart(len, '0');
function seedSql() {
  const out = [
    "INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('projection', 'public_enabled', '1', '2026-10-01T00:00:00.000Z');",
    ...accountSeed({ userId: 'mcp-local-user', email: 'local@example.org', clientId: 'mcp-local', grantId: 'mcp-local-grant', token: TOKEN }),
  ];
  for (let t = 0; t < SIZE.topics; t++) {
    out.push(`INSERT INTO topic_nodes(id, name, intro, parent_id, position, created_at, updated_at) VALUES ('topic-${t}', ${q(`${WORDS[t]}专题`)}, ${q(`关于${WORDS[t]}`)}, NULL, ${t}, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');`);
    out.push(`INSERT INTO topic_nodes(id, name, intro, parent_id, position, created_at, updated_at) VALUES ('topic-${t}-s0', '入门', '', 'topic-${t}', 0, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');`);
    out.push(`INSERT INTO topic_nodes(id, name, intro, parent_id, position, created_at, updated_at) VALUES ('topic-${t}-s1', '进阶', '', 'topic-${t}', 1, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');`);
  }
  for (let i = 0; i < SIZE.qa; i++) {
    const w = WORDS[i % WORDS.length], w2 = WORDS[(i * 7 + 3) % WORDS.length];
    const qid = hex(2 * i + 1), aid = hex(2 * i + 2);
    const t = new Date(Date.UTC(2026, 8, 1) + i * 3_600_000).toISOString();
    out.push(`INSERT INTO public_messages(id, t, role, speaker, text) VALUES (${q(qid)}, ${q(t)}, 'user', ${q(`群友${(i % 40) + 1}`)}, ${q(`${w}和${w2}怎么取舍？第 ${i} 个问题`)});`);
    out.push(`INSERT INTO public_messages(id, t, role, speaker, text) VALUES (${q(aid)}, ${q(t)}, 'bot', 'bot', ${q(`先看${w}的读写比例，再决定${w2}。回答 ${i}`)});`);
    out.push(`INSERT INTO public_turns(question_id, answer_id, linked_by, context_ids) VALUES (${q(qid)}, ${q(aid)}, 'recorded', '[]');`);
    out.push(`INSERT INTO dashboard_messages(id, t, role, speaker, text, group_id, qa_code) VALUES (${q(qid)}, ${q(t)}, 'user', ${q(`群友${(i % 40) + 1}`)}, ${q(`${w}和${w2}怎么取舍？第 ${i} 个问题`)}, 1, ${q(hex(i + 1, 8))});`);
  }
  for (let i = 0; i < SIZE.entries; i++) {
    const w = WORDS[i % WORDS.length];
    const id = `entry-${i}`;
    out.push(`INSERT INTO entries(id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at) VALUES (${q(id)}, ${q(`${w}的第 ${i} 条经验`)}, ${q(`${w}要先测量再优化，结论 ${i}`)}, ${q(JSON.stringify([`${w}要点一`, '要点二']))}, 'method', NULL, ${q(`topic-${i % SIZE.topics}`)}, ${i % 2}, '2026-10-01', 0, 'published', 1, '2026-10-01T00:00:00.000Z', ${q(new Date(Date.UTC(2026, 9, 1) + i * 3_600_000).toISOString())});`);
    out.push(`INSERT INTO entry_sources(entry_id, source_id) VALUES (${q(id)}, ${q(hex(2 * i + 1))});`);
    out.push(`INSERT INTO entry_revisions(entry_id, at, summary) VALUES (${q(id)}, '2026-10-01T00:00:00.000Z', '初稿');`);
  }
  for (let i = 0; i < SIZE.interviews; i++) {
    const id = `${hex(i, 8)}-2222-4333-8444-${hex(i, 12)}`;
    const t = new Date(Date.UTC(2026, 9, 1) + i * 3_600_000).toISOString();
    const body = { id, title: `某公司一面 ${i}`, company: '某公司', role: 'Agent 工程师', round: '一面', date: '2026-10', questions: [`讲讲${WORDS[i % WORDS.length]}`], reverseQuestions: [], experience: ['多准备例子'], publishedAt: t };
    out.push(`INSERT INTO interview_submissions(id, request, scope, owner, raw, state, reason, created, public) VALUES (${q(id)}, ${q(`req-${i}`)}, 'public', 1, '{}', 'published', '', ${Date.parse(t)}, ${q(JSON.stringify(body))});`);
  }
  for (let i = 0; i < SIZE.reports; i++) {
    const id = hex(i + 1, 64);
    const date = new Date(Date.UTC(2026, 9, 1) - i * 86_400_000).toISOString().slice(0, 10);
    out.push(`INSERT INTO public_reports(id, kind, date, body) VALUES (${q(id)}, 'daily', ${q(date)}, ${q(JSON.stringify({ id, kind: 'daily', date, content: `今天讨论了${WORDS[i % WORDS.length]}。`, generatedSummary: true, sourceIds: [hex(1)] }))});`);
  }
  return out.join('\n');
}

// ---- temp entry: the real Worker with a counting env.DB ----
const ENTRY = `import worker from ${JSON.stringify(path.join(root, 'worker/index.js'))};
const MEASURE = ${JSON.stringify(mode === 'measure')};
// One wrapper per D1 binding for the isolate's life: the site's projection cache is keyed by that object
// (d1-batch.js sqlOf), so a new wrapper per request would turn every warm request cold. Counters reset per request.
let current;
const wrappers = new WeakMap();
function tally(sql, meta) {
  const s = current;
  const bucket = /\brate_counters\b|mcp_(quota|usage)_daily|mcp_oauth_/.test(sql) ? s.mcp : s.content;
  bucket.statements += 1;
  if (meta && Number.isFinite(meta.rows_read)) bucket.rowsRead += meta.rows_read; else s.rowsReadMissing = true;
}
function wrapDb(db) {
  const stmt = (st, sql) => ({
    _st: st, _sql: sql,
    bind: (...args) => stmt(st.bind(...args), sql),
    async all() { const r = await st.all(); tally(sql, r.meta); return r; },
    async run() { const r = await st.run(); tally(sql, r.meta); return r; },
    async first(col) { const r = await st.all(); tally(sql, r.meta); const row = r.results[0] ?? null; return col === undefined ? row : row ? row[col] : null; },
    async raw(opts) { const r = await st.all(); tally(sql, r.meta); const rows = r.results.map((o) => Object.values(o)); return opts?.columnNames ? [Object.keys(r.results[0] ?? {}), ...rows] : rows; },
  });
  return {
    prepare: (sql) => stmt(db.prepare(sql), sql),
    async batch(list) { const rs = await db.batch(list.map((x) => x._st)); rs.forEach((r, i) => tally(list[i]._sql, r.meta)); return rs; },
    exec: (sql) => { current.content.statements += 1; return db.exec(sql); },
    withSession: undefined,
  };
}
export default {
  async fetch(request, env, ctx) {
    if (!MEASURE && request.method === 'POST' && new URL(request.url).pathname === '/mcp') {
      try {
        const body = await request.clone().json();
        const info = body?.params?._meta?.['io.modelcontextprotocol/clientInfo'] ?? body?.params?.clientInfo;
        console.log('[mcp-local] ' + body?.method + ' from clientInfo.name=' + JSON.stringify(info?.name ?? null) + ' protocol=' + (request.headers.get('mcp-protocol-version') ?? body?.params?.protocolVersion ?? '-'));
      } catch {}
    }
    const s = { content: { statements: 0, rowsRead: 0 }, mcp: { statements: 0, rowsRead: 0 }, rowsReadMissing: false };
    current = s;
    if (!wrappers.has(env.DB)) wrappers.set(env.DB, wrapDb(env.DB));
    const waits = [];
    const res = await worker.fetch(request, { ...env, DB: wrappers.get(env.DB) }, { ...ctx, waitUntil: (p) => { waits.push(p); ctx.waitUntil(p); } });
    // Measurement: wait for the usage write so it is counted; the latency then includes it.
    if (MEASURE) await Promise.allSettled(waits);
    const headers = new Headers(res.headers);
    headers.set('x-mcp-local-measure', JSON.stringify(s));
    return new Response(res.body, { status: res.status, headers });
  },
};
`;

const worker = await startLocalWorker({
  name: 'mcp-local', entry: ENTRY, seed: seedSql(), port: Number(process.env.MCP_LOCAL_PORT) || undefined,
  vars: {
    ALLOWED_HOSTS: '127.0.0.1,localhost', MCP_ENABLED: '1', MCP_TRIAL_VERSIONS: VERSIONS,
    ...accountVars(fault),
  },
  // A high local limit so repeated measurement calls are not refused; production is 20 per minute.
  minuteLimit: 1000,
  onStdout: (text) => { if (mode === 'serve') for (const line of text.split('\n')) if (line.includes('[mcp-local]')) console.log(line.trim()); },
});
const base = worker.base;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => worker.stop().then(() => process.exit(0)));

async function timed(send) {
  const started = performance.now();
  const res = await send();
  const body = await res.arrayBuffer();
  return { ms: performance.now() - started, bytes: body.byteLength, status: res.status, stats: JSON.parse(res.headers.get('x-mcp-local-measure') ?? '{}'), body };
}
const website = (query) => timed(() => fetch(`${base}/api/public/search?q=${encodeURIComponent(query)}&pageSize=10`, { headers: { accept: 'application/json' } }));
const mcp = (query) => timed(() => fetch(`${base}/mcp`, {
  method: 'POST',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': 'search' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query }, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} } } }),
}));

// #1530: why a measured request does not count, or null. The cost of a failed search is not the cost of a search.
function failureOf(kind, res) {
  if (kind === 'website') return res.status === 200 ? null : `HTTP ${res.status}`;
  let body;
  try { body = JSON.parse(new TextDecoder().decode(res.body)); } catch { return `HTTP ${res.status}, body is not JSON`; }
  return toolCallFailure(res.status, body);
}

async function measure() {
  const RUNS = 8;
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const rows = [];
  const failures = [];
  for (const query of ['缓存', '工具调用 记忆']) {
    for (const [kind, run] of [['website', website], ['mcp', mcp]]) {
      const runs = [];
      for (let i = 0; i <= RUNS; i++) runs.push(await run(query));
      const failed = runs.map((res, i) => ({ query, kind, run: i === 0 ? 'cold' : `warm ${i}`, failure: failureOf(kind, res), body: res.body }))
        .filter((x) => x.failure);
      for (const { body, ...x } of failed) failures.push({ ...x, body: new TextDecoder().decode(body).slice(0, 300) });
      if (failed.length) continue;
      const [cold, ...warm] = runs;
      const w = warm.at(-1).stats;
      rows.push({
        query, kind,
        coldStatements: cold.stats.content.statements + cold.stats.mcp.statements,
        coldRowsRead: cold.stats.content.rowsRead + cold.stats.mcp.rowsRead,
        warmContentStatements: w.content.statements, warmContentRowsRead: w.content.rowsRead,
        warmQuotaUsageStatements: w.mcp.statements, warmQuotaUsageRowsRead: w.mcp.rowsRead,
        medianMs: Math.round(median(warm.map((x) => x.ms)) * 10) / 10,
        bytes: warm.at(-1).bytes,
        rowsReadReported: !w.rowsReadMissing,
      });
    }
  }
  if (failures.length) {
    console.error(JSON.stringify({ ok: false, fault: fault ?? null, failures }, null, 2));
    console.error(`mcp-local measure: ${failures.length} request(s) failed; no cost report`);
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify({ when: new Date().toISOString(), runtime: `${WRANGLER} local workerd + local D1, node ${process.version}, ${os.platform()} ${os.arch()}`, data: SIZE, runsPerCell: RUNS, rows }, null, 2));
}

if (mode === 'serve') {
  console.log(`mcp-local ready: ${base}/mcp  (synthetic data: ${JSON.stringify(SIZE)}; versions ${VERSIONS})`);
  console.log(`Authorization: Bearer ${TOKEN}  (synthetic local token)`);
} else {
  try { await measure(); } finally { await worker.stop(); }
}
