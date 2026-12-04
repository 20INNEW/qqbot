// 公开页的 Markdown 版本（#1369）。
// 文字和 HTML 同源：qa-document.js 的 qaContent / entryContent 决定一次，HTML 正文和这里各自只管标记。
// 这里不读 User-Agent，不另写脱敏；进来的文字已经过 qaPublicText。
// 「相关」小节随切片 5 的相关链接补上；没有相关内容的页不写空小节。
import { entryContent, qaContent } from "./qa-document.js";

/** 显式地址：规范路径后加 `.md`。规范短名只含字母、数字、汉字和连字符，所以后缀不会和真实路径冲突。 */
export function stripMarkdownSuffix(pathname) {
  return typeof pathname === "string" && pathname.length > 4 && pathname.endsWith(".md") ? pathname.slice(0, -3) : undefined;
}

// `Accept` 里 text/markdown 的权重严格高于 text/html 时才给 Markdown。通配符只代表 HTML 的默认，
// 不会把只写 `*/*` 的客户端（浏览器、curl）变成 Markdown。权重相同时，两者都写明了就看谁排在前面；
// HTML 只靠通配时 Markdown 胜出，这是 agent 常写的 `text/markdown, */*`。
export function prefersMarkdown(accept) {
  if (typeof accept !== "string" || !accept || accept.length > 1024) return false;
  let md; let html; let htmlWide = 0;
  accept.split(",").forEach((part, order) => {
    const [type, ...params] = part.trim().toLowerCase().split(";").map((x) => x.trim());
    const q = params.map((x) => /^q=(\d(?:\.\d{0,3})?)$/.exec(x)).find(Boolean);
    const weight = q ? Math.min(1, Number(q[1])) : 1;
    if (type === "text/markdown") md = md && md.q >= weight ? md : { q: weight, order };
    else if (type === "text/html") html = html && html.q >= weight ? html : { q: weight, order };
    else if (type === "text/*" || type === "*/*") htmlWide = Math.max(htmlWide, weight);
  });
  if (!md || md.q <= 0) return false;
  const htmlQ = html ? html.q : htmlWide;
  if (md.q !== htmlQ) return md.q > htmlQ;
  return html ? md.order < html.order : true;
}

/** 行内文字转义：只处理会改变结构的标记，纯文字保持原样。 */
export function mdText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/[`*_<>\[\]]/g, (c) => `\\${c}`)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2")
    .replace(/^([#+\-=~|])(?=[#+\-=~|]*(?:\s|$))/, "\\$1");
}

const link = (label, href) => `[${mdText(label)}](${href})`;

function section(lines, heading, items) {
  if (items.length) lines.push("", `## ${heading}`, "", ...items);
}

/** 第一行是规范地址（HTML 版本），链接一律绝对。 */
export function qaMarkdown(question, answer, canonicalHref) {
  const c = qaContent(question, answer);
  const lines = [canonicalHref, "", `# ${mdText(c.title)}`];
  if (c.answer) lines.push("", mdText(c.answer));
  return `${lines.join("\n")}\n`;
}

/** `absolute(path)` 把站内路径变成绝对地址。 */
export function entryMarkdown(entry, canonicalHref, absolute) {
  const c = entryContent(entry);
  const lines = [canonicalHref, "", `# ${mdText(c.title)}`];
  if (c.conclusion) lines.push("", mdText(c.conclusion));
  section(lines, "要点", c.points.map((p, i) => `${i + 1}. ${mdText(p)}`));
  if (c.sides.length) {
    lines.push("", "## 各方的理由");
    for (const side of c.sides) {
      lines.push("", `### ${mdText(side.label)}`);
      if (side.reasons.length) lines.push("", ...side.reasons.map((r) => `- ${mdText(r)}`));
    }
  }
  if (c.consensus) lines.push("", mdText(c.consensus));
  section(lines, "来源", c.sources.map((id, i) => `- ${link(`原始讨论 ${i + 1}`, absolute(`/qa/${id}`))}`));
  return `${lines.join("\n")}\n`;
}
