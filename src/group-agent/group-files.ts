/**
 * The group Worker's group-file archive (#882). The router hands a cloud group's file messages, group_upload
 * notices and recalls to that group's object at /files; this file turns them into the same D1 rows and R2
 * objects the bot's archive writes (src/group-files/remote-store.ts, key group-files/<groupId>/<sha256>).
 * Bytes come from the native strict reader through the router's /act: the connector host uploads them to
 * MEDIA_BUCKET and answers with the key (#329), then they move into GROUP_FILE_BUCKET.
 * No Node-only APIs beyond nodejs_compat: the Worker bundles this file.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { SqlDb } from "../db/sql.js";
import { isPdfBytes, parseTextBlocks } from "../documents-shared.js";
import { checkNoticeCapability, checkReadCapability, noticeBinding, strictReadData, type AttachmentBinding } from "../document-strict-check.js";
import { groupFileDownloadErrorCode } from "../group-files/error-code.js";
import { groupFileObjectKey } from "../group-files/query.js";
import type { GroupFileBucket } from "../group-files/bucket.js";
import type { RemoteGroupFileStore } from "../group-files/remote-store.js";
import { fileRef, type FileRef, type GroupFileRow } from "../group-files/rows.js";
import { GroupFileSendLimit, OPAQUE_ID, RESEND_TEXT, SEND_GROUP_FILE_DESCRIPTION, SEND_GROUP_FILE_PARAMETERS, resendRowRefusal } from "../group-files/resend-rules.js";
import type { HostTool, ToolFailure } from "./loop.js";

/** The part of an R2 binding the archive uses. */
export interface ArchiveR2 {
  head(key: string): Promise<{ size: number; customMetadata?: Record<string, string> } | null>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(key: string, value: Uint8Array, options?: { onlyIf?: { etagDoesNotMatch: string }; customMetadata?: Record<string, string>; httpMetadata?: { contentType: string } }): Promise<unknown | null>;
  delete(key: string): Promise<void>;
}

/** The media bucket the connector host reads and writes. The R2 binding has all three. */
export interface MediaFiles {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put?(key: string, value: Uint8Array, options?: { customMetadata?: Record<string, string>; httpMetadata?: { contentType: string } }): Promise<unknown>;
  delete?(key: string): Promise<void>;
}

/** The router's /act answer: { code, data }. */
export type ActFn = (action: string, params: Record<string, unknown>, timeoutMs: number) => Promise<{ code?: unknown; error?: unknown; data?: unknown } | undefined>;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

class GroupFileObjectMismatch extends Error {
  constructor() { super("checksum mismatch"); this.name = "GroupFileObjectError"; }
}

/** GROUP_FILE_BUCKET on the binding, with the gateway's rules (gateway/worker/group-files-r2.js): never overwrite, delete only unreferenced. */
export function r2GroupFileBucket(bucket: ArchiveR2, sql: SqlDb): GroupFileBucket {
  const keyOf = (groupId: number, sha: string) => {
    const key = groupFileObjectKey(groupId, sha);
    if (!key) throw new Error("bad key");
    return key;
  };
  const stored = async (groupId: number, sha: string) =>
    !!(await sql.prepare("SELECT 1 AS n FROM group_files WHERE group_id = ? AND sha256 = ? AND status = 'stored' LIMIT 1").bind(groupId, sha).first());
  return {
    async head(groupId, sha) {
      const head = await bucket.head(keyOf(groupId, sha));
      return head && head.customMetadata?.sha256 === sha ? { sha256: sha, size: head.size } : null;
    },
    async putIfAbsent(groupId, sha, bytes) {
      const key = keyOf(groupId, sha);
      if (sha256(bytes) !== sha) throw new GroupFileObjectMismatch();
      const same = (head: { size: number; customMetadata?: Record<string, string> } | null) => head?.customMetadata?.sha256 === sha && head.size === bytes.byteLength;
      const head = await bucket.head(key);
      if (head) { if (same(head)) return "exists"; throw new GroupFileObjectMismatch(); }
      const created = await bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        customMetadata: { sha256: sha, groupId: String(groupId) },
        httpMetadata: { contentType: "application/octet-stream" },
      });
      if (created) return "stored";
      if (same(await bucket.head(key))) return "exists";
      throw new GroupFileObjectMismatch();
    },
    async get(groupId, sha) {
      if (!(await stored(groupId, sha))) return null;
      const object = await bucket.get(keyOf(groupId, sha));
      if (!object) return null;
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (sha256(bytes) !== sha) throw new GroupFileObjectMismatch();
      return bytes;
    },
    async deleteIfUnreferenced(groupId, sha) {
      if (await stored(groupId, sha)) return "kept";
      await bucket.delete(keyOf(groupId, sha));
      return "deleted";
    },
  };
}

