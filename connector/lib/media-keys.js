// R2 object keys for chat images and files (#329). Group-file bytes use the same
// key #331 uses: `group-files/<groupId>/<sha256>`. Do not widen the grammar or skip
// the scope check; another scope's key is not found.

/** Decimal id, no leading zero. Group ids and user ids share this shape. */
export const SCOPE_ID = /^[1-9][0-9]{0,19}$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

export const MEDIA_PREFIX = Object.freeze({
  groupFile: "group-files",
  groupImage: "group-images",
  privateFile: "private-files",
  privateImage: "private-images",
});

/** Native reader cap. The 50MB archive threshold stays on the archiver. */
export const FILE_BYTES = 25_000_000;
/** Same cap as src/vision.ts. */
export const IMAGE_BYTES = 15 * 1024 * 1024;
/** Chat images stop being readable after this. Group files have no expiry here (#331). */
export const IMAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PREFIX_ROLE = Object.freeze({
  [MEDIA_PREFIX.groupFile]: { family: "group", role: "file" },
  [MEDIA_PREFIX.groupImage]: { family: "group", role: "image" },
  [MEDIA_PREFIX.privateFile]: { family: "private", role: "file" },
  [MEDIA_PREFIX.privateImage]: { family: "private", role: "image" },
});

export function scopeIdOk(id) {
  return typeof id === "string" && SCOPE_ID.test(id);
}

/**
 * @returns {{ prefix: string, scopeId: string, sha256: string, family: "group"|"private", role: "file"|"image" } | null}
 */
export function parseMediaKey(key) {
  if (typeof key !== "string" || key.length > 120) return null;
  const parts = key.split("/");
  if (parts.length !== 3) return null;
  const [prefix, scopeId, sha256] = parts;
  const meta = PREFIX_ROLE[prefix];
  if (!meta || !scopeIdOk(scopeId) || !SHA256_HEX.test(sha256)) return null;
  return { prefix, scopeId, sha256, family: meta.family, role: meta.role };
}

export function mediaObjectKey(kind, scopeId, sha256) {
  const prefix = MEDIA_PREFIX[kind];
  if (!prefix || !scopeIdOk(scopeId) || !SHA256_HEX.test(sha256)) return null;
  return `${prefix}/${scopeId}/${sha256}`;
}

/** True only when the key's scope segment is this caller. A mismatch is not found. */
export function mediaKeyAllowed(key, scope) {
  const parsed = parseMediaKey(key);
  if (!parsed || !scope || (scope.kind !== "group" && scope.kind !== "private")) return false;
  return parsed.family === scope.kind && parsed.scopeId === scope.id;
}

/** `role` is "file" or "image". Omit it to allow either role inside the scope. */
export function mediaKeyMatches(key, scope, role) {
  const parsed = parseMediaKey(key);
  if (!parsed || !mediaKeyAllowed(key, scope)) return false;
  return role === undefined || parsed.role === role;
}

export function byteLimit(kind) {
  if (kind === "groupImage" || kind === "privateImage") return IMAGE_BYTES;
  if (kind === "groupFile" || kind === "privateFile") return FILE_BYTES;
  return 0;
}
