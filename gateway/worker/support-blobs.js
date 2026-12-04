// #537: attachment bytes go through the Worker R2 binding SUPPORT_BUCKET.
// The browser posts the file to this Worker. It does not receive a presigned URL.
// Staging wrangler declares the binding; this file does not create the bucket.
// The short-lived signature is checked here. The origin only decides whether this
// viewer is the owner or an admin.

const LINK_TTL_MS = 10 * 60 * 1000;
const SIGN_MESSAGE = "ext:support-attachment";

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_B64 = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4;

const starts = (bytes, sig) => bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);

export function sniffContentType(bytes) {
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif";
  if (bytes.length >= 12 && starts(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46])) return "application/pdf";
  return undefined;
}

function decode(raw) {
  let data = String(raw).trim();
  const comma = data.indexOf(",");
  if (data.startsWith("data:") && comma !== -1) data = data.slice(comma + 1);
  data = data.replace(/\s/g, "");
  if (data.length > MAX_B64) return "huge";
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return "bad";
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  if (bytes.length > MAX_ATTACHMENT_BYTES) return "huge";
  if (bytes.length < 1) return "bad";
  return bytes;
}

function randomKey() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when the JSON body includes an attachment. A text-only report is false. */
export function bodyHasAttachment(body) {
  let parsed;
  try { parsed = JSON.parse(new TextDecoder().decode(body)); } catch { return false; }
  return !!parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.attachment != null;
}

function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function supportMac(secret, id, exp) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${SIGN_MESSAGE}\0${id}.${exp}`)));
  return hex(mac);
}

function macMatches(expected, given) {
  if (expected.length !== given.length || expected.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/**
 * Same HMAC the origin mints (`LoginService.keyedHash('support-attachment', id.exp)`).
 * `unconfigured` means this Worker has no account secret, so it must not serve bytes.
 */
export async function supportLinkOk(secret, id, expRaw, sig, now = Date.now()) {
  if (typeof secret !== "string" || secret.length < 32) return "unconfigured";
  if (!/^[0-9]{1,16}$/.test(String(expRaw))) return "bad";
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= now || exp > now + LINK_TTL_MS) return "bad";
  if (typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig)) return "bad";
  return macMatches(await supportMac(secret, id, exp), sig) ? "ok" : "bad";
}

/**
 * When the body carries file bytes, put them on the binding and return a metadata body.
 * No attachment, or a body that is not JSON, is left for the origin (`null`).
 * A client-supplied object key is not stored here.
 */
export async function stageSupportUpload(body, bucket) {
  let parsed;
  try { parsed = JSON.parse(new TextDecoder().decode(body)); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.attachment) return null;
  const attachment = parsed.attachment;
  if (!attachment || typeof attachment !== "object" || typeof attachment.data !== "string") return null;
  const decoded = decode(attachment.data);
  if (decoded === "huge") return { status: 413, error: "文件太大" };
  if (decoded === "bad") return { status: 400, error: "只接受图片或 PDF", code: "unsupported" };
  const type = sniffContentType(decoded);
  if (!type || type !== attachment.type) return { status: 400, error: "只接受图片或 PDF", code: "unsupported" };
  const objectKey = randomKey();
  try {
    await bucket.put(objectKey, decoded, { httpMetadata: { contentType: type } });
  } catch {
    return { status: 503, error: "附件还没打开" };
  }
  const next = { description: parsed.description, attachment: { contentType: type, size: decoded.length, objectKey } };
  return { body: new TextEncoder().encode(JSON.stringify(next)), objectKey };
}

/** The stored bytes for a viewer already allowed to open them. */
export async function attachmentResponse(bucket, contentType, objectKey) {
  let hit;
  try { hit = await bucket.get(objectKey); } catch { return refused(503); }
  if (!hit) return refused(404);
  const bytes = new Uint8Array(await hit.arrayBuffer());
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", "private, no-store");
  headers.set("content-disposition", contentType === "application/pdf" ? "attachment" : "inline");
  return new Response(bytes, { status: 200, headers });
}

function refused(status) {
  const error = status === 404 ? "not found" : status === 503 ? "附件还没打开" : "upstream unavailable";
  return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}
