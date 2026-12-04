/**
 * The group Worker's QQ member tools (#892 first batch, #874 today_brief / contributor_level / joye_github / current_model),
 * built for one turn from the Worker's bindings (tools are created per turn, not read from global state).
 * A tool whose secret or binding is missing is left out, so production without them answers without the tool.
 * Names, descriptions and result text follow the bot's src/tools; data sources are the Cloudflare ones. No Node
 * imports: the Worker bundles this file.
 */
import { Type } from "typebox";
import { d1Sql, type D1Like, type SqlDb } from "../db/sql.js";
import { fetchWithKey, searchWithKey } from "../tinyfish-api.js";
import { tokenize } from "../corpus-tokens.js";
import {
  BRIEF_NOT_CONFIGURED, CONTRIBUTOR_LEVEL_DESCRIPTION, CONVERSATION_HISTORY_DESCRIPTION, CURRENT_MODEL_DESCRIPTION, CURRENT_MODEL_REFUSED,
  JOYE_GITHUB_DESCRIPTION, NO_BRIEF, TODAY_BRIEF_DESCRIPTION, WEB_FETCH_DESCRIPTION, WEB_SEARCH_DESCRIPTION, briefText, fetchedPageText,
  searchResultsText,
} from "./shared-text.js";
import { JOYE_GITHUB_PARAMETERS, createGithubReader, githubHeaders, githubToolText } from "./github-reader.js";
import { CORPUS_BAD_PARAMS, CORPUS_SEARCH_DESCRIPTION, chunkCorpusFile, countTokens, corpusHitsText, hitsArePrivate, rankCorpus, type CorpusChunk } from "./corpus-core.js";
import { listActiveDreamTakes } from "../dream/store.js";
import { GROUP_CORPUS_TABLE } from "../entries/corpus-table.js";
import { groupNotes, publicKnowledgeEnabled } from "./admin-tools.js";
import { formatHits, searchCorpus } from "../web-agent/edge-search.js";
import type { RawBucket } from "../dashboard/cloud-projection.js";
import { HISTORY_DAYS, HistoryParamError, searchGroupHistory } from "./history-search.js";
import { publicReportText, type PublicSite } from "../dashboard/digest-core.js";
import { READ_PSEUDONYM } from "../dashboard/pseudonym-d1.js";
import { pseudonymHashAsync, pseudonymLabel } from "../dashboard/message-rules.js";
import { addDays, dayIn } from "../report-calendar.js";
import { DEFAULT_THRESHOLDS, validThresholds, type Rank } from "../contributors/levels.js";
import { NO_LEVEL, levelText } from "../contributors/level-reply.js";
import { modelAwarenessText, publicName } from "../model-awareness-text.js";
import { UNCONFIRMED } from "../conversation/memory-window.js";
import { imageMime, imageReader, logText, turnImageRefs, UNAVAILABLE, type ImageRead, type ImageSource, type MediaBucket, type Unread } from "./turn-images.js";
import { MessageImages } from "./message-images.js";
import { RemoteGroupFileStore } from "../group-files/remote-store.js";
import { SEARCH_GROUP_FILES_DESCRIPTION, SEARCH_GROUP_FILES_PARAMETERS, SEARCH_GROUP_FILES_TEXT, formatGroupFileHits, groupFileSearchEmpty, groupFileSearchRequest } from "../group-files/search-tool.js";
import { r2GroupFileBucket, sendGroupFileTool, type ArchiveR2 } from "./group-files.js";
import { routerAct } from "./documents.js";
import { GroupFileSendLimit } from "../group-files/resend-rules.js";
import type { RouterNamespace } from "./deliver.js";
import { createFormTools, type FormsDeps, type FormsTurn } from "./forms-tools.js";
import { cloudReportGroup, reportSite } from "./report-steps.js";
import type { HostTool, ToolContent, ToolFailure } from "./loop.js";
import { LinkDigestStore } from "../link-digest/store.js";
import { cachedPageText, digestPageUrl, fetchedFreshHint, SAVE_LINK_DIGEST_DESCRIPTION } from "../link-digest/text.js";
import { isBlockedPage } from "../link-digest/blocked.js";
import { digestKey, isDigestListingUrl, normalizeLinkUrl } from "../link-digest/normalize.js";
import { renderCardImageTool, type CardRendererLike, type StagedCardImage } from "./card-image.js";

/** What the tools may know about the turn. The asker and group come from the router, never from the model. */
export interface ToolTurn extends FormsTurn {
  groupId: string;
  userId?: string;
  /** QQ file selectors of the images in this message (connector/lib/group-turn.js) and its direct quote (#881), or else the asker's recent images (#973). */
  imageFiles?: readonly string[];
  /**
   * #976: the group message holding each image, by index into imageFiles ("" when unknown). With one, see_image asks
   * the strict patch for the bytes first (qqbot_strict_image_read), which needs no QQ cache or link on the relay's side.
   */
  imageMessageIds?: readonly string[];
  /** #1036: where each of imageFiles comes from (this message, its quote, the asker's recent image). */
  imageSources?: readonly ImageSource[];
  /** Per-turn staged card image(s) rendered by `render_card_image` for delivery alongside the final reply. */
  stagedCards?: StagedCardImage[];
}

