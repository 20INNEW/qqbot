/**
 * D1 persistence, lease and rollback for persona dreaming (#1718). No Node imports.
 */
import type { SqlDb, SqlStatement } from "../db/sql.js";
import { getKvEntry } from "../db/kv-state.js";
import { releaseLease } from "../db/job-leases.js";
import { storeDayOf } from "../dashboard/message-rules.js";
import { DREAM_CAPS, sanitizeDreamText, sanitizePersonaFields, type DreamPersonaFields } from "./sanitize.js";

export const DREAM_LEASE_MS = 15 * 60_000;
const DREAM_PERSONA_NS = "dream_persona";
const DREAM_PERSONA_KEY = "active";
const DREAM_LEASE_JOB = "dream_persona";

export interface StoredDreamPersona extends DreamPersonaFields {
  version: number;
  lastDay: string | null;
  updatedAt: string;
}

export interface DreamTakeRow {
  id: string;
  topic: string;
  stance: string;
  confidence: "established" | "recent";
  status: "active" | "superseded" | "expired" | "withdrawn";
  superseded_by: string | null;
  observed_at: string;
  expires_at: string | null;
  locked: number;
  source_kind: "chat" | "blog" | "correction" | "bootstrap";
  created_at: string;
  updated_at: string;
}

export type DreamTakeOp =
  | {
      op: "add";
      topic: string;
      stance: string;
      confidence?: "established" | "recent";
      expiresAt?: string | null;
      sourceKind?: "chat" | "blog" | "correction" | "bootstrap";
    }
  | {
      op: "supersede";
      targetId: string;
      topic: string;
      stance: string;
      confidence?: "established" | "recent";
      expiresAt?: string | null;
      sourceKind?: "chat" | "blog" | "correction" | "bootstrap";
    }
  | {
      op: "expire";
      targetId: string;
    };

export interface DreamRunInput {
  kind: "nightly" | "weekly" | "bootstrap" | "manual";
  day: string;
  episodes: number;
  inputChars: number;
  model: string;
  persona?: Partial<DreamPersonaFields> | null;
  takes: readonly DreamTakeOp[];
  consolidatedCorrectionIds: readonly string[];
  summary: string;
  now: number;
  /** Optional lease owner: when provided, persona writes require an active `job_leases` row for `dream_persona`. */
  leaseOwner?: string;
  /** One id for every pass of a cycle (the lease owner in `runDreamCycle`). */
  cycleId?: string;
  /** Inclusive first store day read; `day` is the last. */
  fromDay?: string;
}

export interface DreamApplyCounts {
  added: number;
  superseded: number;
  expired: number;
  correctionsCleared: number;
  personaUpdated: boolean;
}

/** A dream_runs row that wrote the active persona (a dream pass or a rollback), without the persona text. */
export interface DreamPersonaVersionMeta {
  run_id: number;
  at: string;
  kind: DreamRunInput["kind"];
  /** The dream_runs id whose persona a rollback restored; null for a dream pass. */
  restored_from: number | null;
  cycle_id: string | null;
  from_day: string | null;
  day: string;
  model: string;
  summary: string;
  persona_chars: number;
}

/** One dream_runs row with the persona before it and the one it wrote (null when it did not change it). */
export interface DreamRunPersonas extends Omit<DreamPersonaVersionMeta, "persona_chars"> {
  persona_updated: number;
  before: DreamPersonaFields | null;
  after: DreamPersonaFields | null;
  /** The group_corrections rows this run absorbed and deleted. */
  clearedCorrections: { id: string; t: string; text: string }[];
  /** Takes this run wrote, and takes it superseded or expired (ids only). */
  takesAdded: string[];
  takesEnded: string[];
}

