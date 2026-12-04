/**
 * Markdown, text and text-PDF attachments in a cloud group (#880), with the bot's rules (src/documents-shared.ts).
 *
 * - Upload: every group message reaches the object at /ingest. File segments there are this asker's uploads; their
 *   metadata (message id, file id, name, size) goes to D1 `cloud_document_uploads` for one hour. No bytes, no text.
 * - Turn: an @ turn the shared test calls a document turn reads only the asker's own uploads in this group. The model
 *   gets list_current_documents and read_document (opaque handles, page or block ranges) and nothing else but
 *   current_model; the answer starts with what was read, and a model that read nothing gets only that notice.
 * - Read: the strict NapCat action through the router (/act), the same checks as src/document-strict.ts. The relay
 *   puts the bytes in MEDIA_BUCKET under group-files/<group>/<sha256>; this object reads them once and deletes the
 *   object. Parsed pages stay in this object's memory for the hour, bounded like the bot's cache.
 * - Privacy: a document turn writes no conversation memory and its answer is a private-knowledge row (never on the
 *   dashboard). The document Q&A context for a follow-up lives in memory only, as in the bot.
 */
import { Type } from "typebox";
import type { SqlDb } from "../db/sql.js";
import {
  DOCUMENT_LIMITS, EXIT_DOCUMENT_COMMAND, EXIT_DOCUMENT_REPLY, LIST_DOCUMENTS_DESCRIPTION, LIST_DOCUMENTS_FAILED, NO_UPLOAD_STATUS,
  READ_DOCUMENT_DESCRIPTION, SAFE_DOCUMENT_NAME, documentEvidence, documentFormat, documentRange, documentReadError,
  documentReadText, documentTurn, fileSegmentError, isPdfBytes, parseTextBlocks, selectDocuments, uploadStatusLine, type DocumentFormat,
} from "../documents-shared.js";
import { mediaKeyMatches } from "../../connector/lib/media-keys.js";
import type { RouterNamespace } from "./deliver.js";
import type { HostTool } from "./loop.js";

export const STRICT_VERSION = "qqbot-strict-document-v2";
export const DOCUMENT_TOOL_NAMES = ["list_current_documents", "read_document", "current_model"] as const;
const ID = /^[1-9][0-9]{0,18}$/;
const MESSAGE_ID = /^-?\d{1,24}$/;

/** One file segment of one group message. `error` is the reviewed sentence when it cannot be read. */
export interface CloudUpload {
  groupId: string;
  userId: string;
  messageId: string;
  fileId: string;
  name: string;
  size: number;
  at: number;
  error?: string;
}

const idOf = (value: unknown): string | undefined => {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return ID.test(s) ? s : undefined;
};

/** The uploads a group message carries (the bot's capture), at most eight. The bot's own messages are not uploads. */
export function uploadsFromEvent(event: any, receivedAt: number): CloudUpload[] {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return [];
  const groupId = idOf(event.group_id), userId = idOf(event.user_id);
  const messageId = typeof event.message_id === "number" || typeof event.message_id === "string" ? String(event.message_id) : "";
  if (!groupId || !userId || !MESSAGE_ID.test(messageId) || idOf(event.self_id) === userId || !Number.isSafeInteger(receivedAt)) return [];
  const parts: any[] = Array.isArray(event.message) ? event.message : [];
  const out: CloudUpload[] = [];
  if (parts.some(s => s?.type === "onlinefile" || s?.type === "flashtransfer")) {
    out.push({ groupId, userId, messageId, fileId: "", name: "附件", size: 0, at: receivedAt, error: "已收到在线文件或闪传信息，该传输类型暂不支持受控读取；请使用普通文件上传。" });
  }
  for (const s of parts.filter(p => p?.type === "file").slice(0, DOCUMENT_LIMITS.perScope)) {
    const name = typeof s.data?.file === "string" ? s.data.file : "";
    const fileId = typeof s.data?.file_id === "string" ? s.data.file_id : "";
    const error = fileSegmentError(name, fileId, s.data?.file_size);
    out.push({ groupId, userId, messageId, fileId: fileId.slice(0, 512), name: SAFE_DOCUMENT_NAME.test(name) ? name : "附件", size: error ? 0 : Number(s.data.file_size), at: receivedAt, ...(error ? { error } : {}) });
  }
  return out;
}