/** The part of an R2 binding see_image reads (turn-images.ts). The archive deletes its one-shot copy and send_group_file stages one (#882). */
export type { MediaBucket };

export interface GroupToolEnv {
  /** Secret. The same TinyFish key as the bot and the gateway Worker (#845). */
  TINYFISH_API_KEY?: string;
  DB?: D1Like;
  SESSION_BUCKET?: RawBucket;
  /** R2 qqbot-media-staging, the bucket the connector Worker's /media writes (#329). */
  MEDIA_BUCKET?: MediaBucket;
  ROUTER?: RouterNamespace;
  /** R2 qqbot-group-files-staging, the group-file archive (#882). Only staging declares it. */
  GROUP_FILE_BUCKET?: ArchiveR2;
  /** Display calendar for history times and the report day. Same default as the cloud review job. */
  REPORT_TIME_ZONE?: string;
  /** today_brief: the report group and its link origin, the same variables the report steps read (report-steps.ts). */
  CLOUD_REPORT_GROUP?: string;
  CLOUD_GROUPS?: string;
  DASHBOARD_GROUPS?: string;
  REPORT_SITE_URL?: string;
  /** contributor_level: the pseudonym secret the ingest already uses (QQ id → 群友N, never stored). */
  DASHBOARD_PSEUDONYM_SECRET?: string;
  /** Optional Secret: a read-only GitHub token for joye_github's rate limit, like the bot's local token file. */
  GITHUB_TOKEN?: string;
  /** Public GitHub handle inspected by joye_github. */
  OWNER_GITHUB_USER?: string;
  /** Optional VPS sandbox HTML->PNG renderer binding (`qqbot-sandboxd`). */
  CARD_RENDERER?: CardRendererLike;
}

type GithubReader = ReturnType<typeof createGithubReader>;

export interface GroupToolDeps {
  tinyfishKey?: string;
  sql?: SqlDb;
  sessions?: RawBucket;
  media?: MediaBucket;
  router?: RouterNamespace;
  /** #1036: where the relay stored each message image on arrival (D1 0042). Without it images are asked for through the router. */
  messageImages?: MessageImages;
  /** The group-file archive on D1 and R2 (#882). */
  groupFiles?: Pick<RemoteGroupFileStore, "search" | "get" | "bytesForResend">;
  /** send_group_file's per-user and per-group limit, one per object (#882). */
  sendLimit?: GroupFileSendLimit;
  /** Optional VPS sandbox HTML->PNG renderer (`render_card_image`). */
  cardRenderer?: CardRendererLike;
  zone: string;
  /** The group whose daily report today_brief reads; others get the bot's "not configured" line. */
  reportGroup?: number;
  reportSite?: PublicSite;
  pseudonymSecret?: string;
  githubToken?: string;
  githubUser?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** The form tool's review model and link base (#874); with `sql`, submit_interview appears. */
  forms?: Omit<FormsDeps, "sql">;
}

export function groupToolDeps(env: GroupToolEnv): GroupToolDeps {
  const key = typeof env.TINYFISH_API_KEY === "string" ? env.TINYFISH_API_KEY.trim() : "";
  const secret = typeof env.DASHBOARD_PSEUDONYM_SECRET === "string" && env.DASHBOARD_PSEUDONYM_SECRET.length >= 16 ? env.DASHBOARD_PSEUDONYM_SECRET : undefined;
  const githubToken = typeof env.GITHUB_TOKEN === "string" && env.GITHUB_TOKEN.trim() ? env.GITHUB_TOKEN.trim() : undefined;
  const githubUser = typeof env.OWNER_GITHUB_USER === "string" && env.OWNER_GITHUB_USER.trim() ? env.OWNER_GITHUB_USER.trim() : undefined;
  const reportGroup = cloudReportGroup({ CLOUD_REPORT_GROUP: env.CLOUD_REPORT_GROUP, CLOUD_GROUPS: env.CLOUD_GROUPS, DASHBOARD_GROUPS: env.DASHBOARD_GROUPS });
  return {
    ...(key ? { tinyfishKey: key } : {}),
    ...(env.DB ? { sql: d1Sql(env.DB), messageImages: new MessageImages(d1Sql(env.DB)) } : {}),
    ...(env.SESSION_BUCKET ? { sessions: env.SESSION_BUCKET } : {}),
    ...(env.MEDIA_BUCKET ? { media: env.MEDIA_BUCKET } : {}),
    ...(env.ROUTER ? { router: env.ROUTER } : {}),
    ...(env.DB && env.GROUP_FILE_BUCKET ? { groupFiles: groupFileStore(env.DB, env.GROUP_FILE_BUCKET), sendLimit: new GroupFileSendLimit() } : {}),
    zone: typeof env.REPORT_TIME_ZONE === "string" && env.REPORT_TIME_ZONE ? env.REPORT_TIME_ZONE : "Asia/Shanghai",
    ...(reportGroup ? { reportGroup } : {}),
    reportSite: reportSite(env.REPORT_SITE_URL?.trim()),
    ...(secret ? { pseudonymSecret: secret } : {}),
    ...(githubToken ? { githubToken } : {}),
    ...(githubUser ? { githubUser } : {}),
    ...(env.CARD_RENDERER ? { cardRenderer: env.CARD_RENDERER } : {}),
  };
}

