export const WEBSITE_ID_SUFFIX: string;
export const ORGANIZATION_ID_SUFFIX: string;
export interface JsonLdItem { name: string; url: string }
export function itemList(items: JsonLdItem[], options: { origin: string }): Record<string, unknown> | null;
export function collectionPage(page: { name: string; description?: string; url: string; items?: JsonLdItem[] }, options: { origin: string }): Record<string, unknown>;
export function breadcrumbs(crumbs: { name: string; url?: string }[], options: { origin: string }): Record<string, unknown> | null;
export function jsonLdScript(...nodes: (Record<string, unknown> | null | undefined)[]): string;
