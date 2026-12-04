// Types for release-tag.mjs, so dashboard-ui/release-notes.ts (#1002) can use the same parser,
// and scripts/release.ts (#1008) can pick the version a release adds the same way the workflow does.
export const RELEASE_NOTES_DIR: string;
export function isReleaseNotesPath(file: unknown): boolean;
export function versionFromPath(file: unknown): string | null;
export function isCalendarDate(value: unknown): boolean;
export function parseReleaseNotes(text: string, version: string, file?: string): { name: string; prerelease: boolean; date?: string; body: string };
export function selectRelease(added: string[]):
  | { kind: 'none' }
  | { kind: 'one'; file: string; version: string }
  | { kind: 'error'; message: string };
