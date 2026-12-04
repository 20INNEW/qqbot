// #869: the production bot hands a cloud group's release note to the group Worker through here. Off unless
// RELEASE_ANNOUNCE_KEY is set (secret, at least 32 characters, the bot's releaseAnnounceKey); the key opens this path
// and nothing else. This Worker only checks the key and forwards the body through GROUP_JOBS: the group Worker checks
// the note, keeps the D1 ledger and sends (src/group-agent/release-announce.ts). Never proxied to the origin.
import {
  RELEASE_ANNOUNCE_BODY_MAX, RELEASE_ANNOUNCE_JOB_PATH, RELEASE_ANNOUNCE_KEY_HEADER, RELEASE_ANNOUNCE_PATH, releaseAnswer,
} from "../../src/release-announcement-protocol.js";

export { RELEASE_ANNOUNCE_PATH };

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

async function sameKey(presented, key) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([presented, key].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * The group Worker's answer, or 502 when there is none. The bot asks again after a 502 or a timeout: the D1 row,
 * not this Worker, decides whether anything is sent, so a repeated request cannot send twice.
 */
export async function handleReleaseAnnounce(request, env) {
  const host = new URL(request.url).hostname.toLowerCase();
  const allowed = String(env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const key = env.RELEASE_ANNOUNCE_KEY || "";
  if (!allowed.includes(host) || key.length < 32) return reply(404, { error: "not found" });
  if (request.method !== "POST") return reply(405, { error: "method not allowed" });
  if (!(await sameKey(request.headers.get(RELEASE_ANNOUNCE_KEY_HEADER) || "", key))) return reply(403, { error: "forbidden" });
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > RELEASE_ANNOUNCE_BODY_MAX) return reply(413, { error: "payload too large" });
  const body = await request.text();
  if (body.length > RELEASE_ANNOUNCE_BODY_MAX) return reply(413, { error: "payload too large" });
  if (typeof env.GROUP_JOBS?.fetch !== "function") return reply(503, { error: "group worker unbound" });
  let answer;
  try {
    const res = await env.GROUP_JOBS.fetch(new Request(`https://group-jobs${RELEASE_ANNOUNCE_JOB_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }));
    if (res.status === 400) return reply(400, { error: "bad request" });
    answer = res.ok ? releaseAnswer(await res.json().catch(() => undefined)) : undefined;
  } catch (error) {
    console.error({ event: "release_announce_failed", reason: String(error?.name || "Error") });
    return reply(502, { error: "group worker unreachable" });
  }
  if (!answer) {
    console.error({ event: "release_announce_failed", reason: "answer" });
    return reply(502, { error: "group worker unreachable" });
  }
  console.log({ event: "release_announce", status: answer.status });
  return reply(200, answer);
}
