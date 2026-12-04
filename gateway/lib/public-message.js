// The one rule for which public_messages rows the /qa page may show (#1235). The projection route presents
// messages through it, and the recent-Q&A lookup (src/web-agent/edge-search.ts) uses it to recommend only
// links the page opens, so the two cannot drift apart.
import { cleanPublicText, publicRisk } from "../../src/dashboard/public-sanitizer.js";

export const HEX24 = /^[0-9a-f]{24}$/;

export function validMessage(row) {
  if (!HEX24.test(row.id) || (row.role !== "user" && row.role !== "bot")) return undefined;
  if (row.role === "user" && !/^群友\d{1,6}$/.test(row.speaker)) return undefined;
  if (row.role === "bot" && row.speaker !== "bot") return undefined;
  if (!Number.isFinite(Date.parse(row.t)) || publicRisk(row.text)) return undefined;
  return { id: row.id, t: row.t, role: row.role, speaker: row.speaker, text: cleanPublicText(row.text) };
}
