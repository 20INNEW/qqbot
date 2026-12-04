import type { SessionEntry } from '../session-types.js';
import type { PublicMessage } from './projection-core.js';
import { outsideProtected, redactPublicAccounts } from '../../gateway/lib/public-accounts.js';
import { applyExact, type ExactPiece } from './exact-text.js';

/**
 * Nickname display policy (#214).
 *
 * Stored records keep the internal pseudonym "群友N" (the publication checks rely on it). What
 * a viewer sees is decided here, when a response is built:
 *
 * - everyone except members sees "群友 X" (#417, was "奶龙X号"): as the speaker, in place of any
 *   nickname mentioned in a message body, and in place of an internal "群友N" token in generated text.
 *   The space keeps it apart from the internal "群友N" format;
 * - members (bound QQ, still in the group) see the original nickname instead.
 *
 * X comes from a small hash of the internal pseudonym, with collisions moved to the next free
 * number. The first administrator is always 群友 1. Earlier members keep their number when new
 * members arrive, because numbers are assigned in the order pseudonyms were created.
 */
export const DISPLAY_MAX = 9999;
export const GENERIC = '群友';
export const displayName = (x: number) => `群友 ${x}`;

/** FNV-1a, 32 bit: stable and cheap; the input carries no identity, so it need not be secret. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (const ch of s) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** internal pseudonym → display name; `internal` must be in creation order. */
export function buildDisplayNames(internal: string[], adminInternal?: string): Map<string, string> {
  const out = new Map<string, string>(), taken = new Set<number>([1]);
  if (adminInternal) out.set(adminInternal, displayName(1));
  for (const name of internal) {
    if (out.has(name)) continue;
    let x = 2 + (fnv1a(name) % (DISPLAY_MAX - 1));
    while (taken.has(x)) x = x >= DISPLAY_MAX ? 2 : x + 1;
    taken.add(x);
    out.set(name, displayName(x));
  }
  return out;
}

export interface NicknameMaps {
  /** nickname → display name, longest nicknames first; a nickname used by several people maps to 群友 */
  toDisplay: [string, string][];
  /** internal pseudonym → most recent nickname (what members see) */
  toNickname: Map<string, string>;
  /** internal pseudonym → 群友 X */
  display: Map<string, string>;
  /**
   * internal pseudonym → 群友 X before attribution replaces `display`.
   * Reply prefixes use this so a chosen public name does not ride in 「回复 X」 (#1641).
   */
  alias?: Map<string, string>;
  /** #1547：MCP 用。toDisplay 里的每一项都换，不再按 replaceable 跳过（strictMaps 已经筛过）。 */
  strict?: boolean;
}

const LATIN_ONLY = /^[ -~]+$/;
/** A specific personal name. Two-letter acronyms are not. Common words are filtered separately. */
const PERSONAL_LATIN = /^[A-Z][a-z]{2,}$/;
const PERSONAL_LOWER = /^[a-z]{3,}$/;
const PERSONAL_CAPS = /^[A-Z]{3,}$/;
const PERSONAL_SPACED = /^[A-Z][a-z]+(?:[ \t\u3000]+[A-Z][a-z]+)+$/;
/**
 * Ordinary English words and product names. Replacing them rewrote public prose (#1072).
 * Exact match after NFKC, case-insensitive. Chinese common words stay replaceable (2026-10-03).
 */
const COMMON_LATIN = new Set([
  'azure', 'aws', 'gcp', 'google', 'amazon', 'aliyun', 'alibaba', 'tencent', 'huawei', 'openai', 'claude', 'github', 'docker', 'kubernetes', 'cloudflare',
  'anthropic', 'infra', 'race', 'aks', 'sol', 'projects', 'runner', 'latest', 'enterprise', 'gpt', 'redis', 'nginx', 'kafka', 'postgres', 'grpc',
  'test', 'tests', 'testing', 'bench', 'benchmark', 'benchmarks',
  'the', 'and', 'for', 'you', 'not', 'but', 'can', 'with', 'this', 'that', 'from', 'have', 'are', 'was', 'were', 'been', 'will', 'would', 'could', 'should',
  'about', 'into', 'your', 'our', 'their', 'they', 'them', 'then', 'than', 'what', 'when', 'where', 'which', 'who', 'how', 'why', 'all', 'any', 'one', 'two',
  'new', 'old', 'use', 'used', 'using', 'data', 'code', 'file', 'files', 'model', 'models', 'tool', 'tools', 'agent', 'agents', 'prompt', 'token', 'tokens',
  'error', 'null', 'true', 'false', 'none', 'yes', 'api', 'sdk', 'cli', 'http', 'https', 'json', 'yaml', 'sql', 'css', 'html', 'npm', 'git', 'app', 'bot',
  'node', 'react', 'vue', 'java', 'rust', 'python', 'linux', 'windows', 'cloud', 'coding', 'server', 'client', 'function', 'class', 'method', 'type', 'string',
  'number', 'value', 'name', 'user', 'users', 'group', 'groups', 'public', 'private', 'return', 'config', 'cache', 'query', 'index', 'table', 'text',
  'link', 'page', 'site', 'web', 'top', 'left', 'claim', 'count',
]);