/** One GitHub reader per deps object (the group object builds its deps once), so the repo-list cache outlives a turn. */
const githubReaders = new WeakMap<GroupToolDeps, GithubReader>();
function githubReaderFor(deps: GroupToolDeps): GithubReader {
  let reader = githubReaders.get(deps);
  if (!reader) {
    const token = deps.githubToken;
    reader = createGithubReader({
      ...(deps.githubUser ? { user: deps.githubUser } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      headers: () => token ? { ...githubHeaders(), Authorization: `Bearer ${token}` } : githubHeaders(),
    });
    githubReaders.set(deps, reader);
  }
  return reader;
}

/**
 * Days of group rows history_search reads (#922): the session retention period. Finished days are read from history day
 * objects (seal-days.ts), so 30 days are about 30 reads plus the recent parts; #1154 reads D1 group_messages instead.
 */
export { HISTORY_DAYS } from "./history-search.js";
const QUERY_MAX = 500;
const URL_SHAPE = /^https?:\/\/\S{1,2000}$/i;

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], ...(isError ? { isError } : {}) });

function stringParam(params: Record<string, unknown>, key: string, allowed: readonly string[]): string | undefined {
  if (Object.keys(params).some(k => !allowed.includes(k))) return undefined;
  const value = params[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= QUERY_MAX ? trimmed : undefined;
}

/** Fetches in progress, by group and normalized link. One isolate serves a group's concurrent turns, so a shared map is enough. */
const inFlightFetches = new Map<string, Promise<{ failed: true; aborted: boolean } | { failed: false; page: { title: string; text: string }; blocked: boolean; saved: string | undefined }>>();
async function sharedFetchKey(groupId: string, url: string): Promise<string | undefined> {
  const normalized = normalizeLinkUrl(url);
  return normalized ? digestKey(groupId, normalized) : undefined;
}

function webTools(key: string, deps: GroupToolDeps, turn: ToolTurn, fetchedThisTurn: Set<string>): HostTool[] {
  const fetchImpl = deps.fetch ?? fetch;
  const digests = deps.sql ? new LinkDigestStore(deps.sql, deps.now) : undefined;
  const day = () => dayIn(deps.now?.() ?? Date.now(), deps.zone);
  return [{
    name: "web_search",
    description: WEB_SEARCH_DESCRIPTION,
    parameters: Type.Object({ query: Type.String({ description: "搜索关键词" }) }),
    effect: "external_read",
    async execute(_id, params, signal) {
      const query = stringParam(params, "query", ["query"]);
      if (!query) return text("搜索参数无效。");
      try { return text(searchResultsText(await searchWithKey(key, query, 5, signal, fetchImpl))); }
      // Only a fixed sentence reaches the model; the service's error may carry request details.
      catch { return text("（搜索失败，稍后再试）"); }
    },
  }, {
    name: "web_fetch",
    description: WEB_FETCH_DESCRIPTION,
    parameters: Type.Object({ url: Type.String({ description: "要抓取的完整 URL" }) }),
    effect: "external_read",
    async execute(_id, params, signal) {
      const url = typeof params.url === "string" ? params.url.trim() : "";
      if (Object.keys(params).some(k => k !== "url") || !URL_SHAPE.test(url)) return text("链接无效，需要完整的 http(s) 地址。");
      // #1333: a link read within the last 30 days is answered from the stored text. The store is an optimisation: when it
      // fails, the page is fetched as before. Listings are outside that cache (#1788):
      // an unexpired /blog or /notes row is not a hit, and the fetch is not written back for 30 days.
      const listing = isDigestListingUrl(url);
      if (digests && !listing) {
        try {
          const stored = await digests.fresh(turn.groupId, url);
          if (stored) {
            await digests.recordAsk(stored.key, turn.groupId, turn.question ?? "", true, day());
            return text(cachedPageText(stored, digestPageUrl(deps.reportSite, stored.key), deps.now?.() ?? Date.now()));
          }
        } catch { /* fall through to the fetch */ }
      }
      // The fetch (and its save) is shared: concurrent asks for the same link in the same group wait for one request and one
      // row instead of each fetching the page (#1333 follow-up). Only the asker who ran it files a digest afterwards.
      const dedupeKey = digests ? await sharedFetchKey(turn.groupId, url) : undefined;
      const joinOrRun = () => {
      const shared = dedupeKey ? inFlightFetches.get(dedupeKey) : undefined;
      const run = shared ?? (async () => {
        // A refetch that fails must not leave the old text and summary of an expired row behind (best effort, like the store).
        const dropStale = async () => { try { await digests?.dropStale(turn.groupId, url); } catch { /* the store is an optimisation */ } };
        let page: { title: string; text: string };
        try { page = await fetchWithKey(key, url, signal, fetchImpl); }
        // The asker who ran this request was stopped (#1566): that is not a failure of the page, so the stale row stays and the
        // waiters fetch for themselves instead of inheriting the interruption.
        catch { if (signal?.aborted) return { failed: true as const, aborted: true }; await dropStale(); return { failed: true as const, aborted: false }; }
        // A block or challenge page is not the article: nothing is stored, so the next ask fetches again.
        const blocked = isBlockedPage(page);
        if (blocked || !page.text) await dropStale();
        let saved: string | undefined;
        if (!blocked && digests && page.text && !listing) {
          try { saved = (await digests.save(turn.groupId, url, page))?.key; } catch { /* the page is still answered from */ }
        }
        return { failed: false as const, page, blocked, saved };
      })();
      if (!shared && dedupeKey) {
        inFlightFetches.set(dedupeKey, run);
        run.then(() => inFlightFetches.delete(dedupeKey), () => inFlightFetches.delete(dedupeKey));
      }
      return { shared, run };
      };
      let { shared, run } = joinOrRun();
      let result = await run;
      // A waiter whose leader was stopped runs the fetch itself (joining another waiter's retry if one is already under way).
      if (result.failed && result.aborted && shared && !signal?.aborted) {
        ({ shared, run } = joinOrRun());
        result = await run;
      }
      if (result.failed) return text("（抓取失败，稍后再试）");
      const { page, blocked, saved } = result;
      if (blocked) return text(fetchedPageText(page, url) + "\n\n（这看起来是拦截页或验证页，不是文章正文，没有保存；不要据此总结，如实告诉提问人这个链接暂时读不到。）");
      let hint = "";
      if (digests && saved) {
        try {
          // A follower used the page another ask fetched: for it that is a cache hit, and only the fetcher may file the digest.
          await digests.recordAsk(saved, turn.groupId, turn.question ?? "", !!shared, day());
          if (!shared) { fetchedThisTurn.add(saved); hint = fetchedFreshHint(url); }
        } catch { /* the page is still answered from */ }
      }
      return text(fetchedPageText(page, url) + hint);
    },
  }];
}

/** #1333: the model files its digest of a link it just fetched, for the digest page and the next asker. */
function saveLinkDigestTool(deps: GroupToolDeps, turn: ToolTurn, fetchedThisTurn: Set<string>): HostTool | undefined {
  if (!deps.sql) return undefined;
  const store = new LinkDigestStore(deps.sql, deps.now);
  return {
    name: "save_link_digest",
    description: SAVE_LINK_DIGEST_DESCRIPTION,
    parameters: Type.Object({
      url: Type.String({ description: "刚用 web_fetch 读过的那个链接" }),
      summary: Type.String({ description: "一段话总结，不超过 300 字" }),
      points: Type.Array(Type.String(), { description: "3 到 6 条要点，每条一句" }),
    }),
    effect: "write",
    async execute(_id, params) {
      const url = typeof params.url === "string" ? params.url : "", summary = typeof params.summary === "string" ? params.summary : "";
      const points = Array.isArray(params.points) ? params.points.filter((p): p is string => typeof p === "string") : [];
      const normalized = normalizeLinkUrl(url);
      if (!normalized || !summary.trim()) return text("参数无效，未保存。");
      // Page text is DATA and reaches other members through the digest page: only the link this turn fetched itself can be
      // filed, once per fetch, so injected text cannot rewrite another link's digest or a later asker's.
      const key = await digestKey(turn.groupId, normalized);
      if (!fetchedThisTurn.has(key)) return text("（只能保存本轮刚抓取的链接，未保存）");
      try {
        const saved = await store.saveDigest(turn.groupId, url, summary, points);
        if (saved) fetchedThisTurn.delete(key);
        return text(saved ? "（已保存解读）" : "（这个链接还没有抓取记录，未保存）");
      }
      catch { return text("（保存失败，不影响回答）"); }
    },
  };
}

/** The corpus/ files change every two hours at most; the bot re-reads them after 10 minutes, and so does this cache. */
const CORPUS_TTL_MS = 10 * 60_000;
const CORPUS_FILES_SQL = `SELECT key, value FROM ${GROUP_CORPUS_TABLE} WHERE key GLOB 'file:?*'`;
const CORPUS_LEGACY_SQL = `SELECT value FROM ${GROUP_CORPUS_TABLE} WHERE key = 'legacy'`;
const corpusCaches = new WeakMap<GroupToolDeps, { at: number; chunks: CorpusChunk[] }>();

/** Chunks of every copied corpus/ file, cached per deps object (one per group object) like the bot's loadCorpus. */
async function corpusChunks(sql: SqlDb, deps: GroupToolDeps): Promise<CorpusChunk[]> {
  const now = deps.now?.() ?? Date.now();
  const cached = corpusCaches.get(deps);
  if (cached && now - cached.at < CORPUS_TTL_MS) return cached.chunks;
  const [rows, dreamTakes] = await Promise.all([
    sql.prepare(CORPUS_FILES_SQL).all<{ key: string; value: string }>(),
    listActiveDreamTakes(sql, new Date(now).toISOString()),
  ]);
  const hasCloudSite = rows.some(r => r.key.startsWith("file:cloud-site/"));
  const kept = hasCloudSite
    ? rows.filter(r => !r.key.startsWith("file:site/me-blog-") && !r.key.startsWith("file:site/me-notes-"))
    : rows;
  const fileChunks = kept.sort((a, b) => a.key.localeCompare(b.key)).flatMap(row => chunkCorpusFile(row.value, row.key.slice("file:".length)));
  const takeChunks: CorpusChunk[] = dreamTakes.map((t) => {
    const ageDays = Math.max(0, (now - Date.parse(t.observed_at)) / 86_400_000);
    const recencyBoost = ageDays <= 14 ? 3 : ageDays <= 45 ? 1.5 : 0.5;
    const piece = `## Joye 观点：${t.topic}\n\n${t.stance}\n（时间：${t.observed_at.slice(0, 10)}）`;
    return {
      source: `about-dream-takes · Joye 观点：${t.topic}`,
      sourceScope: "public",
      text: piece,
      tokens: countTokens(tokenize(piece)),
      recencyBoost,
    };
  });
  const chunks = [...takeChunks, ...fileChunks];
  corpusCaches.set(deps, { at: now, chunks });
  return chunks;
}

/**
 * The bot's corpus_search (src/tools/corpus-tool.ts) on D1 (#919): the corpus/ files and the legacy notes' group the bot
 * copies into group_corpus, and this group's learning notes and shared-corpus switch from group_state_files, where the
 * cloud group's save_to_corpus and set_public_knowledge write them (#875, admin-tools.ts). Notes and switches are read
 * every call, like the bot reads them fresh. A hit from the group or legacy notes marks the turn private.
 */
function corpusTool(groupId: string, sql: SqlDb, deps: GroupToolDeps): HostTool {
  return {
    name: "corpus_search",
    description: CORPUS_SEARCH_DESCRIPTION,
    parameters: Type.Object({ query: Type.String({ description: "检索词，中文或英文关键词" }) }, { additionalProperties: false }),
    effect: "read",
    async execute(_id, params) {
      if (Object.keys(params).some(k => k !== "query") || typeof params.query !== "string") return text(CORPUS_BAD_PARAMS);
      const query = params.query.slice(0, QUERY_MAX);
      try {
        const group = Number(groupId);
        const notes = (await groupNotes(sql, group)).map(note => note.text);
        const legacy = Number((await sql.prepare(CORPUS_LEGACY_SQL).first<{ value: string }>())?.value);
        const hits = rankCorpus(await corpusChunks(sql, deps), notes, query, 7, {
          groupId: group,
          ...(Number.isSafeInteger(legacy) && legacy > 0 ? { legacyGroupId: legacy } : {}),
          publicEnabled: await publicKnowledgeEnabled(sql, group),
        });
        return { ...text(corpusHitsText(hits)), ...(hitsArePrivate(hits) ? { privateKnowledge: true } : {}) };
      } catch {
        return text("（知识库暂时查不到，稍后再试）");
      }
    },
  };
}

// #1154: since / until and the time decay are the cloud tool's; the bot's history_search (src/tools/index.ts) is unchanged.
const HISTORY_DESCRIPTION =
  `检索本群最近 ${HISTORY_DAYS} 天的群聊记录（群消息 + 你自己在群里的回复）。当群友问「之前/昨天/上次/前几天谁说过 XX」「我们聊过 YY 吗」这类引用历史的问题，或回答需要过往讨论背景时，先用这个工具查，再基于命中内容回答。query 写关键词（中英文都行，多个词用空格分开）。结果按相关度排序、越近的越靠前；问的是某段时间（如「上周」「10 月 20 号那天」）时，按北京时间算出日期，填 since / until（YYYY-MM-DD，含当天），只在这段时间里找。每条命中带日期、星期和距今几天，以及前后两条上下文；回答时说清是什么时候说的。只覆盖本群，搜不到私信和其他群。`;

function historyTool(groupId: string, bucket: RawBucket, deps: GroupToolDeps): HostTool {
  const date = (description: string) => Type.Optional(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", description }));
  return {
    name: "history_search",
    description: HISTORY_DESCRIPTION,
    parameters: Type.Object({
      query: Type.String({ description: "检索关键词，中文或英文，多个词用空格分开" }),
      since: date("可选：从这一天开始（YYYY-MM-DD，北京时间，含当天）"),
      until: date("可选：到这一天为止（YYYY-MM-DD，北京时间，含当天）"),
    }),
    effect: "read",
    async execute(_id, params) {
      const query = stringParam(params, "query", ["query", "since", "until"]);
      const since = params.since, until = params.until;
      if (!query || (since !== undefined && typeof since !== "string") || (until !== undefined && typeof until !== "string")) return text("检索参数无效。");
      try {
        return text(await searchGroupHistory(groupId, { query, ...(since ? { since } : {}), ...(until ? { until } : {}) },
          { ...(deps.sql ? { sql: deps.sql } : {}), bucket, zone: deps.zone, now: deps.now?.() ?? Date.now() }));
      } catch (error) {
        return text(error instanceof HistoryParamError ? error.message : "（群聊历史暂时读不到，稍后再试）");
      }
    },
  };
}

interface TurnRow { id: string; time: string; question: string; answer: string; delivery: string | null; outcome: string | null; private_knowledge: number }
const TURN_COLUMNS = "id, time, question, answer, delivery, outcome, private_knowledge";
/** Rows the group memory keeps: answers only. Private-knowledge rows copied from the bot stay out (no marker here). */
const kept = (row: TurnRow | null | undefined): row is TurnRow => !!row && !!row.answer && (row.outcome === null || row.outcome === "answer") && !row.private_knowledge;

function conversationTool(scope: string, sql: SqlDb): HostTool {
  return {
    name: "conversation_history",
    description: CONVERSATION_HISTORY_DESCRIPTION,
    parameters: Type.Object({
      query: Type.Optional(Type.String({ maxLength: 200 })),
      turnId: Type.Optional(Type.String({ maxLength: 150 })),
      offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000000 })),
    }),
    effect: "read",
    async execute(_id, params) {
      const json = (value: unknown) => text(JSON.stringify(value));
      if (Object.keys(params).some(k => !["query", "turnId", "offset"].includes(k))) return json({ error: "参数无效。" });
      try {
        if (typeof params.turnId === "string" && params.turnId) {
          const row = await sql.prepare(`SELECT ${TURN_COLUMNS} FROM conversation_turns WHERE scope=? AND id=?`).bind(scope, params.turnId.slice(0, 150)).first<TurnRow>();
          if (!kept(row)) return json({ error: "当前会话中没有这条问答。" });
          const full = `问：${row.question}\n答${row.delivery === "uncertain" ? UNCONFIRMED : ""}：${row.answer}`;
          const offset = Math.max(0, Math.floor(typeof params.offset === "number" ? params.offset : 0));
          const slice = full.slice(offset, offset + 1800);
          return json({ id: row.id, time: row.time, text: slice, offset, nextOffset: offset + slice.length < full.length ? offset + slice.length : null, totalCharacters: full.length });
        }
        const query = typeof params.query === "string" ? params.query.trim().slice(0, 200) : "";
        if (!query) return json({ error: "请提供检索词 query，或用命中条目的 turnId 分页读取。" });
        const terms = new Set(tokenize(query));
        // Same bound as the bot's ConversationMemory.search: the newest 2000 rows of this scope.
        const rows = terms.size ? (await sql.prepare(`SELECT ${TURN_COLUMNS} FROM conversation_turns WHERE scope=? ORDER BY time DESC LIMIT 2000`).bind(scope).all<TurnRow>()).filter(kept) : [];
        const items = rows.map(row => ({ row, score: tokenize(`${row.question}\n${row.answer}`).reduce((n, t) => n + (terms.has(t) ? 1 : 0), 0) }))
          .filter(x => x.score > 0).sort((a, b) => b.score - a.score || b.row.time.localeCompare(a.row.time)).slice(0, 3)
          .map(({ row }) => ({ id: row.id, time: row.time, question: row.question.slice(0, 200), answer: row.answer.slice(0, 600), truncated: row.question.length > 200 || row.answer.length > 600, ...(row.delivery === "uncertain" ? { deliveryUnconfirmed: true } : {}) }));
        return json({ coverage: "仅当前聊天与当前用户的已完成问答；最多检索最近2000轮，早期无明确配对的记录不猜测恢复。", items });
      } catch {
        return text("会话记忆暂不可读，不会改用其他用户的记录。");
      }
    },
  };
}

