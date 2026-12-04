/**
 * The cloud group's system prompt, the same as the bot's for a bot group (src/group-chat-prompt.ts). The admin lists
 * are copied into D1 `group_prompt_state` by the bot every minute (src/dashboard/prompt-state-copy.ts). The
 * corrections (`group_corrections`) and each cloud group's entertainment switch are written here too (#876) and
 * count from D1; the bot syncs the first and only seeds the second. This reads them per turn.
 */
import type { SqlDb } from "../db/sql.js";
import { getKvNamespace } from "../db/kv-state.js";
import { groupChatPrompt, type GroupPromptPolicy } from "../group-chat-prompt.js";
import { modelAwarenessPrompt, modelAwarenessText, publicName } from "../model-awareness-text.js";
import { correctionsText, type Correction } from "../corrections-text.js";
import { renderDreamPersona } from "../dream/sanitize.js";
import { readDreamPersona } from "../dream/store.js";
import type { RefusalPolicy } from "./refusals.js";

export const PROMPT_STATE_NAMESPACE = "group_prompt";
/** Rendered corrections from a bot without the #876 sync. Read only while group_corrections is empty. */
export const CORRECTIONS_KEY = "corrections";
export const POLICY_KEY = "policy";
export const entertainmentKey = (groupId: number | string) => `entertainment:${groupId}`;

export interface PromptState {
  corrections: string;
  policy: GroupPromptPolicy;
  /** Group id → switch. A group without a row is off, as on the bot. */
  entertainment: Record<string, boolean>;
  /** The bot's groupRuntime.protected (its refusal groups), when the copy carries it (#881). */
  protectedGroups?: number[];
  /** Group id → groupPolicies.<group>.entertainmentModel from the bot config, copied in the policy row. */
  entertainmentModels?: Record<string, string>;
  /** groupRuntime.protected and groupRefusalAutoPenaltyEnabled from the bot config (#878). Missing: no refusal groups. */
  refusal?: RefusalPolicy;
  /** #1718: rendered dream_persona overlay when present in D1. */
  dreamPersona?: string;
}

const ids = (value: unknown): number[] => Array.isArray(value) ? value.filter((id): id is number => Number.isSafeInteger(id) && id > 0) : [];

export function parsePolicy(raw: string | undefined): GroupPromptPolicy {
  let value: any;
  try { value = raw ? JSON.parse(raw) : {}; } catch { value = {}; }
  const groupAdmins: Record<string, number[]> = {};
  if (value?.groupAdmins && typeof value.groupAdmins === "object" && !Array.isArray(value.groupAdmins)) {
    for (const [group, list] of Object.entries(value.groupAdmins)) groupAdmins[group] = ids(list);
  }
  return { admins: ids(value?.admins), groups: ids(value?.groups), groupAdmins };
}

/** The policy row's protected groups, or undefined when an older copy did not write them. */
export function parseProtectedGroups(raw: string | undefined): number[] | undefined {
  let value: any;
  try { value = raw ? JSON.parse(raw) : {}; } catch { return undefined; }
  return Array.isArray(value?.protectedGroups) ? ids(value.protectedGroups) : undefined;
}

/**
 * Whether a group reads quotes like the bot's refusal groups (#881). Unknown (no state, or a copy without the
 * list) is protected: the restrictive side, as for the admin lists.
 */
export function protectedGroup(state: PromptState | undefined, groupId: string): boolean {
  return state?.protectedGroups === undefined || state.protectedGroups.includes(Number(groupId));
}

function parseRefusal(raw: string | undefined): RefusalPolicy {
  let value: any;
  try { value = raw ? JSON.parse(raw)?.refusal : undefined; } catch { value = undefined; }
  return { groups: ids(value?.groups), autoPenalty: value?.autoPenalty === true };
}

function parseEntertainmentModels(raw: string | undefined): Record<string, string> {
  let value: any;
  try { value = raw ? JSON.parse(raw)?.entertainmentModels : undefined; } catch { value = undefined; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((pair): pair is [string, string] => /^[1-9][0-9]*$/.test(pair[0]) && typeof pair[1] === "string"));
}

/**
 * The pending rules (#1156): group_corrections rows of kind 'rule', oldest first. Before 0052 has no kind column every
 * row is a rule. Throws when the table cannot be read at all (no 0031). `columns` is "t, text" or "id, t, text".
 */
export async function pendingRules<T extends object>(sql: SqlDb, columns: "t, text" | "id, t, text"): Promise<T[]> {
  try { return await sql.prepare(`SELECT ${columns} FROM group_corrections WHERE kind = 'rule' ORDER BY t, id`).all<T>(); }
  catch { return await sql.prepare(`SELECT ${columns} FROM group_corrections ORDER BY t, id`).all<T>(); }
}

/** Every row of the namespace, or undefined when it cannot be read (the namespace is a few dozen rows). */
export async function readPromptState(sql: SqlDb): Promise<PromptState | undefined> {
  let entries: Record<string, string>;
  try { entries = await getKvNamespace(sql, PROMPT_STATE_NAMESPACE); }
  catch { return undefined; }
  const byKey = new Map(Object.entries(entries));
  const entertainment: Record<string, boolean> = {};
  for (const [key, value] of byKey) if (key.startsWith("entertainment:")) entertainment[key.slice("entertainment:".length)] = value === "1";
  let list: Correction[] = [];
  // Before migration 0031 the table is missing; the rendered key is the only copy then.
  try { list = await pendingRules<Correction>(sql, "t, text"); } catch { list = []; }
  const corrections = list.length ? correctionsText(list) : byKey.get(CORRECTIONS_KEY) ?? "";
  const protectedGroups = parseProtectedGroups(byKey.get(POLICY_KEY));
  const dream = renderDreamPersona(await readDreamPersona(sql));
  return { corrections, policy: parsePolicy(byKey.get(POLICY_KEY)), entertainment, entertainmentModels: parseEntertainmentModels(byKey.get(POLICY_KEY)), refusal: parseRefusal(byKey.get(POLICY_KEY)), ...(protectedGroups ? { protectedGroups } : {}), ...(dream ? { dreamPersona: dream } : {}) };
}

/**
 * The prompt for one asker in one group. Without the copied state (table empty or unreadable) there are no
 * corrections, entertainment is off and nobody is an admin: the restrictive side, like the bot on a corrupt file.
 * `tools`: the names this turn offers (#1155); the persona then notes only those. Without it, the bot's full persona.
 */
export function groupSystemPrompt(state: PromptState | undefined, groupId: string, userId: string | undefined, tools?: readonly string[]): string {
  const group = Number(groupId);
  const asker = Number(userId);
  return groupChatPrompt({
    corrections: state?.corrections ?? "",
    entertainment: state?.entertainment[String(group)] === true,
    policy: state?.policy ?? { admins: [], groups: [] },
    groupId: Number.isSafeInteger(group) ? group : 0,
    userId: Number.isSafeInteger(asker) ? asker : 0,
    ...(tools ? { tools } : {}),
    ...(state?.dreamPersona ? { dreamPersona: state.dreamPersona } : {}),
  });
}

/** The bot appends this per attempt (model-awareness.ts); a cloud group is always an authorized group. */
export function withModelIdentity(system: string, model: { provider: string; id: string }): string {
  return system + modelAwarenessPrompt(modelAwarenessText(publicName(model), false));
}
