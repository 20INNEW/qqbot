// The bot → site Worker → group Worker hand-off of a release note for a cloud group (#869).
// Plain JavaScript so the gateway's node tests and the Worker import the same values without a TypeScript loader.

/** The site Worker's endpoint. Unset RELEASE_ANNOUNCE_KEY is 404, and the path is never proxied to the origin. */
export const RELEASE_ANNOUNCE_PATH = "/api/internal/release-announcement";
export const RELEASE_ANNOUNCE_KEY_HEADER = "x-qqbot-release-announce-key";
/** The group Worker's path, reached only through the site Worker's GROUP_JOBS service binding. */
export const RELEASE_ANNOUNCE_JOB_PATH = "/release/announce";
/** One note is at most 150 characters; the request is that plus an id, a commit and a group number. */
export const RELEASE_ANNOUNCE_BODY_MAX = 4096;

/**
 * What the cloud did with one note for one group:
 * - sent: the D1 row is `sent` (now, or already before);
 * - held: a row is there that may not be attempted (`sending`, or the immutable id changed);
 * - failed: definitely not sent (the routing object answered REJECTED, NOT_CONNECTED or REFUSED); asking again may send;
 * - unknown: sent without a usable ACK; the row stays `sending` and is never retried;
 * - refused: nothing written and nothing sent (no target, wrong group, invalid note, unbound).
 */
export const RELEASE_ANSWER_STATUSES = ["sent", "held", "failed", "unknown", "refused"];
const REASON = /^[a-z_]{1,40}$/;

/** The answer as both sides read it: a status and an optional reason code, nothing else. Undefined when malformed. */
export function releaseAnswer(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !RELEASE_ANSWER_STATUSES.includes(body.status)) return undefined;
  return typeof body.reason === "string" && REASON.test(body.reason) ? { status: body.status, reason: body.reason } : { status: body.status };
}
