export { esc, qaPublicText, stripContacts } from "./qa-document.js";
export function text(value: unknown): string;
export function link(href: string, label: string): string;
export function list(items: string[], options?: { ordered?: boolean }): string;
export function jsonLdScript(data: unknown): string;
export function renderPage(shell: string, page: {
  title: string; description: string; canonical: string; h1: string; body?: string;
  jsonLd?: unknown; alternates?: { href: string; type?: string; hreflang?: string }[];
  noindex?: boolean; ogType?: string; id?: string;
}): string;
