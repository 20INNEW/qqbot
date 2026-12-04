/**
 * Output filter: internal paths, credentials, bot tokens and email addresses in free text.
 * No imports, so the bot (src/guard.ts re-exports it) and the group Worker (#334, dashboard ingest)
 * run the same copy.
 */
const FILTERS: Array<[RegExp, string | ((match: string) => string)]> = [
  [/\/(Users|home)\/[\w.\-]+[^\s，。)】]*/g, "[内部路径]"],
  [/\b(?:sk|rk|re|cf|ghp|gho|xox)[-_][A-Za-z0-9_-]{10,}/g, "[凭证]"],
  [/\d{6,12}:[A-Za-z0-9_-]{30,}/g, "[token]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => (m.includes("example") ? m : "[邮箱]")],
];

export function filterOutput(text: string): string {
  let out = text;
  for (const [re, rep] of FILTERS) out = typeof rep === "string" ? out.replace(re, rep) : out.replace(re, rep);
  return out;
}