/**
 * A nickname is substituted only when it is a specific member identifier.
 * Pure digits, a single letter, a two-letter acronym, a path, a flag, or an ordinary English/tech word are not.
 * A known nick of three or more letters counts in any ASCII case, and so does a spaced name like "Kaito Lee" (#1648).
 * Chinese nicknames of two or more characters still are (2026-10-03), unless they embed an ASCII token.
 */
export function replaceable(nick: string): boolean {
  const n = nick.normalize('NFKC').trim();
  if (!n || /^\d+$/.test(n)) return false;
  if (LATIN_ONLY.test(n)) {
    if (COMMON_LATIN.has(n.toLowerCase())) return false;
    if (PERSONAL_SPACED.test(n)) return n.split(/[ \t\u3000]+/).some(word => !COMMON_LATIN.has(word.toLowerCase()));
    return PERSONAL_LATIN.test(n) || PERSONAL_LOWER.test(n) || PERSONAL_CAPS.test(n);
  }
  if (/[A-Za-z0-9]/.test(n)) return false;
  return [...n].length >= 2;
}

/**
 * #1547：给外部 agent 的 MCP 比网页严。网页为了不改写正文，跳过「不像个人名」的昵称（两个大写字母的英文名、带数字的名字等）；
 * MCP 不给任何原昵称，所以这些也换成「群友」，只留下纯数字（账号形状另有规则）、不足 4 个字符和常见英文词（COMMON_LATIN）。
 */
export function strictMaps(maps: NicknameMaps): NicknameMaps {
  const known = new Set(maps.toDisplay.map(([nick]) => nick));
  const extra: NicknameMaps['toDisplay'] = [];
  for (const nick of new Set(maps.toNickname.values())) {
    const n = nick.normalize('NFKC').trim();
    if (known.has(nick) || accountLike(n) || /^\d+$/.test(n) || [...n].length < 4 || COMMON_LATIN.has(n.toLowerCase())) continue;
    extra.push([nick, GENERIC]);
  }
  const toDisplay = [...maps.toDisplay, ...extra].sort((a, b) => [...b[0]].length - [...a[0]].length);
  return { ...maps, toDisplay, strict: true };
}

/** 5–11 digits, ignoring spaces and separators: a QQ-shaped id, never a public name (#1072). */
export function accountLike(name: string): boolean {
  return /^\d{5,11}$/.test(name.normalize('NFKC').replace(/[\s_.\-－]/g, ''));
}

function publicShown(name: string | undefined): string {
  return name && !accountLike(name) ? name : GENERIC;
}

