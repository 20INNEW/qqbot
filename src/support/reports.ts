import crypto from 'node:crypto';
import type { AccountDb } from '../accounts/account-db.js';

/**
 * Reader-submitted support reports (#537). The description and attachment metadata stay in the
 * account database and are not copied to a GitHub issue. This process does not read or write
 * attachment bytes: the gateway Worker does that through its R2 binding (`SUPPORT_BUCKET`),
 * checks the short-lived signature, and asks here only whether the viewer is the owner or an
 * admin. Object keys are random and carry no account or file name. Only a signed-in reader can
 * file one.
 *
 * No filesystem and no `node:sqlite`: the same statements run through the account SQL endpoint.
 */

export const MAX_DESCRIPTION = 2000;
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const DAILY_CAP = 20;
export const LINK_TTL_MS = 10 * 60 * 1000;
const SIGN_PURPOSE = 'support-attachment';

export const ATTACHMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];

export interface SupportSigner { keyedHash(purpose: string, value: string): string }
export interface SupportActor { userId?: string; admin: boolean }

export type SupportReply = { status: number; body: Record<string, unknown> };

const IMAGE = new Set<AttachmentType>(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export const attachmentKind = (type: AttachmentType): 'image' | 'pdf' => IMAGE.has(type) ? 'image' : 'pdf';

function charLength(text: string): number {
  return [...text].length;
}

function dayStart(now: number): string {
  return `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;
}

const OBJECT_KEY = /^[0-9a-f]{64}$/;

type StoredAttachmentInput = { type: AttachmentType; objectKey: string; size: number } | { error: 400 | 503; message: string; code?: 'unsupported' };

/** Metadata for bytes the Worker already put on the R2 binding. A client-supplied key is not this. */
function parseStored(value: unknown): StoredAttachmentInput | undefined {
  if (value == null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 400, message: '只接受图片或 PDF' };
  const contentType = (value as { contentType?: unknown }).contentType;
  const size = (value as { size?: unknown }).size;
  const objectKey = (value as { objectKey?: unknown }).objectKey;
  if (typeof contentType !== 'string' || typeof objectKey !== 'string' || typeof size !== 'number') return { error: 400, message: '只接受图片或 PDF' };
  if (!(ATTACHMENT_TYPES as readonly string[]).includes(contentType)) return { error: 400, message: '只接受图片或 PDF', code: 'unsupported' };
  if (!OBJECT_KEY.test(objectKey)) return { error: 400, message: '只接受图片或 PDF' };
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_ATTACHMENT_BYTES) return { error: 400, message: '只接受图片或 PDF' };
  return { type: contentType as AttachmentType, objectKey, size };
}

/** File bytes are not this process's job. Refuse them before any insert. A client-supplied key is not stored either. */
function refuseUnstored(value: unknown): StoredAttachmentInput {
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { data?: unknown }).data === 'string') {
    return { error: 503, message: '附件还没打开' };
  }
  return { error: 400, message: '只接受图片或 PDF' };
}

/**
 * One report for the signed-in user. A filename on the body is ignored.
 * `acceptStored` is only for the Worker, after it has put the bytes on SUPPORT_BUCKET.
 * Any other attachment is refused and nothing is saved.
 */
export async function submitReport(db: AccountDb, userId: string, body: unknown, now = Date.now(), acceptStored = false): Promise<SupportReply> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, body: { error: '写一下遇到了什么' } };
  const description = (body as { description?: unknown }).description;
  if (typeof description !== 'string') return { status: 400, body: { error: '写一下遇到了什么' } };
  const text = description.trim();
  if (charLength(text) < 1 || charLength(text) > MAX_DESCRIPTION) return { status: 400, body: { error: '写一下遇到了什么' } };
  const rawAttachment = (body as { attachment?: unknown }).attachment;
  const stored = rawAttachment == null ? undefined : acceptStored ? parseStored(rawAttachment) : refuseUnstored(rawAttachment);
  if (stored && 'error' in stored) {
    const body: Record<string, unknown> = { error: stored.message };
    if (stored.code) body.code = stored.code;
    return { status: stored.error, body };
  }
  const sql = db.sql;
  const since = dayStart(now);
  const used = await sql.prepare('SELECT count(*) AS n FROM support_reports WHERE user_id=? AND created_at>=?').bind(userId, since).first<{ n: number }>();
  if ((used?.n ?? 0) >= DAILY_CAP) return { status: 429, body: { error: '今天的报告已经够多了' } };
  const id = crypto.randomUUID();
  const at = new Date(now).toISOString();
  const report = sql.prepare('INSERT INTO support_reports(id, user_id, description, created_at) VALUES (?,?,?,?)').bind(id, userId, text, at);
  if (!stored) {
    await report.run();
    return { status: 200, body: { id } };
  }
  const attachmentId = crypto.randomUUID();
  await sql.batch([
    report,
    sql.prepare('INSERT INTO support_attachments(id, report_id, user_id, object_key, content_type, size, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(attachmentId, id, userId, stored.objectKey, stored.type, stored.size, at),
  ]);
  return { status: 200, body: { id } };
}

export interface ReportView {
  id: string;
  createdAt: string;
  description: string;
  userId: string;
  attachments: { id: string; contentType: string; size: number }[];
}

type ReportRow = { id: string; user_id: string; description: string; created_at: string };
type AttachmentRow = { id: string; report_id: string; content_type: string; size: number };

/** Newest 50. An admin sees every account; anyone else sees only their own. No object key and no file name. */
export async function listReports(db: AccountDb, actor: { userId: string; admin: boolean }, now = Date.now()): Promise<ReportView[]> {
  const sql = db.sql;
  const until = new Date(now).toISOString();
  const rows = actor.admin
    ? await sql.prepare('SELECT id, user_id, description, created_at FROM support_reports WHERE created_at<=? ORDER BY created_at DESC LIMIT 50').bind(until).all<ReportRow>()
    : await sql.prepare('SELECT id, user_id, description, created_at FROM support_reports WHERE user_id=? AND created_at<=? ORDER BY created_at DESC LIMIT 50').bind(actor.userId, until).all<ReportRow>();
  if (!rows.length) return [];
  const marks = rows.map(() => '?').join(',');
  const files = await sql.prepare(`SELECT id, report_id, content_type, size FROM support_attachments WHERE report_id IN (${marks})`).bind(...rows.map(r => r.id)).all<AttachmentRow>();
  const byReport = new Map<string, ReportView['attachments']>();
  for (const file of files) {
    const list = byReport.get(file.report_id) ?? [];
    list.push({ id: file.id, contentType: file.content_type, size: file.size });
    byReport.set(file.report_id, list);
  }
  return rows.map(row => ({
    id: row.id,
    createdAt: row.created_at,
    description: row.description,
    userId: row.user_id,
    attachments: byReport.get(row.id) ?? [],
  }));
}

type StoredAttachment = { id: string; user_id: string; object_key: string; content_type: string; size: number };

async function loadAttachment(db: AccountDb, id: string): Promise<StoredAttachment | null> {
  return db.sql.prepare('SELECT id, user_id, object_key, content_type, size FROM support_attachments WHERE id=?').bind(id).first<StoredAttachment>();
}

function owns(actor: SupportActor, row: { user_id: string }): boolean {
  return actor.admin || (!!actor.userId && actor.userId === row.user_id);
}

export function signAttachment(signer: SupportSigner, id: string, exp: number): string {
  return signer.keyedHash(SIGN_PURPOSE, `${id}.${exp}`);
}

/** A short-lived path. The caller must already be the owner or an admin. The Worker checks the signature. */
export async function mintAttachmentLink(db: AccountDb, signer: SupportSigner, actor: SupportActor, id: string, now = Date.now()): Promise<SupportReply> {
  const row = await loadAttachment(db, id);
  if (!row || !owns(actor, row)) return { status: 404, body: { error: 'not found' } };
  const exp = now + LINK_TTL_MS;
  const sig = signAttachment(signer, id, exp);
  return { status: 200, body: { href: `/api/support/attachments/${id}?exp=${exp}&sig=${sig}`, exp } };
}

/** The Worker asked for the key so it can read SUPPORT_BUCKET. Never send this JSON to a browser. */
export type AttachmentKey = { status: 200; contentType: string; objectKey: string };
export type AttachmentRefusal = { status: 404; error: string };

/**
 * Whether this viewer may open the attachment. A wrong account is not found.
 * The signature and the bytes are the Worker's. This does not return the key to a browser.
 */
export async function readAttachment(db: AccountDb, actor: SupportActor, id: string): Promise<AttachmentKey | AttachmentRefusal> {
  const row = await loadAttachment(db, id);
  if (!row || !owns(actor, row)) return { status: 404, error: 'not found' };
  return { status: 200, contentType: row.content_type, objectKey: row.object_key };
}