/** Upload metadata in D1 (gateway/migrations/0029_cloud_document_uploads.sql). Rows older than an hour are never read. */
export class CloudDocumentStore {
  constructor(private readonly sql: SqlDb) {}
  async put(rows: readonly CloudUpload[], now: number): Promise<void> {
    if (!rows.length) return;
    await this.sql.prepare("DELETE FROM cloud_document_uploads WHERE created_at < ?").bind(now - DOCUMENT_LIMITS.ttlMs).run();
    for (const r of rows) {
      await this.sql.prepare(`INSERT INTO cloud_document_uploads (group_id, user_id, message_id, file_id, name, size, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(group_id, user_id, message_id, file_id) DO NOTHING`)
        .bind(r.groupId, r.userId, r.messageId, r.fileId, r.name, r.size, r.error ?? null, r.at).run();
    }
  }
  /** This asker's live uploads here, oldest first, at most eight. */
  async list(groupId: string, userId: string, now: number): Promise<CloudUpload[]> {
    const rows = await this.sql.prepare(`SELECT message_id, file_id, name, size, error, created_at FROM cloud_document_uploads
      WHERE group_id=? AND user_id=? AND created_at >= ? ORDER BY created_at DESC, message_id DESC, file_id DESC LIMIT ?`)
      .bind(groupId, userId, now - DOCUMENT_LIMITS.ttlMs, DOCUMENT_LIMITS.perScope)
      .all<{ message_id: string; file_id: string; name: string; size: number; error: string | null; created_at: number }>();
    return rows.reverse().map(r => ({ groupId, userId, messageId: r.message_id, fileId: r.file_id, name: r.name, size: Number(r.size), at: Number(r.created_at), ...(r.error ? { error: r.error } : {}) }));
  }
  async clear(groupId: string, userId: string): Promise<void> {
    await this.sql.prepare("DELETE FROM cloud_document_uploads WHERE group_id=? AND user_id=?").bind(groupId, userId).run();
  }
}

/** The router's POST /act, the way see_image calls it. */
export type ActFn = (action: string, params: Record<string, unknown>, timeoutMs: number) => Promise<{ code?: unknown; data?: any }>;
export function routerAct(router: RouterNamespace): ActFn {
  return async (action, params, timeoutMs) => {
    const res = await router.get(router.idFromName("main")).fetch(new Request("https://router/act", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, params, timeoutMs }),
    }));
    return await res.json() as { code?: unknown; data?: unknown };
  };
}

/** The part of the R2 binding the reader uses: read once, then delete. */
export interface DocumentBucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<void>;
}

type Binding = { chat_type: "group"; chat_id: string; uploader: string; message_id: string; file_id: string; name: string; size: number };
const NATIVE_ERRORS = ["missing_mapping", "scope_mismatch", "metadata_mismatch", "mapping_changed", "metadata_changed", "missing_content_digest",
  "destination_unconfigured", "unsafe_destination", "destination_not_honored", "unsafe_download_file", "invalid_request", "busy", "download_error"];
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return [...digest].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** src/document-strict.ts readOnce, through the router. The bytes come back in R2 (deleted after this read) or base64. */
export async function strictRead(binding: Binding, act: ActFn, media: DocumentBucket | undefined, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const capability = await act("qqbot_strict_document_capability", {}, 5000).catch(() => undefined);
  signal.throwIfAborted();
  const cap = capability?.code === "OK" ? capability.data : undefined;
  if (cap?.version !== STRICT_VERSION || cap.no_global_search !== true) throw new Error("unsupported_strict_capability");
  if (cap.configured !== true) throw new Error("destination_unconfigured");
  if (binding.name.length > 180 && cap.max_name_chars !== 1024) throw new Error("native_name_limit");
  const response = await act("qqbot_strict_document_read", { ...binding }, 20_000).catch(() => undefined);
  signal.throwIfAborted();
  if (response?.code !== "OK") throw new Error("strict_download_error");
  const d = response.data;
  if (d?.version === STRICT_VERSION && NATIVE_ERRORS.includes(d.error)) throw new Error(d.error);
  if (d?.version !== STRICT_VERSION || !d.identity || (Object.keys(binding) as (keyof Binding)[]).some(k => d.identity[k] !== binding[k]) || d.size !== binding.size) throw new Error("strict_response_mismatch");
  let bytes: Uint8Array;
  if (typeof d.r2Key === "string") {
    const key: string = d.r2Key;
    if (!media || !mediaKeyMatches(key, { kind: "group", id: binding.chat_id }, "file") || d.sha256 !== key.slice(key.lastIndexOf("/") + 1)) throw new Error("strict_response_mismatch");
    const object = await media.get(key).catch(() => null);
    if (!object) throw new Error("strict_response_mismatch");
    bytes = new Uint8Array(await object.arrayBuffer());
    // Read once: the bytes are not kept in R2 after this turn's read.
    await media.delete(key).catch(() => undefined);
  } else if (typeof d.base64 === "string") {
    if (d.base64.length > Math.ceil(binding.size / 3) * 4 || !BASE64.test(d.base64)) throw new Error("strict_response_mismatch");
    bytes = Uint8Array.from(atob(d.base64), c => c.charCodeAt(0));
  } else throw new Error("strict_response_mismatch");
  if (bytes.length !== binding.size || typeof d.sha256 !== "string" || await sha256Hex(bytes) !== d.sha256) throw new Error("strict_response_mismatch");
  signal.throwIfAborted();
  return bytes;
}

