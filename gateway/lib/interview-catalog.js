// #1697：公开面经为 0 时，MCP 和 llms.txt 不要把 get_interview 说成现在能读到全文。
// 文案只在这里。不改 vendored tools.json：有面经之后这句话就不该再出现。

export const NO_PUBLISHED_INTERVIEW_HINT = "目前还没有公开面经，找面试经验请先用 `search`";

export const CATALOG_MS = 1_200;
// 远短于 /llms.txt 的五分钟，空目录提示不会在已有面经之后留很久。
export const CATALOG_CACHE_MS = 15_000;
const LIST = "/api/public/interviews?page=1";

let cached = null;
let inflight = null;
let generation = 0;

export function clearInterviewCatalogCache() {
  cached = null;
  inflight = null;
  generation += 1;
}

/** 测试用：让下一笔读取错过缓存，不必真等 CATALOG_CACHE_MS。 */
export function expireInterviewCatalogCache() {
  if (cached) cached.at -= CATALOG_CACHE_MS + 1;
}

function fresh(now = Date.now()) {
  if (!cached || now - cached.at >= CATALOG_CACHE_MS) return undefined;
  return cached.empty;
}

function current(token) {
  return token === undefined || token === generation;
}

/** 确认过的结果。可以盖过「超时 / 失败」记下来的未确认。 */
export function rememberInterviewCatalog(empty, token) {
  if (typeof empty !== "boolean" || !current(token)) return;
  cached = { at: Date.now(), empty, confirmed: true };
}

function rememberUnconfirmed(empty, token) {
  if (!current(token)) return;
  const now = Date.now();
  if (cached?.confirmed && now - cached.at < CATALOG_CACHE_MS) return;
  cached = { at: now, empty, confirmed: false };
}

/**
 * 本轮 search 已经读到的面经组。有条目、total > 0，或公司 / 岗位 / 轮次任一列表非空，就能确定不是空目录。
 * 过滤后的空页不能当成目录是空的：公司、岗位、轮次都可以是空字符串。
 */
export function interviewSectionHasPublished(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.items) && body.items.length > 0) return true;
  if (typeof body.total === "number" && Number.isFinite(body.total) && body.total > 0) return true;
  for (const key of ["companies", "roles", "rounds"]) {
    if (Array.isArray(body[key]) && body[key].length > 0) return true;
  }
  return false;
}

/** 未筛选的公开列表：total 为 0 且 items 为空。缺字段或对不上都不算空，避免接口故障时说成没有面经。 */
export function emptyInterviewCatalog(body) {
  return !!body && body.total === 0 && Array.isArray(body.items) && body.items.length === 0;
}

export function describeGetInterview(description, empty) {
  if (!empty || typeof description !== "string") return description;
  const base = description.endsWith("。") ? description : `${description}。`;
  return `${base}${NO_PUBLISHED_INTERVIEW_HINT}。`;
}

/** 只改 get_interview 的 description。空目录为否时返回原数组，方便和契约逐字比较。 */
export function toolsWithInterviewNote(tools, empty) {
  if (!empty) return tools;
  return tools.map((tool) => tool.name === "get_interview"
    ? { ...tool, description: describeGetInterview(tool.description, true) }
    : tool);
}

export function interviewLlmsTitle(title, empty) {
  return empty ? `${title}。${NO_PUBLISHED_INTERVIEW_HINT}。` : title;
}

export function zeroResultsMessage(empty) {
  const base = "当前可访问内容中未找到匹配结果";
  return empty ? `${base}。${NO_PUBLISHED_INTERVIEW_HINT}。` : base;
}

function firstSettled(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

function track(work) {
  const hit = fresh();
  if (hit !== undefined) return Promise.resolve(hit);
  // 已经记过一笔（哪怕过期）就不要再挂在那次没返回的读取上，否则列表一直不返回时每次都再等 1.2 秒。
  if (!inflight || cached) {
    const token = ++generation;
    const job = Promise.resolve().then(() => work(token)).finally(() => {
      if (inflight === job) inflight = null;
    });
    inflight = job;
  }
  return firstSettled(inflight, CATALOG_MS).then((value) => {
    if (value === undefined) {
      rememberUnconfirmed(false);
      return false;
    }
    return value;
  });
}

async function readCatalog(read, token) {
  let res;
  try {
    res = await read(LIST);
  } catch {
    res = undefined;
  }
  if (!res || res.status !== 200) {
    rememberUnconfirmed(false, token);
    return false;
  }
  const empty = emptyInterviewCatalog(res.body);
  rememberInterviewCatalog(empty, token);
  return empty;
}

async function readCatalogLoad(load, token) {
  let res;
  try {
    res = await load(LIST);
  } catch {
    res = undefined;
  }
  if (!res || res.status !== 200 || typeof res.json !== "function") {
    rememberUnconfirmed(false, token);
    return false;
  }
  try {
    const empty = emptyInterviewCatalog(await res.json());
    rememberInterviewCatalog(empty, token);
    return empty;
  } catch {
    rememberUnconfirmed(false, token);
    return false;
  }
}

/**
 * read 是 MCP 的 publicReader：成功时 `{ status, body }`。
 * 超时、失败、形状不对都返回 false，调用方保持契约原文。
 * 同一 isolate 里 15 秒内不再为了这次判断等满 CATALOG_MS。
 */
export async function noPublishedInterviews(read) {
  if (typeof read !== "function") return false;
  return track((token) => readCatalog(read, token));
}

/** load 是 llms.txt / sitemap 用的公开读取，返回 Response。和 noPublishedInterviews 共用短缓存。 */
export async function loadSaysNoInterviews(load) {
  if (typeof load !== "function") return false;
  return track((token) => readCatalogLoad(load, token));
}
