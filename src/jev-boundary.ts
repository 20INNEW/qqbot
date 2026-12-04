/**
 * Privacy filter for rows left by the removed Jev experiment (#106). Session logs, recovered
 * history and memory rebuilt from them still contain experiment turns marked `jev-v1` (or written
 * before the mark existed, recognisable by the command prefix). Those rows were never public and
 * must stay out of dashboards, reports and memory, so this filter outlives the experiment.
 * Keep it dependency-free: archives and recovery imports use it too.
 */
export function jevIntent(text: string): boolean {
  return /^(?:Jev(?:判一判|对照|纠错|帮助|实验)|\/jev)(?:\b|[：:\s]|$)/i.test(text.trim());
}
export function jevDerived(entry: { experiment?: unknown; text?: string }): boolean {
  return entry.experiment === 'jev-v1' || jevIntent(entry.text ?? '');
}
