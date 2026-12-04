/**
 * #1203: "the site actually has it". For a gap phrase, find published essences, knowledge entries and public Q&A that
 * answer it; a phrase they cover is a retrieval problem (fix search, #1059), not missing content. Each title is judged by
 * bge-m3 cosine against the phrase, the same vectors #1059 uses. Without an embedder it falls back to #1201's
 * all-windows-match heuristic and gives no score. Reads only; titles never leave this function (the result is a source kind
 * and a score).
 */
import type { SqlDb } from "../db/sql.js";
import { normalize, type CoverSource } from "./board.js";
import { cosine, type Embedder } from "./vector.js";

/** A candidate title this close to the phrase counts as covering it. Tuned on staging data, like CLUSTER_THRESHOLD. */
export const COVER_THRESHOLD = 0.78;

/** KNOWLEDGE_GAP_COVER_THRESHOLD (a cosine in (0, 1]) overrides the default; anything else keeps COVER_THRESHOLD. */
export function coverThreshold(raw: unknown): number {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : COVER_THRESHOLD;
}
const POOL_LIMIT = 300;
const MAX_PHRASES = 200;

interface Candidate { source: CoverSource; title: string }

/** Up to three non-overlapping 3-character windows of the phrase (FTS5 trigram needs 3 characters). */
function windows(text: string): string[] {
  const chars = [...normalize(text).replace(/\s/g, "")];
  const out: string[] = [];
  for (let i = 0; i + 3 <= chars.length && out.length < 3; i += Math.max(3, Math.floor(chars.length / 3))) out.push(chars.slice(i, i + 3).join(""));
  return out;
}

const quote = (w: string) => `"${w.replace(/"/g, '""')}"`;

/** No-vector rule (#1201): published entries (featured = essence) and public Q&A in which every window of the phrase matches one row. */
async function lexicalMatch(sql: SqlDb, text: string): Promise<Candidate | null> {
  const ws = windows(text);
  if (ws.length === 0) return null;
  const query = ws.map(quote).join(" AND ");
  try {
    const row = await sql.prepare(
      `SELECT e.featured AS featured FROM entries_fts f JOIN entries e ON e.id = f.entry_id WHERE entries_fts MATCH ? AND e.status = 'published' LIMIT 1`,
    ).bind(query).first<{ featured: number }>();
    if (row) return { source: Number(row.featured) === 1 ? "essence" : "entry", title: "" };
  } catch { /* the entries tables are a different migration; without them only Q&A can cover */ }
  try {
    if (await sql.prepare("SELECT 1 AS hit FROM public_qa_fts WHERE public_qa_fts MATCH ? LIMIT 1").bind(query).first<{ hit: number }>()) return { source: "qa", title: "" };
  } catch { /* public_qa not synced yet */ }
  return null;
}

/**
 * The titles a phrase can be covered by: featured entries first, then other published entries, then public Q&A questions,
 * newest first, at most POOL_LIMIT. This stands in for #1059's vector index; when that lands, ask it instead.
 */
async function sitePool(sql: SqlDb): Promise<Candidate[]> {
  const pool: Candidate[] = [];
  try {
    const entries = await sql.prepare("SELECT title, featured FROM entries WHERE status = 'published' ORDER BY featured DESC, updated_at DESC, id LIMIT ?").bind(POOL_LIMIT).all<{ title: string; featured: number }>();
    for (const r of entries) pool.push({ source: Number(r.featured) === 1 ? "essence" : "entry", title: String(r.title) });
  } catch { /* no entries table */ }
  try {
    const qa = await sql.prepare("SELECT question FROM public_qa ORDER BY asked_on DESC, id LIMIT ?").bind(POOL_LIMIT).all<{ question: string }>();
    for (const r of qa) pool.push({ source: "qa", title: String(r.question) });
  } catch { /* public_qa not synced yet */ }
  return pool.slice(0, POOL_LIMIT);
}

export interface CoverHit { source: CoverSource; /** cosine of the best title; null when decided without vectors */ score: number | null }

/**
 * Per phrase (the most asked MAX_PHRASES), the site content that covers it. With an embedder: the pool's titles are
 * embedded once and a phrase is covered when its best title's cosine reaches `threshold` (COVER_THRESHOLD by default) (a featured entry wins a
 * tie over an entry, an entry over a Q&A). Without one, or when the model fails: the #1201 all-windows-match rule.
 */
export async function findCoverage(sql: SqlDb, phrases: ReadonlyArray<{ text: string; n: number }>, vectors: ReadonlyMap<string, readonly number[]> | undefined, embed: Embedder | null, threshold: number = COVER_THRESHOLD): Promise<Map<string, CoverHit>> {
  const hits = new Map<string, CoverHit>();
  const top = [...phrases].sort((a, b) => b.n - a.n || (a.text < b.text ? -1 : 1)).slice(0, MAX_PHRASES);
  const pool = embed && vectors ? await sitePool(sql) : [];
  const embedded = pool.length > 0 && embed ? await embed(pool.map((c) => c.title)) : null;
  if (embed && vectors && (pool.length === 0 || embedded)) {
    for (const { text } of top) {
      const own = vectors.get(text);
      if (!own) continue;
      let best: CoverHit | null = null;
      pool.forEach((c, i) => {
        const score = cosine(own, embedded![i]);
        if (score >= threshold && (!best || score > (best.score ?? 0) + 1e-9)) best = { source: c.source, score };
      });
      if (best) hits.set(text, best);
    }
    return hits;
  }
  for (const { text } of top) {
    const match = await lexicalMatch(sql, text);
    if (match) hits.set(text, { source: match.source, score: null });
  }
  return hits;
}