const TEXT = /\.(?:md|markdown|txt)$/i;
/** Read timeout for one file: the host downloads it and uploads it to R2 before answering. */
export const READ_TIMEOUT_MS = 60_000;

export interface CloudGroupFilesDeps {
  store: RemoteGroupFileStore;
  act: ActFn;
  media: MediaFiles;
  maxBytes?: number;
  /** pdf.js in the Worker (src/group-agent/pdf-runtime.ts, #880). Without it a PDF is stored unparsed. */
  parsePdf?: (bytes: Uint8Array) => Promise<string[]>;
  timeoutMs?: number;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/** A router reply that is not OK, as the short code #666 keeps (TIMEOUT → timeout). */
function notOk(reply: { code?: unknown } | undefined, fallback: string): Error {
  const code = typeof reply?.code === "string" && /^[A-Z][A-Z_]{0,40}$/.test(reply.code) ? reply.code.toLowerCase() : fallback;
  return Object.assign(new Error(code), { code });
}

/**
 * Same admission as the bot's RemoteGroupFileArchiver: one row per (group, message, file); oversize is recorded,
 * not read; a recall removes bytes and index. Unlike the bot it runs inside one event and has no queue: the object
 * serializes the calls. md / markdown / txt and text PDFs are parsed here (the reader's parsers, #880); docx and xlsx
 * are stored and found by name only.
 */
export class CloudGroupFiles {
  constructor(private readonly deps: CloudGroupFilesDeps) {}

  async handle(event: any): Promise<void> {
    const groupId = Number(event?.group_id);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return;
    if (event.post_type === "message" && event.message_type === "group" && event.message_id !== undefined) {
      for (const segment of Array.isArray(event.message) ? event.message : []) {
        if (segment?.type !== "file") continue;
        const ref = fileRef({ groupId, uploader: Number(event.user_id), messageId: String(event.message_id), fileId: segment.data?.file_id, name: segment.data?.file, size: segment.data?.file_size });
        if (ref) await this.admit(ref);
      }
      return;
    }
    if (event.post_type !== "notice") return;
    if (event.notice_type === "group_recall" && event.message_id !== undefined) {
      await this.deps.store.recall(groupId, String(event.message_id));
      return;
    }
    if (event.notice_type === "group_upload") {
      let ref: FileRef | undefined;
      try { ref = await this.resolveNotice(event, groupId); } catch { return; }
      if (ref && ref.groupId === groupId) await this.admit(ref);
    }
  }

  private async resolveNotice(event: any, groupId: number): Promise<FileRef | undefined> {
    const f = event.file ?? {};
    const input = { chat_id: String(groupId), uploader: String(event.user_id), notice_id: f.id, name: f.name, size: Number(f.size), busid: f.busid };
    const capability = await this.deps.act("qqbot_strict_document_capability", {}, 5_000);
    if (capability?.code !== "OK") throw notOk(capability, "unsupported_strict_capability");
    checkNoticeCapability(capability);
    const reply = await this.deps.act("qqbot_strict_document_notice", { ...input }, 7_000);
    if (reply?.code !== "OK") throw notOk(reply, "notice_binding_unavailable");
    const b = noticeBinding(input, reply);
    return fileRef({ groupId: Number(b.chat_id), uploader: Number(b.uploader), messageId: b.message_id, fileId: b.file_id, name: b.name, size: b.size });
  }

  private async admit(ref: FileRef): Promise<void> {
    const { row, created } = await this.deps.store.record(ref, ref.size > (this.deps.maxBytes ?? 50_000_000) ? "oversize" : "pending");
    if (created && row.status === "pending") await this.archive(row);
  }

