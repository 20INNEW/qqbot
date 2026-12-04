// 同一处列表里，问题原文相同的公开问答不要显示成两条一样的链接（#1710）。
// 搜索结果、MCP search 和问夹夹的来源都读这里。不删行，不改 /qa/ 地址。
import { qaPublicText, qaReadableQuestion, stripReplyPrefix } from "./qa-document.js";
import { isLowInfoQuestion } from "./qa-info.js";

/** 标题不超过这么多个字，或者同名的几条都还留着，就要附上日期和回答开头。 */
export const QA_SHORT_TITLE = 10;
/** 副标题里回答开头的字数。 */
export const QA_LIST_OPENING = 16;

const DAY = /^\d{4}-\d{2}-\d{2}/;

/** 列表上看到的标题。和来源链接的可见文字同一套。 */
export function qaListTitle(question) {
  return qaReadableQuestion(question ?? "").trim();
}

/** 归组用的问题原文：联系方式和空白已经按公开标题的规则收过。 */
export function qaListKey(question) {
  return qaPublicText(question ?? "");
}

function answerChars(answer) {
  return [...qaPublicText(stripReplyPrefix(answer ?? ""))].length;
}

/** 回答更长优先；一样长则 `at` 更新的优先。`at` 相同则留调用方排在前面的那条。 */
function moreComplete(candidate, best) {
  const left = answerChars(candidate.answer);
  const right = answerChars(best.answer);
  if (left !== right) return left > right;
  const a = candidate.at || candidate.askedOn || "";
  const b = best.at || best.askedOn || "";
  return a !== b && a > b;
}

function pickComplete(rows, indexes) {
  let best = indexes[0];
  for (const index of indexes.slice(1)) if (moreComplete(rows[index], rows[best])) best = index;
  return best;
}

/** `YYYY-MM-DD · 回答开头`。日期或开头缺了就只留有的那一半；都没有则是空串。 */
export function qaListSubtitle(date, answer) {
  const raw = String(date ?? "");
  const day = DAY.test(raw) ? raw.slice(0, 10) : "";
  const opening = qaPublicText(stripReplyPrefix(answer ?? ""));
  const chars = [...opening];
  const head = chars.length > QA_LIST_OPENING ? `${chars.slice(0, QA_LIST_OPENING).join("")}…` : opening;
  return [day, head].filter(Boolean).join(" · ");
}

/**
 * 按问题原文归组，保持传入顺序。
 * 具体问题只留回答更长的一条，一样长留更新的。无上下文短句都留下；日期和回答开头也一样的，仍只留更完整的那条。
 * 短标题，或同名且还留着多条的，带 `subtitle`。
 * @returns {{ index: number, subtitle?: string }[]}
 */
export function dedupeQaEntries(rows) {
  const groups = new Map();
  rows.forEach((row, index) => {
    const key = qaListKey(row?.question);
    const id = key || `\0${index}`;
    const bucket = groups.get(id);
    if (bucket) bucket.push(index);
    else groups.set(id, [index]);
  });
  const drop = new Set();
  const note = new Set();
  for (const indexes of groups.values()) {
    const title = qaListTitle(rows[indexes[0]]?.question);
    const short = [...title].length > 0 && [...title].length <= QA_SHORT_TITLE;
    let kept = indexes;
    if (indexes.length > 1 && qaListKey(rows[indexes[0]]?.question)) {
      const separate = indexes.every((index) => isLowInfoQuestion(rows[index]?.question ?? ""));
      if (!separate) kept = [pickComplete(rows, indexes)];
      else {
        const bySub = new Map();
        for (const index of indexes) {
          const sub = qaListSubtitle(rows[index]?.askedOn, rows[index]?.answer);
          const list = bySub.get(sub) ?? [];
          list.push(index);
          bySub.set(sub, list);
        }
        kept = [...bySub.values()].map((list) => pickComplete(rows, list)).sort((a, b) => a - b);
      }
      for (const index of indexes) if (!kept.includes(index)) drop.add(index);
    }
    if (short || kept.length > 1) for (const index of kept) note.add(index);
  }
  return rows.flatMap((_, index) => {
    if (drop.has(index)) return [];
    if (!note.has(index)) return [{ index }];
    const subtitle = qaListSubtitle(rows[index]?.askedOn, rows[index]?.answer);
    return [subtitle ? { index, subtitle } : { index }];
  });
}

/**
 * 问答列表里的同名条目。非问答原样留下。`askedOn` 返回 `YYYY-MM-DD`，写进副标题；新旧比较用条目自己的 `t`。
 * 只有需要分辨的条目带 `listSubtitle`。
 */
export function collapseDuplicateQa(items, askedOn) {
  const indexes = [];
  const rows = [];
  items.forEach((item, index) => {
    if (item?.kind !== "qa") return;
    indexes.push(index);
    rows.push({
      question: item.question?.text ?? "",
      answer: item.answer?.text ?? "",
      at: typeof item.t === "string" ? item.t : "",
      askedOn: askedOn(item) || "",
    });
  });
  const kept = dedupeQaEntries(rows);
  const byIndex = new Map(kept.map((row) => [indexes[row.index], row.subtitle]));
  return items.flatMap((item, index) => {
    if (item?.kind !== "qa") return [item];
    if (!byIndex.has(index)) return [];
    const subtitle = byIndex.get(index);
    if (!subtitle) return [item];
    return [{ ...item, listSubtitle: subtitle }];
  });
}
