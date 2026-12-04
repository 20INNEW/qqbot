export const GROUP_AGENT_DEFAULT: { readonly provider: string; readonly id: string };
export const MODEL_ALIASES: readonly { readonly alias: string; readonly provider: string; readonly id: string }[];
export const RETIRED_ALIASES: Readonly<Record<string, string>>;
export function storedAlias<T>(alias: T): T | string;
export function modelFromGroupRecord(record: { alias?: string } | null | undefined):
  | { provider: string; id: string; alias: string; source: "group" | "unset" }
  | { source: "invalid"; alias?: string; provider?: undefined; id?: undefined };
export function selectedFromGroupRecord(record: { alias?: string } | null | undefined): { provider: string; id: string } | undefined;