const SEE_IMAGE_DESCRIPTION =
  "重新读取 QQ 图片（最多 3 张）。本条消息、它直接引用的那条消息里的图，以及问题指着图时提问者最近 10 分钟内发的图，通常已经直接附在这一轮的消息里（看【图片输入状态】），不用再调用。用于：【图片输入状态】说有图没取到时重试；或者提问者要看自己在本群更早发的图（7 天内最后一条带图消息）。看不到别人发的图和合并转发里的图，也不读取任何链接；没有图时会得到说明。";

/** #973, #1036: names where see_image looked, including the asker's own earlier images. */
export const NO_IMAGE = "（没有可分析的图片：这条消息和它引用的消息里都没有图片，提问者最近 7 天在本群也没有发过能读取的图。可以请群友重新发图，或者在问题里说明要看「刚发的图」「这张图」）";

export { imageMime };

/**
 * see_image (#892), read by the same reader as the images the turn already attached (#1036, turn-images.ts): the
 * relay's R2 copy first, then the router. Without images in the turn, the asker's own latest image message of the
 * last seven days in this epoch (#1036), never anyone else's.
 */
function seeImageTool(turn: ToolTurn, media: MediaBucket, router: RouterNamespace, deps: GroupToolDeps): HostTool {
  const now = () => deps.now?.() ?? Date.now();
  const read = imageReader({ groupId: turn.groupId, media, router, ...(deps.messageImages ? { index: deps.messageImages } : {}), now });
  return {
    name: "see_image",
    description: SEE_IMAGE_DESCRIPTION,
    parameters: Type.Object({ question: Type.Optional(Type.String({ description: "想从图里知道什么，留空则自动描述图片内容" })) }),
    effect: "external_read",
    async execute(_id, _params, signal) {
      let images = turnImageRefs(turn);
      if (!images.length && turn.userId && deps.messageImages) {
        const earlier = await deps.messageImages.latestOwn(turn.groupId, turn.userId, now()).catch(() => undefined);
        images = earlier ? turnImageRefs({ imageFiles: earlier.files, imageMessageIds: earlier.files.map(() => earlier.messageId ?? ""), imageSources: earlier.files.map(() => "earlier" as const) }) : [];
      }
      if (!images.length) {
        // `given` tells a message without images from selectors the router passed but this tool refused.
        return { ...text(NO_IMAGE), failures: [{ reason: "no_image", given: turn.imageFiles?.length ?? 0 }] };
      }
      const content: ToolContent[] = [];
      const unread: Unread[] = [];
      const failures: ToolFailure[] = [];
      for (const [index, image] of images.entries()) {
        signal?.throwIfAborted();
        // Only reviewed sentences reach the model; R2 and router errors go to the log and the trace (#964).
        const got = await read(image).catch((error): ImageRead => ({ unread: { text: UNAVAILABLE, failure: { reason: "internal_error", ...(logText(error) ? { error: logText(error)! } : {}) } } }));
        if ("unread" in got) { unread.push(got.unread); failures.push({ image: index + 1, ...got.unread.failure }); } else content.push(got.block);
      }
      if (!content.length) return { ...text(`（看图失败：${unread[0]!.text}）`), failures };
      if (unread.length) content.push({ type: "text", text: `（另有 ${unread.length} 张图没读到：${unread[0]!.text}）` });
      return { content, ...(failures.length ? { failures } : {}) };
    },
  };
}

