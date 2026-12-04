// Attribution (#734) and levels (#741) on the public routes the Worker answers (#815). The response building is
// the origin's own (src/dashboard/attribution-core.ts, src/contributors/public-levels.ts); this file only reads
// who is shown by name, whose level is hidden, and the copied levels.
import { citedMostBy, NO_ATTRIBUTIONS } from "../../src/dashboard/attribution-core.js";
import { levelMap, NO_LEVELS, weeklyLevelUps } from "../../src/contributors/public-levels.js";
import { DEFAULT_THRESHOLDS } from "../../src/contributors/levels.js";
import { cached } from "./projection-cache.js";

// Read on every request, from the live settings and bindings: turning attribution off, unbinding QQ or hiding a
// level shows on the next response. A label counts only while its QQ id is the account's current binding.
// Driven from the partial indexes contributor_profiles_attr_on and contributor_profiles_level_hidden.
export const PEOPLE = `SELECT 'name' AS what, contributor_profiles.label, contributor_profiles.attribution_name AS name, contributor_profiles.attribution_link AS link
  FROM contributor_profiles
  CROSS JOIN qq_bindings ON qq_bindings.user_id = contributor_profiles.account_id AND qq_bindings.status = 'bound' AND qq_bindings.qq_id = contributor_profiles.qq_id
  WHERE contributor_profiles.attribution_enabled = 1 AND contributor_profiles.label IS NOT NULL AND contributor_profiles.attribution_name IS NOT NULL
  UNION ALL SELECT 'hidden' AS what, contributor_profiles.label, NULL, NULL
  FROM contributor_profiles
  CROSS JOIN qq_bindings ON qq_bindings.user_id = contributor_profiles.account_id AND qq_bindings.status = 'bound' AND qq_bindings.qq_id = contributor_profiles.qq_id
  WHERE contributor_profiles.level_hidden = 1 AND contributor_profiles.label IS NOT NULL`;

/** Levels change every six hours at most. Hidden ones are filtered per request, so this cache never shows one. */
const LEVELS_TTL_MS = 60_000;

const NONE = Object.freeze({ attr: NO_ATTRIBUTIONS, levels: NO_LEVELS, snapshot: undefined });

/** The copied levels in the snapshot shape the origin's functions read (rank, months, rankedUpOn). Undefined when empty. */
function copiedLevels(sql, now) {
  return cached(sql, "contributor-levels", String(Math.floor(now / LEVELS_TTL_MS)), async () => {
    const rows = await sql.prepare("SELECT label, rank, months, ranked_up_on FROM contributor_stats WHERE rank > 0").all();
    if (!rows.length) return undefined;
    const members = {};
    for (const row of rows) members[row.label] = { rank: row.rank, months: row.months, ...(row.ranked_up_on ? { rankedUpOn: row.ranked_up_on } : {}) };
    return { version: 1, computedAt: "", thresholds: [...DEFAULT_THRESHOLDS], members };
  });
}

/**
 * Who is shown by name and which levels show, for this request. A failed read names nobody and shows no level:
 * without the hidden list, showing levels could show one somebody hid.
 */
export async function contributorView(sql, now = Date.now()) {
  const attr = new Map();
  const hidden = new Set();
  try {
    for (const row of await sql.prepare(PEOPLE).all()) {
      if (row.what === "name") attr.set(row.label, { name: row.name, link: row.link ?? null });
      else hidden.add(row.label);
    }
  } catch (error) {
    console.error({ event: "public_contributors_failed", reason: String(error?.name || "Error") });
    return NONE;
  }
  let snapshot;
  try { snapshot = await copiedLevels(sql, now); } catch { snapshot = undefined; }
  return { attr, levels: levelMap(snapshot, hidden), snapshot };
}

/**
 * The weekly report's 「本周被引用最多的发言」 and 「本周升级的人」, in the origin's order and on the same conditions.
 * `entries` and `conversations` are what this visitor may see; `show` presents a conversation for them.
 */
export async function weeklySections(items, people, { entries, conversations, show, day }) {
  if (!items.some((item) => item.kind === "weekly")) return items;
  let out = items;
  if (people.attr.size) {
    let visible;
    try { visible = await entries(); } catch { visible = undefined; }
    if (visible) out = out.map((item) => item.kind === "weekly" ? { ...item, citedMost: citedMostBy(day, item, visible, conversations, people.attr, show) } : item);
  }
  const snapshot = people.snapshot;
  if (!snapshot) return out;
  const hidden = new Set(Object.keys(snapshot.members).filter((who) => !people.levels.has(who)));
  return out.map((item) => {
    if (item.kind !== "weekly") return item;
    const ups = weeklyLevelUps(snapshot, item, people.attr, hidden);
    return ups.named.length || ups.others ? { ...item, levelUps: ups } : item;
  });
}
