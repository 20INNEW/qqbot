/**
 * 部分没答上（#1694）：从已送出的回答里用规则抽出「站内没有 / 没找到 / 没有讨论过 X」。
 * 不让模型自评，不花 token。一次回答最多一个短语。整条没答上仍由 isNoAnswer 判断，
 * 调用方在那时候不要再记这一条。引用「站内那条问答说……」不是缺口。
 * 写入前还要过 redactTerm（网页在 recordGapSignal 里，群在周任务里）。
 */
import { looksPrivate, maskPrivate } from "../redaction.js";

// 这句话是在引用站内已有的内容，不是在说站内没有。
const CITATION = /站内(?:那|这)(?:条|篇|个|则)|根据站内|站内有(?:一条|一篇)|站内问答说|站内的问答(?:说|写|里)|站内(?:检索|搜索|搜|查)?到了|站内(?:找到|搜到|查到)了/;

// 对象就在这句话里。先匹配更具体的（讨论过、讲 X 的），再匹配没找到的宾语。
const DIRECT: readonly RegExp[] = [
  // 逗号可以出现在括号里的号码之间，宾语一直取到「的问答 / 的同类面经」。
  /没(?:有)?找到讲([^。！？!?\n]{2,80}?)的(?:问答|讨论|内容|资料|面经|条目|汇总|介绍|说明)/,
  /站内没有([^。！？!?\n]{2,80}?)的同类(?:面经|问答|讨论|内容|资料|汇总|经验|问题)/,
  /(?:没有|没)(?:专门|具体)?讨论过(?!就|然后|再|先|把|将|所以|因此)([^。！？!?\n，,]{2,40})/,
  /没有专门讨论([^。！？!?\n，,]{2,40})/,
  /(?:这一轮|这轮|这次|本轮)[^。！？!?\n，,]{0,8}?没(?:有)?查到([^。！？!?\n，,]{2,40})/,
  /(?:站内|公开问答|资料库|知识库)[^。！？!?\n，,]{0,12}?没(?:有)?(?:查到|找到|搜到)(?!讲)([^。！？!?\n，,]{2,40})/,
];

// 没有点名对象：「关于 X，站内没有专门讨论。」「X，公开问答里也没有这类汇总。」
const LOOSE = /(?:站内|公开问答|资料库|知识库)[^。！？!?\n]{0,16}?(?:没有专门讨论|没有具体讨论|没有讨论|没(?:有)?讨论过|也没有这类|没有这类|没有同类)/;

const IN_SCOPE = /站内|公开|资料库|知识库|检索|这一轮|这轮|本轮|这次|讨论过|专门讨论/;

const GENERIC = /^(?:相关|有关|对应|具体|专门|这个|那个|这类|此类|该|一些|任何)?(?:资料|内容|信息|记录|讨论|问答|面经|汇总|问题|话题|东西|部分|结果|答案|介绍|说明|汇总)?$/;

// 脱敏空档必须是空白：邮箱规则遇非空白会把 @ 前面的话题一起吃掉。
// 全角空格先被收成普通空格，所以之后出现的全角空格只代表空档。
const MASK_GAP = "\u3000";
// 紧挨空档的「群 / 里 / QQ」是号码或 @ 的框词。群友、QQ机器人不在词边界上，不拆。
// 空档后面的「QQ」若接着「机器人」，是话题（QQ 机器人），不是框词（#1708）。
const RESIDUE_BEFORE_GAP = /(?:(?<![A-Za-z])QQ|群|里)(?=\s*\u3000)/giu;
const RESIDUE_AFTER_GAP = /\u3000\s*(?:(?<![A-Za-z])QQ(?!\s*机器人)|群)(?=\s|$)/giu;
// 「里」会贴在后面的话题上（里那套、里分享）。后面是面、头、程、由、解、边、外、子、氏时不拆（里面、里头、里氏）。
const RESIDUE_LI_AFTER_GAP = /\u3000\s*里(?![面头程由解边外子氏])/gu;

function sentences(text: string): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\n+/)) {
    for (const sentence of paragraph.split(/(?<=[。！？!?])/)) {
      const trimmed = sentence.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/** 去掉称呼、号码，以及因此留下的「群 / 里 / QQ」。整条仍像隐私的丢掉，不留残段。 */
function tidy(raw: string): string | null {
  let text = raw.normalize("NFKC").replaceAll(MASK_GAP, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  text = maskPrivate(text, MASK_GAP);
  // 号码经常包在括号里，脱敏会吃掉右括号，留下一个「(」。括号本身不是话题。
  text = text.replace(/[（()）[\]【】「」"'“”]/g, " ");
  // 号码或 @ 夹在话题中间时，空档两边的「群 / 里 / QQ」不是话题（#1703）。
  // 「里氏」和「QQ 机器人」是话题，不删（#1708，同一节）。
  text = stripMaskResidue(text).replaceAll(MASK_GAP, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:关于|对于|有关|讲)+/u, "");
  text = text.replace(/^[和与及、，,：:\s的了]+/u, "").replace(/[和与及、，,：:\s的了吗呢吧啊呀]+$/u, "").trim();
  text = text.replace(/\s+/g, " ").trim();
  if ([...text].filter((char) => /[\p{L}\p{N}]/u.test(char)).length < 2) return null;
  if (GENERIC.test(text.replace(/\s/g, ""))) return null;
  if (looksPrivate(text)) return null;
  return [...text].slice(0, 40).join("");
}

function stripMaskResidue(text: string): string {
  let next = text;
  let prev: string;
  do {
    prev = next;
    next = next.replace(RESIDUE_BEFORE_GAP, "").replace(RESIDUE_AFTER_GAP, MASK_GAP).replace(RESIDUE_LI_AFTER_GAP, MASK_GAP);
  } while (next !== prev);
  return next;
}

function clauseBefore(sentence: string, index: number): string | null {
  const parts = sentence.slice(0, index).split(/[，,；;]/).map((part) => part.trim()).filter(Boolean);
  const last = parts.at(-1);
  if (!last || [...last].length > 30) return null;
  return tidy(last);
}

function previousTopic(sentence: string | undefined): string | null {
  if (!sentence || CITATION.test(sentence) || LOOSE.test(sentence)) return null;
  const bare = sentence.replace(/[。！？!?\s]+$/g, "").trim();
  if (!bare || [...bare].length > 24 || /可以|建议|先|然后|应该|需要|\d/.test(bare)) return null;
  return tidy(bare);
}

function directTopic(sentence: string): string | null {
  if (!IN_SCOPE.test(sentence)) return null;
  for (const pattern of DIRECT) {
    const match = sentence.match(pattern);
    const topic = match?.[1] ? tidy(match[1]) : null;
    if (topic) return topic;
  }
  return null;
}

function looseTopic(sentence: string, previous: string | undefined): string | null {
  const at = sentence.search(LOOSE);
  if (at < 0) return null;
  return clauseBefore(sentence, at) ?? previousTopic(previous);
}

/** 一个话题短语；没有这类句子、只是引用站内内容、或短语里只剩号码时返回 null。 */
export function partialMissPhrase(answer: string | undefined): string | null {
  if (typeof answer !== "string") return null;
  const text = answer.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();
  if (!text) return null;
  const list = sentences(text);
  for (let i = 0; i < list.length; i++) {
    const sentence = list[i]!;
    if (CITATION.test(sentence)) continue;
    const topic = directTopic(sentence) ?? looseTopic(sentence, list[i - 1]);
    if (topic) return topic;
  }
  return null;
}
