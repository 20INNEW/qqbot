// #1132: GET /api/version. The commit comes from the deploy (scripts/deploy.mjs sets GIT_COMMIT), the id,
// tag and timestamp from the version_metadata binding. Not /api/public/meta, whose commit is the origin process's HEAD.
const SHA = /^[0-9a-f]{40}$/;

export function versionInfo(env) {
  const meta = env.CF_VERSION_METADATA ?? {};
  const fromVar = typeof env.GIT_COMMIT === "string" ? env.GIT_COMMIT.trim().toLowerCase() : "";
  const tag = typeof meta.tag === "string" && meta.tag ? meta.tag : undefined;
  const commit = SHA.test(fromVar) ? fromVar : tag && SHA.test(tag.toLowerCase()) ? tag.toLowerCase() : "";
  const out = { commit, versionId: typeof meta.id === "string" ? meta.id : "" };
  if (tag) out.versionTag = tag;
  if (typeof meta.timestamp === "string" && meta.timestamp) out.deployedAt = meta.timestamp;
  return out;
}

/**
 * #1579: with a database the answer also says whether the schema has caught up, so a deploy can be checked in one
 * request. Only counts, never table names; absent when unknown (no DB, no d1_migrations table).
 */
export async function handleVersion(request, env) {
  const out = versionInfo(env);
  const { missingMigrations } = await import("./migrations-check.js");
  const state = await missingMigrations(env);
  if (state) out.migrations = { expected: state.expected, missing: state.missing.length };
  return Response.json(out, request.method === "HEAD" ? { status: 200 } : undefined);
}
