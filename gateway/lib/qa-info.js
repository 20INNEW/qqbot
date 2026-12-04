// 公开问答的「信息量」标记（#1338，#1642 补了寒暄和只在澄清的回答，#1655 补了有实词的上文追问）。
// 提问脱离上下文读不懂、整句只是寒暄，或回答主要在反问「你指哪条」时，公开页对访客和爬虫都是噪音：
// 页面加 noindex、不进 sitemap、不进服务端列表。判断只在这里，接口、sitemap 和 /qa/ 页都读 lowInfo。
// 不改库存原文，也不删 public_qa。
import { qaPublicText } from "./qa-document.js";

const URL_TOKEN = /https?:\/\/[^\s<>"'，。！？、；：（）()\p{Script=Han}]+/iu;
// 方括号里的占位（[图片]、【文件】）是附件，不是问题。
const PLACEHOLDER = /\[[^\]]{0,12}\]|【[^】]{0,12}】/g;
// 指代、语气和「请求动作」词。去掉它们以后什么都不剩，就说明这条提问自己没有内容。
// 长的在前，避免「评价一下」被拆成「评价」「一下」之后残留。
const FILLER = [
  "你是谁", "你是什么", "你叫什么", "你是干嘛的",
  "继续深挖", "深挖", "展开讲讲", "展开说说", "展开", "继续", "接着",
  "评价一下", "评价", "回答一下", "回答", "讲一下", "讲讲", "讲", "说说", "说一下", "说", "解释一下", "解释", "分析一下", "分析", "总结一下", "总结",
  "看一下", "看看", "看下", "看", "瞅瞅", "帮我", "帮忙", "请", "麻烦", "一下", "下",
  "上面", "上一条", "上一个", "上条", "以上", "刚才", "刚刚", "前面", "这条", "这张", "这个", "那个", "这些", "那些", "这里", "这", "那", "它", "此",
  "图片", "图", "链接", "消息", "内容", "东西", "问题", "产品", "现状", "是个", "这两个", "记一下", "真的", "什么", "反思",
  "怎么样", "怎么看", "如何", "吗", "呢", "吧", "啊", "呀", "哦", "嘛", "啥", "的", "了", "再", "也", "就", "是", "你", "我",
].sort((a, b) => b.length - a.length);
// 整句只是寒暄或夸奖，没有问题。去掉标点后必须整句匹配，避免「说得很好，但缓存怎么失效」。
const PHATIC = /^(?:你好|您好|在吗|早上好|晚上好|早安|晚安|哈{2,}|呵呵+|嘿嘿+|谢谢|感谢|多谢|辛苦了|说得很好|说的很好|说得对|说的对|不错|厉害|真棒|太棒了|太强了|666+|好呀|好的呀|可以的|笑死|哈哈哈+)[呀啊哇哦呢吧嘛了的]*$/u;
// 回答在问用户指的是哪一条。出现在某一句里；去掉这些句子后还剩一段实质说明，就不算「主要是澄清」。
const CLARIFY_CUES = ["指代不明确", "不确定你指", "我不确定你指", "你指的是哪", "你指哪", "哪一条", "哪条消息", "哪条问答", "哪条内容", "需要你补充", "请你补充", "请补充一下", "请补充具体", "没有足够的上下文", "缺少上下文", "缺少上文", "看不出你在问", "看不出你指", "你说的是哪", "你问的是哪", "你是指哪", "能具体说说", "补充一下你指", "我不清楚你指", "我不确定你在问", "你具体指"];
const CLARIFY_ONLY = /^(?:你(?:是指|指的是|说的是|问的是)|到底是指|指的是).{0,80}[？?]$/u;
const LEFTOVER = /^[个下吧呢啊呀哦嘛得很还]{1,2}$/u;
const SUBSTANTIVE_REST = 30;
// 整句对上才算。有实词，但离开上一轮就不能独立成搜（#1655）。不按字数收，避免误伤「ci是什么」「什么是 RAG」。
const CONTEXT_FOLLOWUP = [
  /^(?:今天|昨天|明天)是$/,
  /^(?:忽略|别管|不用管)(?:这个|那个|这|那)?日期(?:问题|错误|不对)?$/,
  /^日期(?:问题|不对|错了|有误)$/,
  /^(?:你|咋|怎么|为啥|为什么|就|只|才)*回复了?(?:一)?段$/,
  /^(?:你|咋|怎么|为啥|为什么|就|只|才)*回了(?:一)?段$/,
  /^(?:回复|回答)(?:被)?截断了?$/,
  /^(?:查看|打开|进入|看看)面板$/,
  /^(?:查看|打开|进入|看看)?(?:登录页|登陆页)$/,
  /^(?:嗯|哦|啊|好|行|对)+(?:继续|接着)(?:吧|啊|呀)?$/,
  /^(?:继续|接着)吧$/,
  /^(?:比如|例如|然后|还有|域名)呢$/,
  /^(?:你)?能干嘛$/,
];