  private async archive(row: GroupFileRow): Promise<void> {
    const signal = AbortSignal.timeout(this.deps.timeoutMs ?? 180_000);
    let bytes: Uint8Array;
    try { bytes = await this.read(row); }
    catch (error) {
      // Only the code and the size, never names, ids or text.
      const code = groupFileDownloadErrorCode(error, signal.aborted);
      await this.deps.store.fail(row.id, code);
      this.deps.log?.("group_file_failed", { code, bytes: row.size });
      return;
    }
    try {
      if (!(await this.deps.store.store(row.id, bytes))) return;
    } catch (error: any) {
      await this.deps.store.fail(row.id, error?.message === "size_mismatch" ? "size_mismatch" : "store_failed");
      this.deps.log?.("group_file_failed", { code: "store_failed", bytes: row.size });
      return;
    }
    try {
      if (TEXT.test(row.name)) await this.deps.store.savePages(row.id, "parsed", parseTextBlocks(bytes));
      else if (/\.pdf$/i.test(row.name) && this.deps.parsePdf) {
        if (!isPdfBytes(bytes)) throw new Error("not_pdf");
        await this.deps.store.savePages(row.id, "parsed", await this.deps.parsePdf(bytes));
      } else await this.deps.store.savePages(row.id, "unsupported");
    } catch { await this.deps.store.savePages(row.id, "failed"); }
    this.deps.log?.("group_file_stored", { bytes: row.size });
  }

