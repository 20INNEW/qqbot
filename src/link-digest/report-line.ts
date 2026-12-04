/** #1333: the daily report's「今天大家在读」line. Only the daily report carries it, not the home page or the search page. No Node imports. */
import type { SqlDb } from "../db/sql.js";
import { LinkDigestStore, publicSnippet } from "./store.js";

const TITLE_SHOWN = 30;

/**
 * One line naming the links this group had the bot read most on `day` (a report-calendar date), or undefined when there were
 * none or the read failed. A failed read must never keep the report from being sent.
 */
export async function readingLine(sql: SqlDb, groupId: string, day: string): Promise<string | undefined> {
  try {
    const top = await new LinkDigestStore(sql).topForDay(groupId, day, 3);
    if (!top.length) return undefined;
    const names = top.map(link => {
      const title = publicSnippet(link.title, TITLE_SHOWN) || new URL(link.url).hostname;
      return link.asks > 1 ? `${title}（${link.asks} 次）` : title;
    });
    return `今天大家在读：${names.join("、")}`;
  } catch { return undefined; }
}
