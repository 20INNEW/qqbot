// #329: image and file bytes go through this Worker's R2 binding. The routing DO is not
// involved. Callers do not get a presigned URL. Staging wrangler declares MEDIA_BUCKET;
// this file does not create the bucket.
import { authorized, validKeys } from "../lib/http-auth.js";
import { byteLimit, mediaKeyMatches, mediaObjectKey, parseMediaKey, scopeIdOk } from "../lib/media-keys.js";

const KINDS = new Set(["groupFile", "groupImage", "privateFile", "privateImage"]);

const empty = (status) => new Response(null, { status, headers: { "cache-control": "no-store" } });
const problem = (status, error) => new Response(JSON.stringify({ error }), {
  status,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
});

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readBody(request, max) {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d{1,16}$/.test(declared) || Number(declared) > max || Number(declared) < 1)) return { error: 413 };
  if (!request.body) return { error: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return { error: 413 };
    }
    chunks.push(value);
  }
  if (total < 1) return { error: 400 };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes };
}

function scopeOf(request) {
  const id = request.headers.get("x-qqbot-media-scope") || "";
  const kind = request.headers.get("x-qqbot-media-scope-kind") || "";
  if ((kind !== "group" && kind !== "private") || !scopeIdOk(id)) return null;
  return { kind, id };
}

/**
 * PUT stores bytes under the content hash. GET/DELETE require the caller's scope to
 * match the key. Private files are removed on a successful read. Chat images and group
 * files are retained permanently (no automatic expiry or delete-on-read) for evals and replay.
 */
export async function handleMedia(request, env, deps = {}) {
  const now = deps.now ?? Date.now;
  const keys = validKeys(env);
  if (!keys.length) return empty(503);
  if (!(await authorized(request, keys))) return empty(401);
  const bucket = env.MEDIA_BUCKET;
  if (!bucket || typeof bucket.put !== "function" || typeof bucket.get !== "function" || typeof bucket.delete !== "function") return empty(503);

  if (request.method === "PUT") return put(request, bucket, now);
  if (request.method === "GET") return get(request, bucket, now);
  if (request.method === "DELETE") return remove(request, bucket);
  return empty(405);
}

async function put(request, bucket, now) {
  const kind = request.headers.get("x-qqbot-media-kind") || "";
  const scopeId = request.headers.get("x-qqbot-media-scope") || "";
  if (!KINDS.has(kind) || !scopeIdOk(scopeId)) return problem(400, "bad_request");
  const limit = byteLimit(kind);
  const body = await readBody(request, limit);
  if (body.error) return body.error === 413 ? problem(413, "too_large") : problem(400, "bad_request");
  const sha256 = await sha256Hex(body.bytes);
  const claimed = request.headers.get("x-qqbot-media-sha256");
  if (claimed !== null && claimed !== sha256) return problem(400, "bad_request");
  const key = mediaObjectKey(kind, scopeId, sha256);
  if (!key) return problem(400, "bad_request");
  const customMetadata = { sha256, kind };
  await bucket.put(key, body.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata,
  });
  return new Response(JSON.stringify({ r2Key: key, sha256, size: body.bytes.byteLength }), {
    status: 201,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function load(request, bucket, now) {
  const key = request.headers.get("x-qqbot-media-key") || "";
  const scope = scopeOf(request);
  const parsed = parseMediaKey(key);
  if (!scope || !parsed || !mediaKeyMatches(key, scope)) return { status: 404 };
  const object = await bucket.get(key);
  if (!object) return { status: 404 };
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (parsed.role === "file" && parsed.family === "private") await bucket.delete(key);
  return { status: 200, bytes, sha256: parsed.sha256 };
}

async function get(request, bucket, now) {
  const loaded = await load(request, bucket, now);
  if (loaded.status !== 200) return empty(loaded.status);
  return new Response(loaded.bytes, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(loaded.bytes.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-qqbot-media-sha256": loaded.sha256,
    },
  });
}

async function remove(request, bucket) {
  const key = request.headers.get("x-qqbot-media-key") || "";
  const scope = scopeOf(request);
  if (!scope || !mediaKeyMatches(key, scope)) return empty(404);
  const object = await bucket.get(key);
  if (!object) return empty(404);
  await bucket.delete(key);
  return empty(204);
}