/** The archive store the object and search_group_files share: D1 rows, GROUP_FILE_BUCKET bytes (#882). */
export function groupFileStore(db: D1Like, bucket: ArchiveR2): RemoteGroupFileStore {
  const sql = d1Sql(db);
  return new RemoteGroupFileStore(sql, r2GroupFileBucket(bucket, sql));
}

/** The bot's search_group_files on this group's archive (src/group-files/search-tool.ts). The group comes from the router. */
function searchGroupFilesTool(groupId: string, store: Pick<RemoteGroupFileStore, "search">): HostTool {
  return {
    name: "search_group_files",
    description: SEARCH_GROUP_FILES_DESCRIPTION,
    parameters: SEARCH_GROUP_FILES_PARAMETERS,
    effect: "read",
    async execute(_id, params) {
      const request = groupFileSearchRequest(params);
      if (typeof request === "string") return text(request);
      let found;
      try { found = await store.search(Number(groupId), request.terms, request.limit, request.filter); }
      catch { return text(SEARCH_GROUP_FILES_TEXT.unavailable); }
      return text(found.length ? formatGroupFileHits(found) : groupFileSearchEmpty(request.terms));
    },
  };
}

/** Public GitHub only, through the same reader and text as the bot (src/tools/github-reader.ts). */
function githubTool(reader: GithubReader): HostTool {
  return {
    name: "joye_github",
    description: JOYE_GITHUB_DESCRIPTION,
    parameters: JOYE_GITHUB_PARAMETERS,
    effect: "external_read",
    async execute(_id, params) {
      if (Object.keys(params).some(k => k !== "repo")) return text("参数无效：只能传仓库名 repo。");
      return text(await githubToolText(reader, typeof params.repo === "string" ? params.repo.trim().slice(0, 100) : undefined));
    },
  };
}