export function buildNicknameMaps(entries: SessionEntry[], groups: number[], pseudonymOf: (userId: number) => string | undefined, display: Map<string, string>): NicknameMaps {
  const owners = new Map<string, Set<string>>();
  const latest = new Map<string, { nick: string; t: string }>();
  for (const e of entries) {
    if (e.kind !== 'group' || e.role !== 'user' || !groups.includes(Number(e.groupId)) || typeof e.nick !== 'string') continue;
    const nick = e.nick.trim();
    const internal = pseudonymOf(Number(e.userId));
    if (!nick || !internal) continue;
    if (!owners.has(nick)) owners.set(nick, new Set());
    owners.get(nick)!.add(internal);
    const prev = latest.get(internal);
    if (!prev || e.t > prev.t) latest.set(internal, { nick, t: e.t });
  }
  const toDisplay = [...owners].filter(([nick]) => replaceable(nick))
    .map(([nick, who]): [string, string] => [nick, publicShown(who.size === 1 ? display.get([...who][0]) : GENERIC)])
    // Longest first so a longer nickname wins over its prefix; ties by code unit, never by locale.
    .sort((a, b) => [...b[0]].length - [...a[0]].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { toDisplay, toNickname: new Map([...latest].map(([p, v]) => [p, v.nick])), display, alias: display };
}

/**
 * The same maps from the site database's tables (pseudonyms in creation order, projection_meta admin_label,
 * member_nicks): what the Worker's public routes present with (gateway/worker/public-projection-route.js re-exports it).
 */
export function nicknameMapsFromRows(labels: readonly { label: string }[], admin: string | undefined | null, nicks: readonly { label: string; nick: unknown }[]): NicknameMaps {
  const display = buildDisplayNames(labels.map(row => row.label), admin || undefined);
  const owners = new Map<string, Set<string>>();
  const toNickname = new Map<string, string>();
  for (const row of nicks) {
    const nick = typeof row.nick === 'string' ? row.nick.trim() : '';
    if (!nick) continue;
    toNickname.set(row.label, nick);
    if (!owners.has(nick)) owners.set(nick, new Set());
    owners.get(nick)!.add(row.label);
  }
  const toDisplay = [...owners].filter(([nick]) => replaceable(nick))
    .map(([nick, who]): [string, string] => {
      const raw = who.size === 1 ? display.get([...who][0]) : GENERIC;
      return [nick, raw && !accountLike(raw) ? raw : GENERIC];
    })
    .sort((a, b) => [...b[0]].length - [...a[0]].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { toDisplay, toNickname, display, alias: display };
}

/** The statements behind nicknameMapsFromRows. dashboard_pseudonyms is read whole: about one row per member (#1574 allows the scan). */
export const NICKNAME_SQL = {
  labels: "SELECT ('群友' || seq) AS label, nick FROM dashboard_pseudonyms ORDER BY seq",
  admin: "SELECT value FROM kv_state WHERE namespace = 'projection' AND key = 'admin_label'",
} as const;

/** The maps from D1, for Worker jobs that have no per-revision cache (the cloud review job and cloud reports, #1574). */
export async function readNicknameMaps(sql: { prepare(sql: string): { all<T>(): Promise<T[]>; first<T>(): Promise<T | null> } }): Promise<NicknameMaps> {
  const [rows, admin] = await Promise.all([
    sql.prepare(NICKNAME_SQL.labels).all<{ label: string; nick: unknown }>(),
    sql.prepare(NICKNAME_SQL.admin).first<{ value: string }>(),
  ]);
  return nicknameMapsFromRows(rows, admin?.value, rows);
}

const INTERNAL = /群友\d{1,6}(?!\d)/g;

// Built once per nickname list, not once per message: the Worker presents hundreds of messages from
// one cached list (#335). The list is never mutated after it is built, so the array is the key.
const pieces = new WeakMap<NicknameMaps['toDisplay'], ExactPiece[]>();
function safePairs(toDisplay: NicknameMaps['toDisplay'], strict: boolean): [string, string][] {
  const out: [string, string][] = [];
  for (const [nick, shown] of toDisplay) if (strict || replaceable(nick)) out.push([nick, publicShown(shown)]);
  return out;
}
const LATIN_FOLD = /^[A-Za-z]+(?:[ \t\u3000]+[A-Za-z]+)*$/;

/** Same Latin letters with different display names collapse to 群友; matching ignores ASCII case (#1641, #1648). */
function latinPieces(pairs: [string, string][]): ExactPiece[] {
  const folded = new Map<string, { find: string; put: string }>();
  const rest: ExactPiece[] = [];
  for (const [nick, shown] of pairs) {
    const n = nick.normalize('NFKC');
    if (!LATIN_FOLD.test(n)) {
      rest.push({ find: nick, put: shown, boundary: LATIN_ONLY.test(n) ? 'latin' : 'none' });
      continue;
    }
    const key = n.toLowerCase();
    const prev = folded.get(key);
    if (!prev) folded.set(key, { find: n, put: shown });
    else if (prev.put !== shown) prev.put = GENERIC;
  }
  return [
    ...rest,
    ...[...folded.values()].map((piece): ExactPiece => ({ find: piece.find, put: piece.put, boundary: 'latin', ignoreCase: true })),
  ];
}

/**
 * Exact strings from the nickname table, not a pattern that guesses a word.
 * Latin names are a whole token: hyphen, dot, slash and plus stay inside a flag, path or version,
 * so a name cannot hit "-race" or "GPT-5.6-sol". "@名字" is still a mention.
 * Chinese nicknames stay exact substrings (2026-10-03).
 */
function nicknamePieces(toDisplay: NicknameMaps['toDisplay'], strict = false): ExactPiece[] {
  let built = pieces.get(toDisplay);
  if (!built) {
    built = latinPieces(safePairs(toDisplay, strict));
    pieces.set(toDisplay, built);
  }
  return built;
}

/**
 * Known personal nicknames become display names by exact match.
 * Internal "群友N" is a token this system wrote, not a nickname guessed from prose.
 */
export function pseudonymizeText(text: string, maps: NicknameMaps): string {
  if (!text) return text;
  const exact = nicknamePieces(maps.toDisplay, maps.strict === true);
  return outsideProtected(text, part => {
    const named = applyExact(part, exact);
    return named.replace(INTERNAL, s => publicShown(maps.display.get(s)));
  });
}

/** For members: internal "群友N" tokens in generated text become the original nickname. */
export function revealText(text: string, maps: NicknameMaps): string {
  return text ? outsideProtected(text, part => part.replace(INTERNAL, s => {
    const nick = maps.toNickname.get(s);
    if (nick && !accountLike(nick)) return nick;
    return publicShown(maps.display.get(s));
  })) : text;
}

/**
 * The numbered alias in a reply prefix. Attribution may rename the speaker and body text;
 * the prefix stays 群友 X, and the first administrator stays 群友 1 (#1641).
 */
export function presentAlias(m: Pick<PublicMessage, 'role' | 'speaker'>, maps: NicknameMaps): string {
  if (m.role !== 'user') return GENERIC;
  return publicShown((maps.alias ?? maps.display).get(m.speaker));
}

/** The speaker name a given viewer sees. The bot keeps its fixed speaker name. An account-shaped name is never shown. */
export function presentSpeaker(m: Pick<PublicMessage, 'role' | 'speaker'>, maps: NicknameMaps, original: boolean): string {
  if (m.role !== 'user') return accountLike(m.speaker) ? GENERIC : m.speaker;
  const shown = maps.display.get(m.speaker);
  if (!original) return publicShown(shown);
  const nick = maps.toNickname.get(m.speaker);
  return nick && !accountLike(nick) ? nick : publicShown(shown);
}

const scrubbers = new WeakMap<NicknameMaps, RegExp | null>();
function accountScrubber(maps: NicknameMaps): RegExp | null {
  const cached = scrubbers.get(maps);
  if (cached !== undefined) return cached;
  const tokens = new Set<string>();
  const add = (name: string | undefined) => {
    if (!name) return;
    const compact = name.normalize('NFKC').replace(/[\s_.\-－]/g, '');
    if (/^\d{5,11}$/.test(compact)) tokens.add(compact);
  };
  for (const [nick, shown] of maps.toDisplay) { add(nick); add(shown); }
  for (const nick of maps.toNickname.values()) add(nick);
  for (const shown of maps.display.values()) add(shown);
  const list = [...tokens].sort((a, b) => b.length - a.length);
  // Each digit also matches its fullwidth form. A letter beside the run is an identifier, not this account (#1074).
  const digit = (ch: string) => `[${ch}${String.fromCharCode(ch.charCodeAt(0) + 0xfee0)}]`;
  const re = list.length ? new RegExp(list.map(token => `(?<![0-9０-９A-Za-z_])${[...token].map(digit).join('')}(?![0-9０-９A-Za-z_])`).join('|'), 'gu') : null;
  scrubbers.set(maps, re);
  return re;
}

/** Drop account-shaped tokens that belong to this nickname table. Links are left alone. */
function stripKnownAccounts(text: string, maps: NicknameMaps): string {
  const re = accountScrubber(maps);
  if (!re || !text) return text;
  return outsideProtected(text, part => { re.lastIndex = 0; return part.replace(re, ''); });
}

/**
 * Visitor and member text for every public output (detail, list, search).
 * Nickname substitution cannot introduce an account, and a known account-shaped nickname is removed.
 */
export function presentPublicText(text: string, maps: NicknameMaps, original: boolean): string {
  const named = original ? revealText(text, maps) : pseudonymizeText(text, maps);
  return stripKnownAccounts(redactPublicAccounts(named), maps);
}

/**
 * 回答开头的「回复 <昵称>：」「正在回复 <昵称>：」（#1134、#1176）。说话人名按位置识别，整段换成化名，
 * 不看昵称表：表里没有的昵称、短到被 #1072 跳过的单字昵称，都不会原样带出。正文里的昵称仍走 pseudonymizeText。
 * 带冒号的写法（可包在加粗里）；「正在回复 X」后面是行尾或加粗结尾时可以没有冒号。
 * 没有冒号的「回复 名字」只在名字整段等于某个群友的昵称或公开名、并且后面就是换行时才换（#1648）。
 * 对不上就留下整行，不把后面的句子吞掉。
 * 「回复」后的空白可有可无（#1180：「回复X：」无空格也是前缀）；无空格时名字不得以常用词开头
 * （COMMON_REPLY_WORDS），免得把「回复一下：…」「回复邮件：…」之类的句子改掉。有空白的写法不受此限。
 */
const COMMON_REPLY_WORDS = '一下|邮件|消息|内容|如下|以下|结果|时间|方式|速度|格式|说明|我|你|您|他|她|它|的|了|是|不|可|好|以|如|按|将|把|并|和|与|或|及|给|对|在|用|该|此|这|那|请|已|可以|需要|如果';
const INTERNAL_PREFIX = /^\s*群友 ?\d{1,6}(?!\d)/;
const REPLY_PREFIX = new RegExp([
  '^(?<lead>\\s*)(?<bold>\\*{0,2})(?:',
  '正在回复[ \\t\\u3000]*(?<nameA>[^：:\\n*]{0,64})(?:(?<colonA>[：:])|(?=\\*\\*|[ \\t\\u3000]*(?:\\n|$)))',
  '|回复[ \\t\\u3000]+(?<nameB>[^：:\\n*]{1,64})(?<colonB>[：:])',
  `|回复(?![ \\t\\u3000]|${COMMON_REPLY_WORDS})(?<nameC>[^：:\\n*\\s]{1,64})(?<colonC>[：:])`,
  ')',
].join(''), 'u');
const NO_COLON_HEAD = /^(?<lead>\s*)(?<bold>\*{0,2})回复[ \t\u3000]+/u;
const LATIN_NAME = /^[A-Za-z]+(?:[ \t\u3000]+[A-Za-z]+)*$/;

/** Nicknames and public names a no-colon 「回复 …」 line is allowed to replace. Longest first. */
function replyNames(maps: NicknameMaps): string[] {
  const names = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const n = raw.normalize('NFKC').trim();
    if (!n || accountLike(n)) return;
    names.add(n);
  };
  for (const [nick, shown] of maps.toDisplay) { add(nick); add(shown); }
  for (const nick of maps.toNickname.values()) add(nick);
  for (const shown of maps.display.values()) add(shown);
  for (const shown of maps.alias?.values() ?? []) add(shown);
  return [...names].sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
}

function nameMatchLength(rest: string, name: string): number | undefined {
  if (rest.length < name.length) return undefined;
  const slice = rest.slice(0, name.length);
  if (LATIN_NAME.test(name)) return slice.toLowerCase() === name.toLowerCase() ? name.length : undefined;
  return slice.normalize('NFKC') === name ? name.length : undefined;
}

/** 「回复 名字」with no colon: only when 名字 is exactly a known nickname or public name, then a line break. */
function redactKnownNoColon(text: string, shownName: string, knownNames: readonly string[]): string {
  const head = NO_COLON_HEAD.exec(text);
  if (!head) return text;
  const rest = text.slice(head[0].length);
  const lead = head.groups?.lead ?? '';
  const bold = head.groups?.bold ?? '';
  for (const name of knownNames) {
    const len = nameMatchLength(rest, name);
    if (len === undefined) continue;
    const after = rest.slice(len);
    if (!/^(?:[ \t\u3000]*\*\*|[ \t\u3000]*(?:\n|$))/.test(after)) continue;
    return `${lead}${bold}回复 ${shownName}${after}`;
  }
  return text;
}

export function redactLegacyReplyPrefix(text: string, shownName: string, knownNames: readonly string[] = []): string {
  if (REPLY_PREFIX.test(text)) {
    return text.replace(REPLY_PREFIX, (...args) => {
      const g = args.at(-1) as { lead?: string; bold?: string; nameA?: string; nameB?: string; nameC?: string; colonA?: string; colonB?: string; colonC?: string };
      const name = g.nameA ?? g.nameB ?? g.nameC ?? '';
      // 已经是内部化名「群友N」的前缀交给后面的化名流程，那里按这一轮的昵称表换成显示名。
      if (INTERNAL_PREFIX.test(name)) return args[0] as string;
      return `${g.lead ?? ''}${g.bold ?? ''}回复 ${shownName}${g.colonA || g.colonB || g.colonC ? '：' : ''}`;
    });
  }
  return redactKnownNoColon(text, shownName, knownNames);
}

/** One message as a given viewer sees it. 公开响应在这里去掉账号，不改投影里的原文。 */
export function presentMessage(m: PublicMessage, maps: NicknameMaps, original: boolean, replyTo?: string): PublicMessage {
  const speaker = presentSpeaker(m, maps, original);
  const body = m.role === 'bot' && !original ? redactLegacyReplyPrefix(m.text, replyTo ?? GENERIC, replyNames(maps)) : m.text;
  const text = presentPublicText(body, maps, original);
  return { ...m, speaker, text };
}
