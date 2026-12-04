import { DEEPSEEK_OFFICIAL_PROVIDER, DEEPSEEK_V41_MODEL } from './deepseek-official.js';

export interface BackupOption { provider: string; id: string }

/**
 * Backup models whose identity, capabilities and credentials have been reviewed. Official DeepSeek only since Command
 * Code was removed (#988).
 */
export const REVIEWED: readonly BackupOption[] = [
  { provider: DEEPSEEK_OFFICIAL_PROVIDER, id: DEEPSEEK_V41_MODEL },
];
const OFFICIAL: BackupOption = { provider: DEEPSEEK_OFFICIAL_PROVIDER, id: DEEPSEEK_V41_MODEL };

/**
 * Every entry must be a reviewed model and appear once, otherwise nothing is used.
 * Callers must not replace a rejected chain with a guess (in particular not GPT-6).
 */
export function reviewedChain(value: unknown): BackupOption[] {
  const entries: unknown[] = Array.isArray(value) ? value : [value];
  const chain = entries.map(entry => REVIEWED.find(r => r.provider === (entry as any)?.provider && r.id === (entry as any)?.id));
  if (!chain.length || chain.some(entry => !entry) || new Set(chain).size !== chain.length) throw new Error('Unverified backup model');
  return chain.map(entry => ({ provider: entry!.provider, id: entry!.id }));
}

/**
 * Ordered backup chain from brain.backup (#115): an array is tried in order, one attempt per tier;
 * the legacy single object is a one-tier chain; no configuration means official DeepSeek only.
 */
export function backupChain(config: any): BackupOption[] {
  return reviewedChain(config.brain?.backup ?? OFFICIAL);
}

const GPT6 = (model: BackupOption) => model.id === 'gpt-6-astra' || model.id === 'gpt-6.1-sol' || model.id === 'gpt-5.6-luna' || model.provider.startsWith('openai-codex');

/**
 * How `rawPrompt` chooses a model. A pinned `model` does not call `current` or `chain`,
 * so it does not read `data/model.json` or `brain.backup`. Pinned calls also refuse GPT-6
 * as the primary or as a fallback (topic classification, #530).
 */
export function resolveRawPromptModel(
  options: { model?: BackupOption; backup?: readonly BackupOption[] },
  deps: { current: () => BackupOption; chain: () => BackupOption[] },
): { primary: BackupOption; backup: BackupOption[] } {
  if (options.model) {
    const primary = { provider: options.model.provider, id: options.model.id };
    const backup = (options.backup ?? []).map(entry => ({ provider: entry.provider, id: entry.id }));
    if (GPT6(primary) || backup.some(GPT6)) throw new Error('pinned raw prompt does not use GPT-6 Astra');
    return { primary, backup };
  }
  return { primary: deps.current(), backup: deps.chain() };
}

export interface WebModelRoute { primary: BackupOption; backup: BackupOption[] }

/**
 * Web 问夹夹 chain from config.json `web.model` / `web.backup`.
 * Both ends use the same reviewed list as `backupChain`. A missing or unreviewed
 * primary, or an unreviewed backup entry, is refused; callers must not fall through to `data/model.json` or GPT-6.
 * No `web.backup` (or an empty list) is no backup: with Command Code gone (#988) official DeepSeek is the only reviewed
 * model, so it is the primary with nothing behind it. A backup equal to the primary is refused too.
 */
export function webModelRoute(config: any): WebModelRoute {
  const model = config.web?.model;
  const primary = REVIEWED.find(r => r.provider === model?.provider && r.id === model?.id);
  if (!primary) throw new Error('Unverified web model');
  const listed = config.web?.backup;
  const backup = listed === undefined || (Array.isArray(listed) && listed.length === 0) ? [] : reviewedChain(listed);
  if (backup.some(entry => entry.provider === primary.provider && entry.id === primary.id)) throw new Error('Unverified web model');
  return { primary: { provider: primary.provider, id: primary.id }, backup };
}
