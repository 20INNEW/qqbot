// Shared request contract for scheduler (#333, #1742). Only member-refresh trigger remains.

import { MEMBER_REFRESH } from "./catalog.js";

export const SCHEDULER_HEADER = "x-scheduler-key";

const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

export async function sameSecret(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected) return false;
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function exactKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => present.includes(key));
}

export function parseTrigger(body) {
  if (!exactKeys(body, ["task"])) return null;
  if (body.task !== MEMBER_REFRESH.id) return null;
  return { task: body.task };
}
