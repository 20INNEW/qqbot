export function questionPrefixCounts(questionIds: readonly string[]): Map<string, number>;
export function pickQaCode(
  messageId: string,
  candidates: readonly string[],
  used: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
): string | undefined;