/** The newest daily report of the last 7 days, the window the bot's readLatestBrief keeps. */
const BRIEF_SQL = "SELECT date, body FROM public_reports WHERE kind = 'daily' AND date >= ? AND date <= ? ORDER BY date DESC, id LIMIT 1";
const BRIEF_DAYS = 7;

/**
 * The bot reads the brief it saved when it posted the report to the group; here the published report row in D1
 * (public_reports, written by the cloud report steps or the projection copy) is that brief. Only the report group has one.
 */
function todayBriefTool(groupId: string, sql: SqlDb, deps: GroupToolDeps): HostTool {
  return {
    name: "today_brief",
    description: TODAY_BRIEF_DESCRIPTION,
    parameters: Type.Object({}),
    effect: "read",
    async execute() {
      if (!deps.reportGroup || String(deps.reportGroup) !== groupId) return text(BRIEF_NOT_CONFIGURED);
      const today = dayIn(deps.now?.() ?? Date.now(), deps.zone);
      try {
        const row = await sql.prepare(BRIEF_SQL).bind(addDays(today, -BRIEF_DAYS), today).first<{ date: string; body: string }>();
        const body = row ? JSON.parse(row.body) as { from?: unknown; to?: unknown; content?: unknown } : undefined;
        if (!body || typeof body.from !== "string" || typeof body.to !== "string" || typeof body.content !== "string" || !body.content) return text(NO_BRIEF);
        return text(briefText(body.to, publicReportText({ kind: "daily", from: body.from, to: body.to, content: body.content }, deps.reportSite ?? { previous: [] })));
      } catch {
        return text("（日报暂时读不到，稍后再试）");
      }
    },
  };
}

