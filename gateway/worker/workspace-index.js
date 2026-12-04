// #735: each bound member's "我的问答" object in R2 (SESSION_BUCKET), read by workspace-route.js.
// Merges workspace/v1/ (legacy) and workspace/cloud/v1/ (cloud groups, written by group-agent).
import {
  WORKSPACE_INDEX_PATH, cloudIndexKey, indexKey, mergeMemberIndexes, parseMemberIndex,
} from "../../src/accounts/workspace-index.js";

export { WORKSPACE_INDEX_PATH };

async function readObject(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) return undefined;
  try { return parseMemberIndex(JSON.parse(await obj.text())); } catch { return undefined; }
}

/**
 * The member's questions: the legacy object and, #334 第 7 项, the group Worker's object for the cloud groups
 * (src/accounts/cloud-workspace.ts), each only when it was built for `qq` (the digest of the QQ bound now).
 * Undefined when neither is there or matches.
 */
export async function readMemberIndex(bucket, userId, qq) {
  const both = await Promise.all([readObject(bucket, indexKey(userId)), readObject(bucket, cloudIndexKey(userId))]);
  return mergeMemberIndexes(both.filter((index) => index && index.qq === qq));
}
