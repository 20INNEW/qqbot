/**
 * The cloud group's own settings in D1 (#876): the admin's corrections (group_corrections), the group's model
 * (group_models) and its entertainment switch (group_prompt_state 'entertainment:<group>'). D1 is the copy that
 * counts for cloud groups; the bot syncs corrections both ways and only seeds the other two
 * (src/dashboard/prompt-state-copy.ts).
 */
import type { SqlDb } from "../db/sql.js";
import { getKv, setKv } from "../db/kv-state.js";
import { CORRECTION_CHARS, MAX_PENDING_RULES, correctionId } from "../corrections-text.js";
import { MODEL_ALIASES, storedAlias } from "../model-aliases.js";
import { GROUP_API_MODELS } from "./catalog.js";
import { PROMPT_STATE_NAMESPACE, entertainmentKey } from "./prompt.js";

export const CORRECTIONS_TABLE = "group_corrections";
export const GROUP_MODELS_NAMESPACE = "group_models";


/**
 * Add one pending rule (#1156), or "full" at MAX_PENDING_RULES: one statement, so two admins at once cannot both pass
 * the count, and nothing is evicted. The same entry twice is one row. Needs 0052 (the kind column).
 */
export async function addCorrection(sql: SqlDb, text: string, now: number): Promise<"saved" | "full"> {
  const entry = { t: new Date(now).toISOString(), text: text.slice(0, CORRECTION_CHARS) };
  const id = await correctionId(entry);
  const { changes } = await sql.prepare(`INSERT INTO ${CORRECTIONS_TABLE} (id, t, text, kind) SELECT ?, ?, ?, 'rule'
    WHERE (SELECT count(*) FROM ${CORRECTIONS_TABLE} WHERE kind = 'rule') < ? ON CONFLICT(id) DO NOTHING`).bind(id, entry.t, entry.text, MAX_PENDING_RULES).run();
  if (changes) return "saved";
  return await sql.prepare(`SELECT 1 AS found FROM ${CORRECTIONS_TABLE} WHERE id = ?`).bind(id).first() ? "saved" : "full";
}

export interface AliasModel { alias: string; provider: string; id: string }

/** Aliases the group loop can run: the bot's table, limited to the API catalog (no Codex subscriptions). */
export function cloudModels(): AliasModel[] {
  return MODEL_ALIASES.filter(m => GROUP_API_MODELS.some(c => c.provider === m.provider && c.id === m.id)).map(m => ({ alias: m.alias, provider: m.provider, id: m.id }));
}

/** A stored alias (a group row, the copied entertainment model): a retired one reads as its replacement (#988). */
const byAlias = (alias: unknown): AliasModel | undefined => typeof alias === "string" ? MODEL_ALIASES.find(m => m.alias === storedAlias(alias.trim().toLowerCase())) : undefined;

/** The admin page's "follow the default" row (src/model-settings.ts GROUP_DEFAULT_ALIAS; not imported to avoid a cycle). */
const GROUP_DEFAULT_ALIAS = "default";

/**
 * undefined when the group has no row, or its row is the admin page's "follow the default" marker (#960); "invalid"
 * when the stored alias is not in the table.
 */
export async function readGroupModel(sql: SqlDb, groupId: number): Promise<AliasModel | "invalid" | undefined> {
  const alias = await getKv(sql, GROUP_MODELS_NAMESPACE, String(groupId));
  if (!alias || alias === GROUP_DEFAULT_ALIAS) return undefined;
  return byAlias(alias) ?? "invalid";
}

export async function writeGroupModel(sql: SqlDb, groupId: number, alias: string, now: number): Promise<void> {
  await setKv(sql, GROUP_MODELS_NAMESPACE, String(groupId), alias, new Date(now).toISOString());
}

export async function writeEntertainment(sql: SqlDb, groupId: number, enabled: boolean, now: number): Promise<void> {
  await setKv(sql, PROMPT_STATE_NAMESPACE, entertainmentKey(groupId), enabled ? "1" : "0", new Date(now).toISOString());
}

/** groupPolicies.<group>.entertainmentModel on the bot, copied in the policy row; undefined when not declared or unknown. */
export function entertainmentAlias(models: Record<string, string> | undefined, groupId: number): AliasModel | undefined {
  return byAlias(models?.[String(groupId)]);
}

/**
 * The model of this turn, the bot's readCurrentModel for a group: the group's row, else the environment's default
 * model from the admin page (#960), else the router's selection; while entertainment is on, the declared
 * entertainment model instead.
 */
export function turnModel(input: {
  record: AliasModel | "invalid" | undefined;
  routed?: { provider: string; id: string };
  defaultModel?: { provider: string; id: string };
  entertainment: boolean;
  entertainmentModel?: AliasModel;
}): { provider: string; id: string } | undefined {
  if (input.entertainment && input.entertainmentModel) return { provider: input.entertainmentModel.provider, id: input.entertainmentModel.id };
  if (input.record && input.record !== "invalid") return { provider: input.record.provider, id: input.record.id };
  return input.defaultModel ?? input.routed;
}