/**
 * The asker's own level from the D1 copy of the bot's snapshot (#858 tables). The QQ id becomes the pseudonym with
 * the ingest's secret, like the bot's existingPseudonym: never assigned here, never logged, never another person.
 */
function contributorLevelTool(userId: string, sql: SqlDb, secret: string): HostTool {
  return {
    name: "contributor_level",
    description: CONTRIBUTOR_LEVEL_DESCRIPTION,
    parameters: Type.Object({}, { additionalProperties: false }),
    effect: "read",
    async execute(_id, params) {
      if (Object.keys(params).length) return text("参数无效：只能查询你自己的等级。");
      try {
        const seq = await sql.prepare(READ_PSEUDONYM).bind(await pseudonymHashAsync(secret, Number(userId))).first<{ seq: number }>();
        if (!seq) return text(NO_LEVEL);
        const label = pseudonymLabel(Number(seq.seq));
        const stats = await sql.prepare("SELECT rank, months, score FROM contributor_stats WHERE label = ?").bind(label).first<{ rank: number; months: number; score: number }>();
        if (!stats || stats.rank < 1) return text(NO_LEVEL);
        const thresholdsRow = await sql.prepare("SELECT value FROM kv_state WHERE namespace = 'contributors' AND key = 'thresholds'").first<{ value: string }>();
        let parsedThresholds: unknown;
        if (thresholdsRow) { try { parsedThresholds = JSON.parse(thresholdsRow.value); } catch { parsedThresholds = undefined; } }
        const thresholds = validThresholds(parsedThresholds) ? parsedThresholds : [...DEFAULT_THRESHOLDS];
        return text(levelText({ rank: Number(stats.rank) as Rank, months: Number(stats.months), score: Number(stats.score) }, thresholds));
      } catch {
        return text("等级记录暂时读不到，请稍后再试。");
      }
    },
  };
}

