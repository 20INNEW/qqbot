/**
 * The dashboard store's rules, one copy for the bot (src/dashboard/store.ts, pseudonym.ts) and the group
 * Worker that ingests cloud groups (#334, src/group-agent/ingest.ts). No Node or config imports.
 *
 * - message id: sha256 of `t|role|userId|groupId|text` (raw, not desensitized), first 24 hex.
 * - pseudonym key: HMAC-SHA256(dashboard pseudonym secret, String(userId)), first 16 hex. The label is 群友<seq>.
 * - which rows the store keeps: public group chat only, never private, audit-only or JEV-derived rows.
 *
 * The bot hashes the material below with node:crypto (synchronous); the Worker uses crypto.subtle.
 * test/group-ingest.ts keeps both equal on fixtures. Changing any of this renames every stored message.
 */
import { jevDerived } from "../jev-boundary.js";

export const MESSAGE_ID_HEX = 24;
export const PSEUDONYM_HASH_HEX = 16;
export const BOT_SPEAKER = "bot";
/** Day files and day keys use this calendar (same value as STORAGE_TIME_ZONE in src/report-time.ts). */
export const STORE_TIME_ZONE = "Australia/Melbourne";

export interface RuleEntry {
  t: string;
  kind: "group" | "private";
  role: "user" | "bot";
  groupId?: number;
  userId: number;
  text: string;
  privateKnowledge?: boolean;
  experiment?: unknown;
  delivery?: unknown;
  body?: unknown;
}

/** What the id hashes. Numbers print the way the bot's JSON rows hold them. */
export function messageIdMaterial(entry: Pick<RuleEntry, "t" | "role" | "userId" | "groupId" | "text">): string {
  return `${entry.t}|${entry.role}|${entry.userId}|${entry.groupId ?? ""}|${entry.text}`;
}

export function pseudonymMaterial(userId: number): string {
  return String(userId);
}

export function pseudonymLabel(seq: number): string {
  return `群友${seq}`;
}

/** Bot rows that are uncertain or withheld are kept for audit only (src/turn-outcome.ts re-exports this). */
export const auditOnlyRow = (row: { role?: string; delivery?: unknown; body?: unknown }) =>
  row.role === "bot" && (row.delivery === "uncertain" || row.body === "withheld");

let dayFormat: Intl.DateTimeFormat | undefined;
/** YYYY-MM-DD on the store calendar, or "invalid". Same output as dayIn(t, STORAGE_TIME_ZONE). */
export function storeDayOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "invalid";
  dayFormat ??= new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TIME_ZONE });
  return dayFormat.format(d);
}

/** Rows the dashboard keeps. publicGroups is publicGroupIds() on the bot, DASHBOARD_GROUPS on the Worker. */
export function dashboardEligible(entry: RuleEntry, publicGroups: readonly number[]): boolean {
  if (jevDerived(entry) || auditOnlyRow(entry) || entry.privateKnowledge || entry.kind !== "group") return false;
  if (!publicGroups.includes(Number(entry.groupId)) || !entry.text) return false;
  return storeDayOf(entry.t) !== "invalid";
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, "0")).join("");
const utf8 = (text: string) => new TextEncoder().encode(text);

/** The message id with crypto.subtle (Worker). */
export async function messageIdAsync(entry: Pick<RuleEntry, "t" | "role" | "userId" | "groupId" | "text">): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", utf8(messageIdMaterial(entry)))).slice(0, MESSAGE_ID_HEX);
}

/** The pseudonym map key with crypto.subtle (Worker). */
export async function pseudonymHashAsync(secret: string, userId: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, utf8(pseudonymMaterial(userId)))).slice(0, PSEUDONYM_HASH_HEX);
}
