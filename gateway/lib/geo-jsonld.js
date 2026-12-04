// 问答页、答案页、首页的结构化数据，以及页面上「来自夹夹 QQ 群讨论」一行（#795）。
// 字段只取页面上看得到的文字，且都先过 qaPublicText；不放作者、QQ 号、昵称。JSON-LD 的转义和每周精选共用同一个函数。
import { qaPublicText, qaReadableQuestion } from "./qa-document.js";
import { jsonLdScript } from "./weekly-picks.js";

export const SITE_NAME = "夹夹";
const NAME_MAX = 110;

/** 公开日期按墨尔本时间（和后台、日报一致）。无法解析返回 undefined。 */
export function publicDate(t) {
  const ms = typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;
  if (!Number.isFinite(ms)) return undefined;
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms)); }
  catch { return new Date(ms).toISOString().slice(0, 10); }
}

const absolute = (origin, path) => (origin ? `${origin}${path}` : path);
const clip = (text, max) => { const chars = [...text]; return chars.length <= max ? text : chars.slice(0, max).join("").replace(/\s+$/, "") + "…"; };

/** 正文里的出处行：来源说明、日期（有的话）和指向原始讨论的链接。 */
export function provenanceLine(date, href, label = "查看原始讨论") {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const when = date ? ` · <time datetime="${esc(date)}">${esc(date)}</time>` : "";
  const link = href ? `。<a href="${esc(href)}">${esc(label)}</a>` : "";
  return `<p id="provenance" style="color:#6b645a;font-size:0.9rem">来自夹夹 QQ 群讨论，审核后公开${when}${link}</p>`;
}

/** QAPage。问答页的正文就是原始讨论，所以出处链接指向 /discussions?id=。 */
export function qaJsonLd({ question, answer, t, code }, canonical) {
  const q = qaReadableQuestion(question.text);
  const a = qaPublicText(answer.text);
  const created = publicDate(question.t ?? t);
  const node = {
    "@type": "Question",
    name: clip(q || "问答", NAME_MAX),
    text: qaPublicText(question.text) || "问答",
    ...(created ? { dateCreated: created } : {}),
    answerCount: a ? 1 : 0,
    ...(a ? { acceptedAnswer: { "@type": "Answer", text: a, url: `${canonical}#answer`, ...(publicDate(answer.t ?? t) ? { dateCreated: publicDate(answer.t ?? t) } : {}) } } : {}),
  };
  return jsonLdScript({ "@context": "https://schema.org", "@type": "QAPage", url: canonical, mainEntity: node });
}

/** Article。publisher 是「夹夹」。日期来自答案的 createdAt / updatedAt。 */
export function entryJsonLd(entry, canonical, origin) {
  const published = publicDate(entry.createdAt);
  const modified = publicDate(entry.updatedAt) ?? published;
  return jsonLdScript({
    "@context": "https://schema.org",
    "@type": "Article",
    headline: clip(qaPublicText(entry.title) || "答案", NAME_MAX),
    ...(published ? { datePublished: published } : {}),
    ...(modified ? { dateModified: modified } : {}),
    mainEntityOfPage: canonical,
    inLanguage: "zh-CN",
    publisher: { "@type": "Organization", name: SITE_NAME, ...(origin ? { url: origin } : {}) },
  });
}

/** 问答页的出处一行和 JSON-LD。`item` 是公开接口返回的那条问答，`href` 是规范地址。 */
export function qaGeo(item, href) {
  return {
    provenance: provenanceLine(publicDate(item.question?.t ?? item.t), `/discussions?id=${item.code}`),
    jsonLd: qaJsonLd(item, href),
  };
}

/** 答案页的出处一行（链接回第一条原始讨论）和 JSON-LD。 */
export function entryGeo(entry, href, origin) {
  const source = (Array.isArray(entry.sourceIds) ? entry.sourceIds : []).find((id) => typeof id === "string" && /^[a-f0-9]{24}$/.test(id));
  return {
    provenance: provenanceLine(publicDate(entry.updatedAt ?? entry.createdAt), source ? `/qa/${source}` : undefined),
    jsonLd: entryJsonLd(entry, href, origin),
  };
}

/** 首页：WebSite + Organization。不加 SearchAction（/search 在 robots 里屏蔽）。 */
export function siteJsonLd(origin) {
  const url = absolute(origin, "/");
  return jsonLdScript({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${url}#website`, name: SITE_NAME, url, inLanguage: "zh-CN" },
      { "@type": "Organization", "@id": `${url}#organization`, name: SITE_NAME, url },
    ],
  });
}