/** The dream_runs row this batch inserted: AUTOINCREMENT ids only grow and a D1 batch is one transaction. */
const THIS_RUN_ID = "(SELECT max(id) FROM dream_runs)";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function newTakeId(topic: string, stance: string, nowIso: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${nowIso}\n${topic}\n${stance}`));
  return "dt_" + [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function validIsoOrNull(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Read the active dream_persona row from kv_state, or undefined if absent. */
export async function readDreamPersona(sql: SqlDb): Promise<StoredDreamPersona | undefined> {
  try {
    const row = await getKvEntry(sql, DREAM_PERSONA_NS, DREAM_PERSONA_KEY);
    if (!row) return undefined;
    const parsed = JSON.parse(row.value) as {
      mindset?: unknown;
      focus?: unknown;
      voice_samples?: unknown;
      version?: unknown;
      last_day?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return undefined;
    return {
      mindset: typeof parsed.mindset === "string" ? parsed.mindset : "",
      focus: typeof parsed.focus === "string" ? parsed.focus : "",
      voiceSamples: typeof parsed.voice_samples === "string" ? parsed.voice_samples : "",
      version: Number(parsed.version ?? 0),
      lastDay: typeof parsed.last_day === "string" ? parsed.last_day : null,
      updatedAt: row.updated_at,
    };
  } catch {
    return undefined;
  }
}

/** Active, non-expired dream_takes ordered newest first (uses dream_takes_active index). */
export async function listActiveDreamTakes(sql: SqlDb, nowIso = new Date().toISOString()): Promise<DreamTakeRow[]> {
  try {
    const rows = await sql
      .prepare("SELECT * FROM dream_takes INDEXED BY dream_takes_active WHERE status = 'active' ORDER BY observed_at DESC LIMIT 300")
      .all<DreamTakeRow>();
    return rows.filter((r) => !r.expires_at || r.expires_at > nowIso);
  } catch {
    return [];
  }
}

export async function acquireDreamLease(sql: SqlDb, owner: string, now: number): Promise<boolean> {
  const iso = new Date(now).toISOString();
  const res = await sql
    .prepare(
      `INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at)
       VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(job_name) DO UPDATE SET
         owner = excluded.owner,
         lease_until = excluded.lease_until,
         updated_at = excluded.updated_at
       WHERE job_leases.owner = excluded.owner OR job_leases.lease_until <= ?`,
    )
    .bind(DREAM_LEASE_JOB, owner, now + DREAM_LEASE_MS, iso, now)
    .run();
  return res.changes === 1;
}

export async function releaseDreamLease(sql: SqlDb, owner: string): Promise<void> {
  await releaseLease(sql, { jobName: DREAM_LEASE_JOB, owner });
}

/** Apply one dreaming run atomically in D1, preserving before_persona for one-step rollback and honoring locked rows. */
export async function applyDreamRun(sql: SqlDb, input: DreamRunInput): Promise<DreamApplyCounts> {
  const nowIso = new Date(input.now).toISOString();
  const current = await readDreamPersona(sql);
  const active = await listActiveDreamTakes(sql, nowIso);
  const byId = new Map(active.map((t) => [t.id, t]));

  const model = input.model.slice(0, 120);
  const cycleId = input.cycleId ? input.cycleId.slice(0, 80) : null;
  const fromDay = input.fromDay && DAY.test(input.fromDay) ? input.fromDay : null;

  // Takes whose expires_at has passed end in this run, so ended_by_run says when they left the active set.
  const statements: SqlStatement[] = [
    sql.prepare(`UPDATE dream_takes SET status = 'expired', updated_at = ?, ended_by_run = ${THIS_RUN_ID} WHERE status = 'active' AND locked = 0 AND expires_at IS NOT NULL AND expires_at <= ?`)
      .bind(nowIso, nowIso),
  ];
  let added = 0;
  let superseded = 0;
  let expired = 0;

  for (const op of input.takes) {
    if (op.op === "expire") {
      const target = byId.get(op.targetId);
      if (!target || target.locked === 1) continue;
      statements.push(
        sql.prepare(`UPDATE dream_takes SET status = 'expired', updated_at = ?, ended_by_run = ${THIS_RUN_ID} WHERE id = ? AND status = 'active' AND locked = 0`)
          .bind(nowIso, target.id),
      );
      expired++;
      continue;
    }

    const topic = sanitizeDreamText(op.topic, DREAM_CAPS.topicMax);
    const stance = sanitizeDreamText(op.stance, DREAM_CAPS.stanceMax);
    if (!topic || !stance) continue;
    const confidence = op.confidence === "recent" ? "recent" : "established";
    const expiresAt = validIsoOrNull(op.expiresAt);
    const sourceKind = op.sourceKind && ["chat", "blog", "correction", "bootstrap"].includes(op.sourceKind)
      ? op.sourceKind
      : input.kind === "bootstrap" ? "bootstrap" : "chat";
    const id = await newTakeId(topic, stance, nowIso);

    if (op.op === "supersede") {
      const target = byId.get(op.targetId);
      if (target && target.locked === 1) continue;
      statements.push(
        sql.prepare(
          `INSERT OR IGNORE INTO dream_takes (id, topic, stance, confidence, status, superseded_by, observed_at, expires_at, locked, source_kind, created_at, updated_at, run_id)
           VALUES (?, ?, ?, ?, 'active', NULL, ?, ?, 0, ?, ?, ?, ${THIS_RUN_ID})`,
        ).bind(id, topic, stance, confidence, nowIso, expiresAt, sourceKind, nowIso, nowIso),
      );
      if (target) {
        statements.push(
          sql.prepare(`UPDATE dream_takes SET status = 'superseded', superseded_by = ?, updated_at = ?, ended_by_run = ${THIS_RUN_ID} WHERE id = ? AND status = 'active' AND locked = 0`)
            .bind(id, nowIso, target.id),
        );
        superseded++;
      }
      added++;
    } else if (op.op === "add") {
      statements.push(
        sql.prepare(
          `INSERT OR IGNORE INTO dream_takes (id, topic, stance, confidence, status, superseded_by, observed_at, expires_at, locked, source_kind, created_at, updated_at, run_id)
           VALUES (?, ?, ?, ?, 'active', NULL, ?, ?, 0, ?, ?, ?, ${THIS_RUN_ID})`,
        ).bind(id, topic, stance, confidence, nowIso, expiresAt, sourceKind, nowIso, nowIso),
      );
      added++;
    }
  }

  let personaUpdated = false;
  let afterSnapshot: string | null = null;
  const beforeSnapshot = current
    ? JSON.stringify({ mindset: current.mindset, focus: current.focus, voiceSamples: current.voiceSamples, version: current.version, lastDay: current.lastDay })
    : null;

  const leaseGuard = input.leaseOwner
    ? " WHERE EXISTS (SELECT 1 FROM job_leases WHERE job_name = 'dream_persona' AND owner = ? AND lease_until > ?)"
    : " WHERE 1 = 1";
  const leaseParams = input.leaseOwner ? [input.leaseOwner, input.now] : [];

  if (input.persona) {
    const cleaned = sanitizePersonaFields({
      mindset: input.persona.mindset || current?.mindset || "",
      focus: input.persona.focus || current?.focus || "",
      voiceSamples: input.persona.voiceSamples || current?.voiceSamples || "",
    });
    if (
      cleaned.mindset !== (current?.mindset ?? "") ||
      cleaned.focus !== (current?.focus ?? "") ||
      cleaned.voiceSamples !== (current?.voiceSamples ?? "")
    ) {
      personaUpdated = true;
      afterSnapshot = JSON.stringify({ mindset: cleaned.mindset, focus: cleaned.focus, voiceSamples: cleaned.voiceSamples });
      statements.push(
        sql.prepare(
          `INSERT INTO kv_state (namespace, key, value, updated_at)
           SELECT ?, ?, json_object('mindset', ?, 'focus', ?, 'voice_samples', ?, 'version', 1, 'last_day', ?), ?${leaseGuard}
           ON CONFLICT(namespace, key) DO UPDATE SET
             value = json_object(
               'mindset', json_extract(excluded.value, '$.mindset'),
               'focus', json_extract(excluded.value, '$.focus'),
               'voice_samples', json_extract(excluded.value, '$.voice_samples'),
               'version', COALESCE(CAST(json_extract(kv_state.value, '$.version') AS INTEGER), 0) + 1,
               'last_day', COALESCE(json_extract(excluded.value, '$.last_day'), json_extract(kv_state.value, '$.last_day'))
             ),
             updated_at = excluded.updated_at`,
        ).bind(DREAM_PERSONA_NS, DREAM_PERSONA_KEY, cleaned.mindset, cleaned.focus, cleaned.voiceSamples, input.day, nowIso, ...leaseParams),
      );
    } else if (input.kind === "nightly") {
      statements.push(
        sql.prepare(
          `INSERT INTO kv_state (namespace, key, value, updated_at)
           SELECT ?, ?, json_object('mindset', '', 'focus', '', 'voice_samples', '', 'version', 0, 'last_day', ?), ?${leaseGuard}
           ON CONFLICT(namespace, key) DO UPDATE SET
             value = json_set(kv_state.value, '$.last_day', json_extract(excluded.value, '$.last_day')),
             updated_at = excluded.updated_at`,
        ).bind(DREAM_PERSONA_NS, DREAM_PERSONA_KEY, input.day, nowIso, ...leaseParams),
      );
    }
  } else if (input.kind === "nightly") {
    statements.push(
      sql.prepare(
        `INSERT INTO kv_state (namespace, key, value, updated_at)
         SELECT ?, ?, json_object('mindset', '', 'focus', '', 'voice_samples', '', 'version', 0, 'last_day', ?), ?${leaseGuard}
         ON CONFLICT(namespace, key) DO UPDATE SET
           value = json_set(kv_state.value, '$.last_day', json_extract(excluded.value, '$.last_day')),
           updated_at = excluded.updated_at`,
      ).bind(DREAM_PERSONA_NS, DREAM_PERSONA_KEY, input.day, nowIso, ...leaseParams),
    );
  }

  let correctionsCleared = 0;
  const clearedIds: string[] = [];
  for (const cid of input.consolidatedCorrectionIds) {
    if (!/^[0-9a-f]{32}$/.test(cid)) continue;
    statements.push(sql.prepare("DELETE FROM group_corrections WHERE id = ? AND kind = 'rule'").bind(cid));
    clearedIds.push(cid);
    correctionsCleared++;
  }
  // Read inside the batch before the DELETEs above run, so the absorbed corrections stay with the run that removed them.
  const clearedExpr = clearedIds.length
    ? "(SELECT json_group_array(json_object('id', id, 't', t, 'text', text)) FROM group_corrections WHERE kind = 'rule' AND id IN (SELECT value FROM json_each(?)))"
    : "?";
  const clearedParam = clearedIds.length ? JSON.stringify(clearedIds) : null;

  const summary = sanitizeDreamText(input.summary, DREAM_CAPS.summaryMax);
  // First in the batch, so THIS_RUN_ID in the take rows names this run. after_persona and persona_updated use the
  // kv write's lease guard: a run whose lease was lost records that it changed nothing.
  const leaseHeld = input.leaseOwner
    ? "EXISTS (SELECT 1 FROM job_leases WHERE job_name = 'dream_persona' AND owner = ? AND lease_until > ?)"
    : "1";
  statements.unshift(
    sql.prepare(
      `INSERT INTO dream_runs (at, kind, day, episodes, input_chars, added, superseded, expired, corrections_cleared, persona_updated, model, before_persona, summary, after_persona, cycle_id, from_day, cleared_corrections)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ${leaseHeld} THEN ? ELSE 0 END, ?, ?, ?, CASE WHEN ${leaseHeld} THEN ? END, ?, ?, ${clearedExpr}`,
    ).bind(
      nowIso,
      input.kind,
      input.day,
      input.episodes,
      input.inputChars,
      added,
      superseded,
      expired,
      correctionsCleared,
      ...leaseParams,
      personaUpdated ? 1 : 0,
      model,
      beforeSnapshot,
      summary,
      ...leaseParams,
      afterSnapshot,
      cycleId,
      fromDay,
      clearedParam,
    ),
  );

  await sql.batch(statements);
  return { added, superseded, expired, correctionsCleared, personaUpdated };
}

export interface DreamRollbackTarget {
  /** Restore the persona this dream_runs row replaced (its `before_persona`). */
  runId?: number;
  /** Restore the persona this dream_runs row wrote (its `after_persona`). Wins over `runId`. */
  versionId?: number;
}

function parsePersonaJson(raw: string | null): DreamPersonaFields | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<DreamPersonaFields>;
    return { mindset: String(p.mindset ?? ""), focus: String(p.focus ?? ""), voiceSamples: String(p.voiceSamples ?? "") };
  } catch {
    return null;
  }
}

/**
 * Restore `dream_persona` from a run's `after_persona` (`versionId`), its `before_persona` (`runId`), or (neither given)
 * the `before_persona` of the latest dream pass that changed it. The rollback appends its own dream_runs row with
 * `restored_from`, so the version it replaces stays in the history.
 */
export async function rollbackDreamPersona(
  sql: SqlDb,
  target: DreamRollbackTarget = {},
  now = Date.now(),
): Promise<{ ok: boolean; restoredFromRun?: number; runId?: number }> {
  const row = target.versionId !== undefined
    ? await sql.prepare("SELECT id, after_persona AS persona FROM dream_runs WHERE id = ?").bind(target.versionId).first<{ id: number; persona: string | null }>()
    : target.runId !== undefined
      ? await sql.prepare("SELECT id, before_persona AS persona FROM dream_runs WHERE id = ?").bind(target.runId).first<{ id: number; persona: string | null }>()
      // Rollback rows are skipped, so repeating the default rollback restores the same version instead of undoing it.
      : await sql.prepare("SELECT id, before_persona AS persona FROM dream_runs INDEXED BY dream_runs_at WHERE persona_updated = 1 AND before_persona IS NOT NULL AND restored_from IS NULL ORDER BY at DESC LIMIT 1").first<{ id: number; persona: string | null }>();
  const parsed = parsePersonaJson(row?.persona ?? null);
  if (!row || !parsed) return { ok: false };
  const cleaned = sanitizePersonaFields(parsed);
  const current = await readDreamPersona(sql);
  const nowIso = new Date(now).toISOString();
  const before = current
    ? JSON.stringify({ mindset: current.mindset, focus: current.focus, voiceSamples: current.voiceSamples, version: current.version, lastDay: current.lastDay })
    : null;
  const after = JSON.stringify({ mindset: cleaned.mindset, focus: cleaned.focus, voiceSamples: cleaned.voiceSamples });
  const which = target.versionId !== undefined ? "写入的版本" : "之前的版本";
  await sql.batch([
    sql
      .prepare(
        `INSERT INTO kv_state (namespace, key, value, updated_at)
         VALUES (?, ?, json_object('mindset', ?, 'focus', ?, 'voice_samples', ?, 'version', 1, 'last_day', NULL), ?)
         ON CONFLICT(namespace, key) DO UPDATE SET
           value = json_object(
             'mindset', json_extract(excluded.value, '$.mindset'),
             'focus', json_extract(excluded.value, '$.focus'),
             'voice_samples', json_extract(excluded.value, '$.voice_samples'),
             'version', COALESCE(CAST(json_extract(kv_state.value, '$.version') AS INTEGER), 0) + 1,
             'last_day', json_extract(kv_state.value, '$.last_day')
           ),
           updated_at = excluded.updated_at`,
      )
      .bind(DREAM_PERSONA_NS, DREAM_PERSONA_KEY, cleaned.mindset, cleaned.focus, cleaned.voiceSamples, nowIso),
    // kind 'manual' with restored_from set: 0087's CHECK has no 'rollback' kind and rebuilding the table is not worth it.
    sql
      .prepare(
        `INSERT INTO dream_runs (at, kind, day, persona_updated, model, before_persona, summary, after_persona, restored_from)
         VALUES (?, 'manual', ?, 1, 'rollback', ?, ?, ?, ?)`,
      )
      .bind(nowIso, storeDayOf(nowIso), before, `回滚到 dream_runs #${row.id} ${which}`, after, row.id),
  ]);
  const latest = await sql.prepare("SELECT max(id) AS id FROM dream_runs").first<{ id: number | null }>();
  return { ok: true, restoredFromRun: row.id, ...(latest?.id != null ? { runId: latest.id } : {}) };
}

