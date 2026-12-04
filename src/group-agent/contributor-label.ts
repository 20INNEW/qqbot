/**
 * POST /contributors/label {qqId}: the pseudonym ("群友N") this QQ id already has, or null (#858). Only reachable
 * through the dashboard Worker's GROUP_JOBS service binding, like /content/run. The dashboard Worker needs it for
 * the signed-in member's own attribution and level settings; the pseudonym secret stays here.
 * Read only: never assigns a number, like the origin's existingPseudonym. The QQ id is never logged or returned.
 */
import { d1Sql, type D1Like } from "../db/sql.js";
import { READ_PSEUDONYM } from "../dashboard/pseudonym-d1.js";
import { pseudonymHashAsync, pseudonymLabel } from "../dashboard/message-rules.js";

export const CONTRIBUTOR_LABEL_PATH = "/contributors/label";

export interface ContributorLabelEnv {
  DB?: D1Like;
  DASHBOARD_PSEUDONYM_SECRET?: string;
}

export async function handleContributorLabel(request: Request, env: ContributorLabelEnv): Promise<Response> {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (request.method !== "POST") return reply(404, { error: "not_found" });
  const text = await request.text();
  let body: unknown;
  try { body = text.length <= 256 ? JSON.parse(text) : undefined; } catch { body = undefined; }
  const qqId = (body as { qqId?: unknown } | undefined)?.qqId;
  if (!body || typeof body !== "object" || Object.keys(body).length !== 1 || !Number.isSafeInteger(qqId) || (qqId as number) <= 0) return reply(400, { error: "invalid" });
  const secret = env.DASHBOARD_PSEUDONYM_SECRET;
  if (!env.DB || typeof secret !== "string" || secret.length < 16) return reply(503, { error: "unavailable" });
  const row = await d1Sql(env.DB).prepare(READ_PSEUDONYM).bind(await pseudonymHashAsync(secret, qqId as number)).first<{ seq: number }>();
  return reply(200, { label: row ? pseudonymLabel(Number(row.seq)) : null });
}
