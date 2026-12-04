/** #1333: what the model reads from web_fetch when the link is already stored, and the save_link_digest tool's description. No Node imports. */
import type { PublicSite } from "../dashboard/digest-core.js";
import type { LinkDigest } from "./store.js";

export const SAVE_LINK_DIGEST_DESCRIPTION =
  "web_fetch 读完一篇链接、写好回答之后调用：把这篇的一段话总结（不超过 300 字）和 3 到 6 条要点存下来，供解读页和之后问同一链接的群友用。只存对文章本身的概括，不要写提问人、群号、QQ 号或这次对话的内容。只能用于刚抓取过的链接。";

/** The digest page's address on the public site, or undefined while no site is configured (then the reply names no link). */
export function digestPageUrl(site: PublicSite | undefined, key: string): string | undefined {
  return site?.current ? new URL(`digest/${key}`, site.current).href : undefined;
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The tool result for a stored link: the text, the stored digest, and what to say. The page is not fetched again. */
export function cachedPageText(stored: LinkDigest, pageUrl: string | undefined, now: number): string {
  const days = Math.max(0, Math.floor((now - stored.fetchedAt) / 86_400_000));
  const link = pageUrl ? `完整解读在这里：${pageUrl}` : "";
  const lines = [
    `【这篇之前有群友问过】正文是 ${days === 0 ? "今天" : `${days} 天前`}（${ymd(stored.fetchedAt)}）抓取并存下的，不用也不要再 web_fetch 一次。`,
    `回答要求：开头用一句话告诉提问人「这篇之前有群友问过，${link ? "完整解读在这里" : "完整解读已经存下了"}」${pageUrl ? `并附上链接 ${pageUrl}` : ""}；然后只针对这位提问人的具体问题补充，不要把整篇再讲一遍。`,
  ];
  if (stored.summary) lines.push(`之前写下的解读摘要：${stored.summary}`);
  if (stored.points.length) lines.push(`要点：\n${stored.points.map(p => `- ${p}`).join("\n")}`);
  lines.push(`【${stored.title || stored.url}】\n${stored.body}`);
  return lines.join("\n");
}

/** Appended to a fresh fetch: asks for the digest to be filed once the answer is written. */
export function fetchedFreshHint(url: string): string {
  return `\n\n（这篇已存下 30 天，之后有人再问不会重新抓取。回答写好后，请调用 save_link_digest 存一段话总结和要点，url 填 ${url}。）`;
}