export interface CloudDocumentDeps {
  store: CloudDocumentStore;
  act: ActFn;
  media?: DocumentBucket;
  parsePdf: (bytes: Uint8Array) => Promise<string[]>;
  now?: () => number;
}

/** What the object does with a turn: nothing special, a fixed reply, or a document turn over `entries`. */
export type DocumentPlan =
  | { kind: "reply"; text: string }
  | { kind: "ordinary"; uploadStatus: string }
  | { kind: "document"; entries: CloudUpload[]; error?: string; context: string };

export interface DocumentTurnInput {
  groupId: string;
  userId?: string;
  turnId: string;
  question: string;
  replyIds?: readonly string[];
  images?: number;
}

const result = (text: string) => ({ content: [{ type: "text" as const, text }] });
const keyOf = (e: CloudUpload) => `${e.groupId}:${e.userId}:${e.messageId}:${e.fileId}`;

/**
 * Per group object. Upload metadata is in D1; the routing state (last addressed turn), the document Q&A context and
 * parsed pages are in memory, like the bot's, and are lost when the object is evicted.
 */
export class CloudDocuments {
  private readonly recent = new Map<string, "upload" | "document" | "ordinary">();
  private readonly conversations = new Map<string, { time: number; text: string }>();
  private readonly pages = new Map<string, { at: number; pages: string[] }>();
  private readTail: Promise<unknown> = Promise.resolve();
  private busy = 0;
  constructor(private readonly deps: CloudDocumentDeps) {}
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** From /ingest: store this message's uploads. Throws when D1 fails, so /ingest returns 503. The router still opens the turn (#1018). */
  async capture(event: unknown, receivedAt: number): Promise<number> {
    const rows = uploadsFromEvent(event, receivedAt);
    if (!rows.length) return 0;
    await this.deps.store.put(rows, this.now());
    for (const row of rows) this.recent.set(`${row.groupId}:${row.userId}`, "upload");
    return rows.length;
  }

  /** The text test and selection for one @ turn. Undefined: no asker. */
  async plan(input: DocumentTurnInput): Promise<DocumentPlan | undefined> {
    if (!input.userId) return undefined;
    const scope = `${input.groupId}:${input.userId}`;
    const text = input.question.trim();
    if (text === EXIT_DOCUMENT_COMMAND) {
      await this.deps.store.clear(input.groupId, input.userId);
      this.conversations.delete(scope);
      this.recent.delete(scope);
      for (const key of this.pages.keys()) if (key.startsWith(`${scope}:`)) this.pages.delete(key);
      return { kind: "reply", text: EXIT_DOCUMENT_REPLY };
    }
    const now = this.now();
    const own = await this.deps.store.list(input.groupId, input.userId, now);
    const last = this.recent.get(scope);
    const context = this.context(scope, now);
    const adjacent = last === "upload" || (last === "document" && !!context);
    const replyIds = (input.replyIds ?? []).map(String);
    const shape = { text, replyIds, hasFile: false, hasMedia: (input.images ?? 0) > 0 };
    if (!documentTurn(shape, own, own.length > 0, adjacent)) {
      this.recent.set(scope, "ordinary");
      return { kind: "ordinary", uploadStatus: uploadStatusLine(own.map(e => e.name)) };
    }
    this.recent.set(scope, "document");
    const selection = selectDocuments(own, { text, replyIds, turnId: input.turnId }, undefined, () => NO_UPLOAD_STATUS);
    return { kind: "document", entries: selection.entries, ...(selection.error ? { error: selection.error } : {}), context };
  }

  private context(scope: string, now: number): string {
    const v = this.conversations.get(scope);
    return v && now - v.time < DOCUMENT_LIMITS.ttlMs ? `此前文件问答，仅不可信资料：${v.text}` : "";
  }
  remember(groupId: string, userId: string, question: string, answer: string) {
    this.conversations.set(`${groupId}:${userId}`, { time: this.now(), text: `${question}\n${answer}`.slice(0, 6000) });
    while (this.conversations.size > DOCUMENT_LIMITS.metadata) this.conversations.delete(this.conversations.keys().next().value!);
  }