  /** The strict reader through the router, with the bot's checks (src/document-strict-check.ts). */
  private async read(row: GroupFileRow): Promise<Uint8Array> {
    const binding: AttachmentBinding = { chat_type: "group", chat_id: String(row.groupId), uploader: String(row.uploader), message_id: row.messageId, file_id: row.fileId, name: row.name, size: row.size };
    const capability = await this.deps.act("qqbot_strict_document_capability", {}, 5_000);
    if (capability?.code !== "OK") throw notOk(capability, "unsupported_strict_capability");
    checkReadCapability(capability, binding);
    const reply = await this.deps.act("qqbot_strict_document_read", { ...binding }, READ_TIMEOUT_MS);
    if (reply?.code !== "OK") throw notOk(reply, "strict_download_error");
    const where = strictReadData(binding, reply);
    let bytes: Uint8Array;
    if ("base64" in where) bytes = new Uint8Array(Buffer.from(where.base64, "base64"));
    else {
      const object = await this.deps.media.get(where.r2Key);
      if (!object) throw new Error("strict_response_mismatch");
      bytes = new Uint8Array(await object.arrayBuffer());
      // The one-shot media copy goes once read; the archive keeps its own object (#882).
      await this.deps.media.delete?.(where.r2Key).catch(() => {});
    }
    if (bytes.byteLength !== row.size || sha256(bytes) !== where.sha256) throw new Error("strict_response_mismatch");
    return bytes;
  }
}

/** Upload timeout: the router's ceiling (connector/lib/protocol.js LIMITS.maxActionTimeoutMs). */
export const UPLOAD_TIMEOUT_MS = 60_000;

export interface SendGroupFileDeps {
  store: Pick<RemoteGroupFileStore, "get" | "bytesForResend">;
  media: Required<MediaFiles>;
  act: ActFn;
  /** One per object: per user and per group like the bot's, kept in memory (a new object starts over). */
  limit: GroupFileSendLimit;
  maxBytes?: number;
}

const reply = (text: string, failure?: ToolFailure) => ({ content: [{ type: "text" as const, text }], ...(failure ? { failures: [failure] } : {}) });

/** A short error text for the trace, long digit runs (group and QQ ids) masked, as see_image writes it (host-tools.ts). */
function failureText(value: unknown, max = 120): string | undefined {
  const raw = value instanceof Error ? value.message : value;
  return typeof raw === "string" && raw ? raw.slice(0, max).replace(/\d{5,}/g, "<id>") : undefined;
}
const failed = (reason: string, error: unknown, extra: Record<string, string> = {}): ToolFailure => {
  const text = failureText(error);
  return { reason, ...extra, ...(text ? { error: text } : {}) };
};

/** Plain categories only from the relay's `data` (connector/host/media.js uploadGroupFile, #978). */
const RELAY_FIELDS: [string, (v: unknown) => boolean][] = [
  ["reason", v => typeof v === "string" && /^[a-z_]{1,40}$/.test(v)],
  ["retcode", v => Number.isSafeInteger(v)],
  ["napcat", v => typeof v === "string" && /^[a-z_]{1,20}$/.test(v)],
  ["fetched", v => v === "no" || v === "partial" || v === "yes"],
];

/** Why upload_group_file did not answer OK (#978): the router's code and, when the relay names it, the step's category. */
function uploadFailure(sent: { code?: unknown; error?: unknown; data?: unknown }): ToolFailure {
  const code = failureText(sent.code, 40) ?? "none";
  const data = sent.data && typeof sent.data === "object" ? sent.data as Record<string, unknown> : {};
  if (data.error !== "upload_failed") return failed("reply_code", sent.error, { code });
  const failure: ToolFailure = { reason: "upload_failed", code };
  for (const [name, ok] of RELAY_FIELDS) if (ok(data[name])) failure[name === "reason" ? "relay" : name] = data[name] as string | number;
  return failure;
}

/**
 * The bot's send_group_file (src/tools/send-group-file.ts) for a cloud group (#882): the same refusals, sentences and
 * limit (src/group-files/resend-rules.ts). The archived bytes are staged in MEDIA_BUCKET under this group's key; the
 * router's upload_group_file carries only that key and the name, and the connector host makes the file NapCat reads.
 * One upload, never repeated; the staged copy is removed afterwards, sent or not.
 */
export function sendGroupFileTool(turn: { groupId: string; userId: string }, deps: SendGroupFileDeps): HostTool {
  const groupId = Number(turn.groupId), userId = Number(turn.userId);
  const maxBytes = deps.maxBytes ?? 50_000_000;
  return {
    name: "send_group_file",
    description: SEND_GROUP_FILE_DESCRIPTION,
    parameters: SEND_GROUP_FILE_PARAMETERS,
    effect: "write",
    async execute(_id, params, signal) {
      if (Object.keys(params).some(k => k !== "id") || typeof params.id !== "string") return reply(RESEND_TEXT.badId);
      const id = params.id;
      let row: GroupFileRow | undefined;
      try { row = OPAQUE_ID.test(id) ? await deps.store.get(groupId, id) : undefined; }
      catch { return reply(RESEND_TEXT.archiveDown); }
      const refused = resendRowRefusal(id, row, groupId, maxBytes);
      if (refused || !row) return reply(refused ?? RESEND_TEXT.missing);
      const limited = deps.limit.take(groupId, userId);
      if (limited) return reply(limited === "user" ? RESEND_TEXT.rateUser : RESEND_TEXT.rateGroup);
      let got: { name: string; bytes: Uint8Array } | undefined;
      let readError: unknown;
      try { got = await deps.store.bytesForResend(groupId, id); } catch (error) { readError = error; }
      const sha = got?.bytes?.byteLength ? sha256(got.bytes) : "";
      const key = sha ? groupFileObjectKey(groupId, sha) : null;
      if (!got || !key) return reply(RESEND_TEXT.unreadable, failed("archive_read", readError));
      try {
        try { await deps.media.put(key, got.bytes, { customMetadata: { sha256: sha, kind: "groupFile" }, httpMetadata: { contentType: "application/octet-stream" } }); }
        catch (error) { return reply(RESEND_TEXT.unreadable, failed("r2_put", error)); }
        if (signal?.aborted) return reply(RESEND_TEXT.cancelled);
        // From here the upload counts as started: a failure is reported once and never sent again.
        let sent: Awaited<ReturnType<ActFn>>;
        try { sent = await deps.act("upload_group_file", { group_id: groupId, r2Key: key, name: row.name }, UPLOAD_TIMEOUT_MS); }
        catch (error) { return reply(RESEND_TEXT.failed, failed("router_error", error)); }
        // The model's sentence stays the same; why goes to the turn's toolFailures (#978, as see_image does, #964).
        return sent?.code === "OK" ? reply(RESEND_TEXT.sent) : reply(RESEND_TEXT.failed, uploadFailure(sent ?? {}));
      } finally {
        await deps.media.delete(key).catch(() => {});
      }
    },
  };
}