export const DREAM_VERSIONS_PAGE_MAX = 100;

/**
 * Persona versions newest first, without their text: every dream_runs row that wrote one (after 0102).
 * Versions from before 0102 are the `before_persona` of the runs that replaced them; read them with `readDreamRunPersonas`.
 */
export async function listDreamPersonaVersions(
  sql: SqlDb,
  options: { limit?: number; beforeId?: number } = {},
): Promise<DreamPersonaVersionMeta[]> {
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 20)), DREAM_VERSIONS_PAGE_MAX);
  const beforeId = options.beforeId !== undefined && Number.isSafeInteger(options.beforeId) ? options.beforeId : Number.MAX_SAFE_INTEGER;
  return sql
    .prepare(
      `SELECT id AS run_id, at, kind, restored_from, cycle_id, from_day, day, model, summary, length(after_persona) AS persona_chars
       FROM dream_runs WHERE after_persona IS NOT NULL AND id < ? ORDER BY id DESC LIMIT ?`,
    )
    .bind(beforeId, limit)
    .all<DreamPersonaVersionMeta>();
}

/** One dream_runs row: the persona before it and the one it wrote, the corrections it absorbed and the takes it touched. */
export async function readDreamRunPersonas(sql: SqlDb, runId: number): Promise<DreamRunPersonas | undefined> {
  const row = await sql
    .prepare(
      `SELECT id AS run_id, at, kind, restored_from, cycle_id, from_day, day, model, summary, persona_updated, before_persona, after_persona, cleared_corrections
       FROM dream_runs WHERE id = ?`,
    )
    .bind(runId)
    .first<Omit<DreamRunPersonas, "before" | "after" | "clearedCorrections" | "takesAdded" | "takesEnded"> & { before_persona: string | null; after_persona: string | null; cleared_corrections: string | null }>();
  if (!row) return undefined;
  const { before_persona, after_persona, cleared_corrections, ...meta } = row;
  let clearedCorrections: DreamRunPersonas["clearedCorrections"] = [];
  try { clearedCorrections = cleared_corrections ? JSON.parse(cleared_corrections) : []; } catch { /* keep [] */ }
  const takes = await sql
    .prepare("SELECT id, run_id, ended_by_run FROM dream_takes WHERE run_id = ? UNION SELECT id, run_id, ended_by_run FROM dream_takes WHERE ended_by_run = ? ORDER BY id")
    .bind(runId, runId)
    .all<{ id: string; run_id: number | null; ended_by_run: number | null }>();
  return {
    ...meta,
    before: parsePersonaJson(before_persona),
    after: parsePersonaJson(after_persona),
    clearedCorrections,
    takesAdded: takes.filter((t) => t.run_id === runId).map((t) => t.id),
    takesEnded: takes.filter((t) => t.ended_by_run === runId).map((t) => t.id),
  };
}