/**
 * current_model for one attempt (the loop builds it per model, like the bot's createModelAwareness): the curated
 * public name of the model this attempt runs on, never configuration. A cloud group is always an admitted group.
 */
export function currentModelTool(model: { provider: string; id: string }): HostTool {
  const snapshot = modelAwarenessText(publicName(model), false);
  return {
    name: "current_model",
    description: CURRENT_MODEL_DESCRIPTION,
    parameters: Type.Object({}, { additionalProperties: false }),
    effect: "read",
    async execute(_id, params) {
      return text(Object.keys(params).length ? CURRENT_MODEL_REFUSED : snapshot);
    },
  };
}

/** The member tools this turn may use, in toolNamesFor order. The loop still filters by role. */
export function createGroupTools(turn: ToolTurn, deps: GroupToolDeps): HostTool[] {
  const tools: HostTool[] = [];
  if (deps.sql && deps.forms) tools.push(...createFormTools(turn, { ...deps.forms, sql: deps.sql }));
  if (deps.sql) tools.push(corpusTool(turn.groupId, deps.sql, deps));
  if (deps.tinyfishKey) {
    const fetchedThisTurn = new Set<string>();
    tools.push(...webTools(deps.tinyfishKey, deps, turn, fetchedThisTurn));
    const saveDigest = saveLinkDigestTool(deps, turn, fetchedThisTurn);
    if (saveDigest) tools.push(saveDigest);
  }
  tools.push(githubTool(githubReaderFor(deps)));
  if (deps.sessions) tools.push(historyTool(turn.groupId, deps.sessions, deps));
  if (deps.sql && turn.userId) tools.push(conversationTool(`group:${turn.groupId}:user:${turn.userId}`, deps.sql));
  if (deps.media && deps.router) tools.push(seeImageTool(turn, deps.media, deps.router, deps));
  if (deps.sql) tools.push(todayBriefTool(turn.groupId, deps.sql, deps));
  if (deps.sql && deps.pseudonymSecret && turn.userId) tools.push(contributorLevelTool(turn.userId, deps.sql, deps.pseudonymSecret));
  if (deps.groupFiles) tools.push(searchGroupFilesTool(turn.groupId, deps.groupFiles));
  const media = deps.media;
  if (deps.cardRenderer && media?.put && turn.stagedCards) {
    tools.push(renderCardImageTool({ groupId: turn.groupId }, {
      renderer: deps.cardRenderer,
      media: { put: (k, v, o) => media.put!(k, v, o) },
      staged: turn.stagedCards,
      ...(deps.now ? { now: deps.now } : {}),
    }));
  }
  if (deps.groupFiles && media?.put && media.delete && deps.router && turn.userId) {
    tools.push(sendGroupFileTool({ groupId: turn.groupId, userId: turn.userId }, {
      store: deps.groupFiles,
      media: { get: k => media.get(k), put: (k, v, o) => media.put!(k, v, o), delete: k => media.delete!(k) },
      act: routerAct(deps.router),
      limit: deps.sendLimit ??= new GroupFileSendLimit(),
    }));
  }
  return tools;
}
