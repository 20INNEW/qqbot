/** Scheduled generation is NOT a group chat question: never use ask()/PERSONA/today_brief. */
export type ReportGenerator = (
  system: string,
  prompt: string,
  timeout: number,
  onModel?: (model: { provider: string; id: string }) => void,
) => Promise<string>;