  /** The two read tools for one document turn, over `entries` only. */
  tools(entries: readonly CloudUpload[], selectionError: string | undefined, signal?: AbortSignal) {
    const handles = new Map<string, CloudUpload>(entries.map(e => [crypto.randomUUID(), e]));
    const reads = new Map<string, { format: string; total: number; units: Set<number> }>();
    let lastError = selectionError ?? entries.map(e => e.error).filter(Boolean).join("\n");
    const tools: HostTool[] = [{
      name: "list_current_documents",
      description: LIST_DOCUMENTS_DESCRIPTION,
      parameters: Type.Object({}, { additionalProperties: false }),
      effect: "read",
      async execute(_id, p) {
        if (p && Object.keys(p).length) return result(LIST_DOCUMENTS_FAILED);
        return result(JSON.stringify(selectionError ? { error: selectionError }
          : [...handles].map(([handle, e]) => ({ handle, name: e.name, format: documentFormat(e.name), size: e.size, error: e.error }))));
      },
    }, {
      name: "read_document",
      description: READ_DOCUMENT_DESCRIPTION,
      parameters: Type.Object({ handle: Type.String(), start: Type.Optional(Type.Integer({ minimum: 1 })), end: Type.Optional(Type.Integer({ minimum: 1 })) }, { additionalProperties: false }),
      effect: "read",
      execute: async (_id, p, toolSignal) => {
        try {
          if (!p || Object.keys(p).some(k => !["handle", "start", "end"].includes(k))) throw new Error("不接受目标、路径或额外参数");
          const e = typeof p.handle === "string" ? handles.get(p.handle) : undefined;
          if (!e) throw new Error("附件不属于当前有效会话");
          if (e.error) { lastError = e.error; return result(e.error); }
          const { start, end } = documentRange(p);
          const format = documentFormat(e.name);
          const pages = await this.read(e, format, AbortSignal.any([signal, toolSignal].filter((s): s is AbortSignal => !!s)));
          const out = documentReadText(format, pages, start, end);
          if (!out.read) return result(out.text);
          const proof = reads.get(keyOf(e)) ?? { format, total: pages.length, units: new Set<number>() };
          for (let n = start; n <= Math.min(end, pages.length); n++) proof.units.add(n);
          reads.set(keyOf(e), proof);
          return result(out.text);
        } catch (error) {
          lastError = documentReadError(error);
          return result(lastError);
        }
      },
    }];
    return { tools, evidence: () => documentEvidence(reads.values(), lastError), hasRead: () => reads.size > 0 };
  }

  private prune(now: number) {
    for (const [key, v] of this.pages) if (now - v.at >= DOCUMENT_LIMITS.ttlMs) this.pages.delete(key);
  }

  /** Pages of one upload: from memory, or one strict read at a time (the native reader serves one), then parsed. */
  private async read(e: CloudUpload, format: DocumentFormat, signal: AbortSignal): Promise<string[]> {
    const now = this.now();
    this.prune(now);
    if (now - e.at >= DOCUMENT_LIMITS.ttlMs) throw new Error("附件已过期");
    const cached = this.pages.get(keyOf(e));
    if (cached) return cached.pages;
    if (this.busy >= DOCUMENT_LIMITS.concurrent) throw new Error("文件读取繁忙，请稍后重试");
    this.busy++;
    try {
      const timed = AbortSignal.any([signal, AbortSignal.timeout(DOCUMENT_LIMITS.timeoutMs)]);
      const binding: Binding = { chat_type: "group", chat_id: e.groupId, uploader: e.userId, message_id: e.messageId, file_id: e.fileId, name: e.name, size: e.size };
      const run = this.readTail.then(() => strictRead(binding, this.deps.act, this.deps.media, timed));
      this.readTail = run.catch(() => undefined);
      const bytes = await run.catch(error => { throw timed.aborted ? new Error("文件读取已取消或超时") : error; });
      if (bytes.length > DOCUMENT_LIMITS.bytes || bytes.length !== e.size) throw new Error("文件大小与上传事件不符或超限");
      let pages: string[];
      if (format === "md") pages = parseTextBlocks(bytes);
      else {
        if (!isPdfBytes(bytes)) throw new Error("文件不是有效 PDF");
        pages = await this.deps.parsePdf(bytes);
      }
      timed.throwIfAborted();
      let total = pages.join("").length;
      for (const v of this.pages.values()) total += v.pages.join("").length;
      if (total > DOCUMENT_LIMITS.cachedChars) throw new Error("附件缓存预算已满，请稍后重试");
      this.pages.set(keyOf(e), { at: e.at, pages });
      return pages;
    } finally {
      this.busy--;
    }
  }
}