/** 整句寒暄或夸奖。调用方已做过 qaPublicText 时直接传入也行。 */
export function isPhaticQuestion(question) {
  const text = qaPublicText(question).replace(/[\s\p{P}\p{S}]+/gu, "");
  return text.length > 0 && PHATIC.test(text);
}

const plain = (value) => value.replace(/[\s\p{P}\p{S}]+/gu, "");

/**
 * 回答主要在让用户澄清指代，没有留下一段能独立读的说明。
 * 同一条回答里澄清之后还有实质内容（去掉澄清句后不少于 30 字）时不算。
 */
export function isClarificationAnswer(answer) {
  const text = qaPublicText(answer).replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (CLARIFY_ONLY.test(text)) return true;
  if (!CLARIFY_CUES.some((cue) => text.includes(cue))) return false;
  const parts = text.split(/(?<=[。！？!?])/u).map((part) => part.trim()).filter(Boolean);
  const rest = parts.filter((part) => !CLARIFY_CUES.some((cue) => part.includes(cue))).join("");
  if (plain(rest).length >= SUBSTANTIVE_REST) return false;
  if (parts.length <= 1) {
    let body = text;
    for (const cue of CLARIFY_CUES) body = body.split(cue).join("");
    if (plain(body).length >= SUBSTANTIVE_REST) return false;
  }
  return true;
}

/** 去掉占位、空白和标点后的整句。只用于整句规则，不拆开还剩具体词的句子。 */
function bareQuestion(text) {
  return text.replace(PLACEHOLDER, "").replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 提问是否没有上下文就读不懂。有链接的提问（链接标题由 qaReadableQuestion 兜底）、有任何具体词的提问都不算。
 * 规则故意保守：宁可漏标，也不把有具体内容的短问题（「什么是 RAG」「ci是什么」）标成低信息。
 * #1642 把整句寒暄和「去掉指代后只剩产品/现状/什么」也算进来。
 * #1655 再补整句追问（时间没说完、别纠结日期、只回了一段、打开面板、嗯继续、比如呢）；判断仍只看这一条的文字。
 */
export function isLowInfoQuestion(question) {
  const text = qaPublicText(question);
  if (URL_TOKEN.test(text)) return false;
  if (isPhaticQuestion(text)) return true;
  const bare = bareQuestion(text);
  if (bare && CONTEXT_FOLLOWUP.some((pattern) => pattern.test(bare))) return true;
  let rest = bare.toLowerCase();
  if (!rest) return true;
  for (const word of FILLER) rest = rest.split(word).join("");
  return rest.length === 0 || LEFTOVER.test(rest);
}

/**
 * 接口字段：低信息才带 `lowInfo: true`，其他条目保持原来的形状。
 * `answer` 有则同时看回答是不是主要在澄清（#1642）。不传回答时只判断提问，和 #1338 相同。
 */
export function lowInfoField(question, answer) {
  if (isLowInfoQuestion(question) || (typeof answer === "string" && isClarificationAnswer(answer))) return { lowInfo: true };
  return {};
}

/** 同一条提问的合并键：去掉联系方式、空白和标点，小写。空串不合并。 */
export function qaQuestionKey(question) {
  return qaPublicText(question).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}
