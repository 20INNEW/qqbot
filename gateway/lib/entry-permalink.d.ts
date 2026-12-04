export const ENTRY_ID: RegExp;
export const ENTRY_CANONICAL_PATH: RegExp;
export function entryCanonicalPath(id: string, title: string): string;
export function parseEntryPermalink(pathname: string): { id: string; slug: string } | undefined;
export function legacyEntryId(pathname: string, search: string): string | undefined;
