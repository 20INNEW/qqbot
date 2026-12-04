// /.well-known/agent-skills (#1619). On only where /mcp is on. The body does not depend on User-Agent.
// A download count is by path, after the response is built; a failed write does not change the body.
import { createHash } from "node:crypto";
import {
  SKILL_CACHE_SECONDS, SKILL_FILE_PATH, SKILL_INDEX_BODY, SKILL_INDEX_PATH, SKILL_MD, SKILL_SHA256, SKILL_ZIP, SKILL_ZIP_PATH,
} from "../lib/agent-skills.js";

const sha = (body) => createHash("sha256").update(body).digest("hex");
const FILES = new Map([
  [SKILL_INDEX_PATH, { type: "application/json; charset=utf-8", body: SKILL_INDEX_BODY, etag: sha(SKILL_INDEX_BODY) }],
  [SKILL_FILE_PATH, { type: "text/markdown; charset=utf-8", body: SKILL_MD, etag: SKILL_SHA256 }],
  [SKILL_ZIP_PATH, { type: "application/zip", body: SKILL_ZIP, etag: sha(SKILL_ZIP), filename: "jiajia.zip" }],
]);

const text = (status, body, extra = {}) => new Response(body, {
  status, headers: { "content-type": "text/plain; charset=utf-8", ...extra },
});

function countDownload(env, ctx, pathname) {
  const waitUntil = typeof ctx?.waitUntil === "function" ? ctx.waitUntil.bind(ctx) : undefined;
  if (!waitUntil || !env?.DB) return;
  waitUntil((async () => {
    const { d1Sql } = await import("../../src/db/sql.js");
    const { recordSkillDownload } = await import("../../src/mcp/usage-stats.js");
    await recordSkillDownload(d1Sql(env.DB), pathname, Date.now());
  })().catch((e) => console.error({ event: "skill_download_count_failed", reason: String(e?.name || "Error") })));
}

/** enabled is the same gate as the /mcp page (MCP_ENABLED and ALLOWED_HOSTS). */
export function handleAgentSkills(request, env, ctx, enabled) {
  const { pathname } = new URL(request.url);
  if (!enabled) return text(404, "not found");
  if (!["GET", "HEAD"].includes(request.method)) return text(405, "method not allowed", { allow: "GET, HEAD" });
  const file = FILES.get(pathname);
  if (!file) return text(404, "not found");
  if (request.method === "GET") countDownload(env, ctx, pathname);
  const headers = {
    "content-type": file.type,
    "cache-control": `public, max-age=${SKILL_CACHE_SECONDS}`,
    "access-control-allow-origin": "*",
    etag: `"${file.etag}"`,
  };
  if (file.filename) headers["content-disposition"] = `attachment; filename="${file.filename}"`;
  return new Response(request.method === "HEAD" ? null : file.body, { status: 200, headers });
}
