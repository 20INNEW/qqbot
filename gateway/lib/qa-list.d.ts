export const QA_SHORT_TITLE: number;
export const QA_LIST_OPENING: number;
export function qaListTitle(question: string): string;
export function qaListKey(question: string): string;
export function qaListSubtitle(date: string, answer: string): string;
export function dedupeQaEntries(rows: readonly { question?: string; answer?: string; at?: string; askedOn?: string }[]): { index: number; subtitle?: string }[];
export function collapseDuplicateQa<T extends { kind?: string; t?: string; question?: { text?: string }; answer?: { text?: string } }>(items: readonly T[], askedOn: (item: T) => string): T[];
