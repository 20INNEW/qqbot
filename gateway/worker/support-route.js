// Support reports answered in the Worker (#537, #735). The text and metadata are in the account tables
// in D1; attachment bytes are on SUPPORT_BUCKET. The owner-or-admin check that the origin made runs here
// with the same code (src/support/reports.ts), so an attachment read no longer asks the origin.
// An admin is a D1 admin session or staging Access (admin-auth.js); a reader is the qb_user session.
import { USER_COOKIE } from "../../src/accounts/auth-api.js";
import { LoginService } from "../../src/accounts/login.js";
import { accountDb } from "../../src/accounts/account-db.js";
import { listReports, mintAttachmentLink, readAttachment, submitReport } from "../../src/support/reports.js";
import { d1Sql } from "../../src/db/sql.js";
import { adminVia } from "./admin-auth.js";
import { cookie, csrfOk, json } from "./http.js";
import { attachmentResponse, bodyHasAttachment, stageSupportUpload, supportLinkOk } from "./support-blobs.js";

const REPORTS = "/api/support/reports";
const ATTACHMENT = /^\/api\/support\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const LINK = /^\/api\/support\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/link$/;
/** Base64 of an 8MB file, plus the JSON around it. Same as the origin and the proxy. */
const BODY_LIMIT = 12 * 1024 * 1024;

async function readBytes(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > BODY_LIMIT) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.length > BODY_LIMIT ? null : bytes;
}

export async function handleSupport(request, env, now = Date.now) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const secret = env.ACCOUNT_SECRET || "";
  if (!env.DB || secret.length < 32) return json(503, { error: "客服暂不可用" });
  if (method === "POST" && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const db = accountDb(d1Sql(env.DB));
  const login = new LoginService(db, secret, () => undefined, undefined, now);
  const session = await login.session(cookie(request, USER_COOKIE) || undefined);
  const admin = !!(await adminVia(request, env));
  const bucket = env.SUPPORT_BUCKET;

  if (path === REPORTS && method === "POST") {
    if (!session) return json(401, { error: "未登录" });
    if (!String(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return json(400, { error: "请求格式不正确" });
    const bytes = await readBytes(request);
    if (bytes === null) return json(413, { error: "文件太大" });
    // No binding: refuse before any row is written. A text-only report still goes through.
    if (bodyHasAttachment(bytes) && !bucket) return json(503, { error: "附件还没打开" });
    const staged = bucket ? await stageSupportUpload(bytes, bucket) : null;
    if (staged?.error) return json(staged.status, staged.code ? { error: staged.error, code: staged.code } : { error: staged.error });
    let body;
    try { body = JSON.parse(new TextDecoder().decode(staged?.body ?? bytes)); }
    catch { return json(400, { error: "请求格式不正确" }); }
    let reply;
    try { reply = await submitReport(db, session.userId, body ?? {}, now(), !!staged?.objectKey); }
    catch (error) { reply = undefined; console.error({ event: "support_report_failed", reason: String(error?.name || "Error") }); }
    if (staged?.objectKey && reply?.status !== 200) {
      try { await bucket.delete(staged.objectKey); }
      catch (error) { console.error({ event: "support_attachment_delete_failed", reason: String(error?.name || "Error") }); }
    }
    return reply ? json(reply.status, reply.body) : json(503, { error: "客服暂不可用" });
  }

  if (path === REPORTS && method === "GET") {
    const scope = url.searchParams.get("scope");
    if (scope === "admin") {
      if (!admin) return json(401, { error: "未登录" });
      return json(200, { items: await listReports(db, { userId: session?.userId ?? "", admin: true }, now()) });
    }
    if (scope) return json(400, { error: "参数无效" });
    if (admin) return json(200, { items: await listReports(db, { userId: session?.userId ?? "", admin: true }, now()) });
    if (!session) return json(401, { error: "未登录" });
    return json(200, { items: await listReports(db, { userId: session.userId, admin: false }, now()) });
  }

  const link = LINK.exec(path);
  if (link && method === "POST") {
    if (!admin && !session) return json(401, { error: "未登录" });
    const reply = await mintAttachmentLink(db, login, { userId: session?.userId, admin }, link[1], now());
    return json(reply.status, reply.body);
  }

  const file = ATTACHMENT.exec(path);
  if (file && method === "GET") {
    if (!admin && !session) return json(401, { error: "未登录" });
    // The viewer must be the uploader or an admin. A valid signature alone does not open the file.
    const allowed = await readAttachment(db, { userId: session?.userId, admin }, file[1]);
    if (allowed.status !== 200) return json(allowed.status, { error: allowed.error });
    if (!bucket) return json(503, { error: "附件还没打开" });
    const verdict = await supportLinkOk(secret, file[1], url.searchParams.get("exp") ?? "", url.searchParams.get("sig") ?? "", now());
    if (verdict !== "ok") return json(verdict === "unconfigured" ? 503 : 403, { error: verdict === "unconfigured" ? "附件还没打开" : "链接无效" });
    return attachmentResponse(bucket, allowed.contentType, allowed.objectKey);
  }

  return json(405, { error: "method not allowed" });
}
