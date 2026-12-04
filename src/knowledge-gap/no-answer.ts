/**
 * 回答结束时判断"明确没答上"（#1200）。只用规则，不让模型自评，不花 token。
 * 只看已送出的回答：超时、失败、中止、被拒、转人工提示都不算（它们有自己的 status），
 * 所以 no_answer = 服务正常但内容里没有。
 */
const MISS = [
  // 动词本身就够：「没找到。」「查不到。」后面不必再跟名词。
  /(?:没有?|未能?)(?:找到|查到|搜到|翻到|搜出来|查出来|检索到)|(?:找|查|搜|翻)不到|搜不出来|查不出来/,
  // 「没有任何地方查到」：「没有」和动词之间可以夹别的词。
  /没有任何[^。！？\n，,]{0,12}?(?:查到|找到|搜到|翻到|搜出|查出)/,
  /什么(?:都|也)(?:没|不)(?:找|查|搜|翻|有|出)/,
  /(?:没有|没能|未能?|找不到|没找到|查不到|没查到|没搜到|搜不到)[^。！？\n]{0,12}(?:相关|对应|这方面|这个|该)?[^。！？\n]{0,6}(?:资料|内容|信息|记录|答案|条目|讨论|结论)/,
  /(?:资料库|知识库|群里|语料)[^。！？\n]{0,10}(?:没有|没收录|没提到|没讨论过|暂无|还没有)/,
  /没人[^。！？\n，,]{0,3}(?:聊|讨论|提|说|谈)过/,
  // 「搜索引擎也没返回对得上的资料」（#1304）。
  /没(?:有)?返回[^。！？\n，,]{0,10}(?:资料|结果|内容|信息)/,
  // 「没收录」要有范围（站内/资料库/知识库/我这边），或整句只剩它；「这篇文章没收录进合集」不是在说没答上。
  /(?:站内|资料库|知识库|我这边)[^。！？\n，,]{0,6}没(?:有)?收录/,
  /^[\s.…。]*还?没(?:有)?收录[\s。！？!?.…]*$/,
  /(?<![人家])(?:不确定|不清楚|不知道|无法确定|没法确定|无法确认|没法确认|无法回答|回答不了|答不上来)/,
  // 「我再看看」整句只剩这个：没给结论，是在拖。
  /^\s*我?再(?:看看|查查|找找|搜搜)\s*[。！？!?~]*\s*$/,
  /(?:暂时|目前|还)(?:没有|没法|无法)[^。！？\n]{0,8}(?:回答|给出|确认)/,
  /\b(?:could not|couldn't|can't|cannot|unable to|did not|didn't|do not|don't)\s+(?:find|locate|know|answer)\b/i,
  /\b(?:found|find)\s+nothing(?=\s*(?:[.!?]|$)|\s+(?:about|relevant|in the (?:docs?|documentation|archive|knowledge base)|here|there)\b|\s+(?:at all|on (?:the|this|that) (?:site|topic|subject)|(?:matching|related to)(?:\s+(?:(?:that|this|the|your|my|a|an)\s+)?(?:"[^"]*"|[\w-]+(?:\s+(?!(?:in|on|at|to|for|with|that|which|who|would)\b)[\w-]+)?))?|for (?:that|this|the) query)(?=\s*(?:[.!?,;]|$)|\s+(?:about|regarding)\b))|\bnothing\s+(?:relevant\s+)?(?:was\s+)?(?:found|came up|turned up)\b/i,
  /\bno\s+(?:relevant\s+)?(?:information|results?|answers?|records?|entries|mentions?)\b/i,
  /\bnot sure\b|\b(?:won't|will not|wouldn't) (?:just )?guess\b|\bno one (?:has )?(?:talked|discussed|mentioned)\b/i,
];

// 这些句子本身不是答案：道歉、让用户换问法或补充信息。
const FILLER = /抱歉|对不起|不好意思|换个|换一|换成|补充|提供更多|更具体|\bsorry\b|\bapolog|\brephrase\b|\bmore (?:detail|context|specific)|\btry (?:asking|rewording|a different)/i;
// 「帮你读/看一下」只有句子到这里就结束才是附言；后面跟冒号或更多内容（帮你看一下：把 timeout 调到 60 秒）是在给做法。
// 收尾话术（#1265）：请对方把链接/原文贴过来，或猜测这可能是虚构的。它们是没答上之后的附言，不是答案；
// 即使写成「如果你有链接可以贴给我」的条件句也一样。带转折（但/不过……）的不算，转折后面可能是内容。
const CLOSING = /(?:请|可以|能|麻烦|欢迎|不妨)[^。！？\n]{0,12}(?:贴|发|转|给|提供)给我|(?:贴|发|转)给我|(?:看起来|看上去|似乎|可能|或许|也许|大概|应该)[^。！？\n]{0,8}(?:是|为)?[^。！？\n]{0,4}虚构|(?:我)?帮你(?:读|看)(?:一下|一看|看)(?=[^。！？!?\n:：]{0,6}[。！？!?\n]*$)|\b(?:(?:looks?|seems?|appears?)\s+(?:to be\s+)?|(?:may|might|could|probably|possibly)\s+(?:just\s+)?be\s+)(?:fictional|made[- ]up)\b|\b(?:please|feel free to)\s+(?:share|send|paste)\b/i;
// 英文没有空格也按字母数算（bare 会去掉空格），一句话更长，放宽上限。
// 其中「不会去猜」本身就是在说没答上；单独的「可能是虚构」「请贴原文」「帮你读一下」只是附言。
// 「不会猜」只有「我不会（去）猜」，或同段有找不到/查不到，才是在说没答上；「模型不会猜用户的意图」是在讲别的。
const GUESS = /不会(?:去)?猜/;
// 「我不会猜」，或逗号拆开后单独成片、没有主语的「也不会（去）猜」；「模型/他/数据库不会猜」有指代主语，不算。
const GUESS_SELF = /我(?:也)?不会(?:去)?猜|^也不会(?:去)?猜/;
// 「可能是虚构」加上「请贴原文」：两句凑在一起就是在说没答上；单独一句不算。
const FICTIONAL = /虚构|\b(?:fictional|made[- ]up)\b/i;
const ASK_PASTE = /(?:贴|发|转|提供)给我|\b(?:share|send|paste)\b/i;
// 「我拿到 URL 可以直接读正文再解读」（#1304）：要有承诺词（我可以/能/会/就 读/看，或 拿到……后）和资源词才是收尾客套话；
// 「看到文档里写读超时」的「读」是内容。句子里有数字、反引号或等号的一律不算。
const READ_RESOURCE = /URL|链接|网址|文档|仓库|地址|来源|出处/i;
const READ_PROMISE = /我(?:可以|能|会|就)(?:直接)?(?:读|看|解读|抓)|(?:拿到|收到)[^。！？\n，,：:]{0,12}(?:后|之后)?[，,]?我?(?:再|可以|就能|就会|就)?来?(?:直接)?(?:读|看|解读|帮你查)/;
const CLOSING_MAX = 30;
const CLOSING_MAX_EN = 80;
// 「我搜了一圈」这类铺垫只交代做过什么，不是正文内容。
const PREAMBLE = /^(?:这个|这|那个)?(?:我|已经|刚|刚才)*(?:搜|查|找|翻|检索|看|问)了(?:[一二两三四五六七八九十几多好\d]+(?:圈|遍|轮|次|回|趟|下)|半天|好久|很久|许久|好半天)$|^(?:我把?)?站内都?(?:翻|找|查|搜)了一遍$|^(?:我)?(?:翻|找|查|搜)遍了站内$|^(?:这个|这|那个)?(?:我|已经|刚|刚才)*(?:搜|查|找|翻)遍了?$|^(?:i|ive|ihave)?(?:searched|looked|checked|dug)(?:around|at(?:the)?(?:site|docs|documentation|archive)|(?:the)?whole(?:site|docs|documentation|archive)|throughit|everything|everywhere|(?:the)?(?:site|docs|documentation|archive|knowledgebase))?$/i;
// "但"后面接内容：前半句的"不确定"只是铺垫。条件句（如果不知道……，建议……）同理，它给的是下一步做法。
const CONTRAST = /(?:但是?|不过|然而|可是|只是|\bbut\b|\bhowever\b|\bthat said\b)\s*\S[\s\S]{3,}/i;
const CONDITIONAL = /^\s*(?:如果|若是?|要是|假如|倘若|\bif\b|\bwhen\b)/i;
// 开头直接说没找到，或先交代查过、紧接着说没找到（#1301：「我查了，但没找到……」）。这里的「但」只是交代结果，不是转折到内容。
// 只有这句话里没有别的转折（「没找到官方说明，不过可以这样做」）才按没答上处理。
const LEAD_MISS = /^\s*(?:(?:(?:我|已经|刚|刚才|都)*(?:搜|查|找|翻|检索|看)(?:了|过|遍了?)[^。！？\n，,：:]{0,8}[，,]?\s*(?:但是?|不过|然而|可是|却|结果)?[，,]?\s*(?:还是|都|却|暂时|目前|依然|仍然|始终)*)?(?:(?:没有?|未能?)(?:找到|查到|搜到|翻到|检索到|搜出|查出)|(?:找|查|搜|翻)不到)|i\s+(?:searched|looked|checked|dug)[^.!?\n]{0,60}?,?\s*(?:but|and)\s+(?:i\s+)?(?:could ?n[o']t find|can't find|did ?n[o']t find|found (?:nothing|no\b))|(?:i\s+)?(?:could ?n[o']t find|can't find|did ?n[o']t find))/i;
// 这类开头之后的收尾：说明没法给、猜可能的原因、请对方补充信息、提议换个问题。它们只在开头已经说没答上时才当作附言。
// 「没法给你」后面带转折（但/不过）或具体内容，就是在给内容，不算。
const TAIL_REFUSE = /^\s*(?:(?:所以|因此|因而)[，,]?)?我?(?:没法|无法|不能)(?:给你|给出|提供|告诉你)/;
const CAUSE_LEAD = /^\s*(?:可能(?:的|存在以下[^。！？\n：:]{0,4})(?:情况|原因|解释)|possible (?:reasons?|causes?))/i;
const ASK_LEAD = /^\s*(?:(?:另外|此外|还有|或者)?[，,]?\s*(?:如果|若是?|要是|假如)[^。！？\n]*?(?:提供|给我|告诉我|说一声|告诉一声|补充|贴|发)|if you (?:can |could )?(?:share|provide|send|paste))/i;
// 请对方补充信息要以「我可以/我再/我来」收尾（整句都是请求，承诺后面不再跟冒号引出的做法）：「如果你想加缓存，在 wrangler.toml 里提供一个 KV 绑定」是做法。
const ASK_PROMISE = /(?:我可以|我再|我来|我就|我会|我能|\bI(?:'ll| can| could| will| would)\b)[^。！？\n：:]*[：:。！？!?.]?\s*$/i;
// 请对方补信息的引导句以冒号收尾，后面跟的列表是要对方补的东西（#1304）：「如果想继续排查，能补充这些信息会更有帮助：」。
const ASK_COLON = /(?:补充|提供|告诉我|给我)[^。！？\n：:]{0,16}(?:信息|内容|资料|细节|线索|以下|下面|这些)[^。！？\n：:]{0,10}[：:]\s*$/;
// 没找到之后猜来源：「看起来……不是公开可查的……也可能是内部或自研组件的命名」（#1304）。带做法、转折、数字配置的不算。
const SOURCE_GUESS = /(?:看起来|看上去|似乎|可能|或许|也许|大概)[^。！？\n]{0,24}(?:不是公开|并非公开|非公开|没有公开|不对外|内部|自研|私有|自家)|也?可能是(?:内部|自研|私有|自家)/;
const SOURCE_ACTION = /建议|可以|需要|必须|先|然后|所以|因此|应该/;
const sourceGuess = (sentence: string): boolean =>
  SOURCE_GUESS.test(sentence) && !SOURCE_ACTION.test(sentence) && !CONTRAST.test(sentence) && !CONDITIONAL.test(sentence) && !substantive(sentence) && bare(sentence).length <= 60;
const IRRELEVANT = /无关的|不相关|不相干|没关系/;
// 句首指代搜索结果的「无关/没关系」才是在说搜到的东西不相干；「D1 单库上限是 10 GB，跟你的表数量没关系」是在讲事实。
const RESULT_LEAD = /^\s*(?:搜索|检索|查询|搜到|查到|返回|结果|这些|其中|那些|它们?|这个|该|以上)/;
// 数字、赋值、命令、配置文件：出现这些就是具体内容，不是猜测或附言。
const SUBSTANCE = /\d|=|\b(?:wrangler|npm|pnpm|curl|sql)\b|\.(?:toml|json|ya?ml|[jt]s)\b/i;
const LIST_ITEM = /^\s*(?:[-*•·]|\d+[.、)）])\s*/;
// 列表项以动词开头：写的是做法，不是原因。
const ACTION = /^\s*(?:请|先|再|然后|可以|建议|把|将|在|用|使用|设置|设成|改|调|加|添加|执行|运行|配置|开启|关闭|升级|重启|拆)/;
const INLINE_NUMBER = /(?<![\d.])\d{1,2}[.、)）](?=\s|[^\d])/g;
const substantive = (text: string): boolean => SUBSTANCE.test(text.replace(LIST_ITEM, '').replace(INLINE_NUMBER, ''));
// 同一句里冒号后写了这么长，就不是几个字的原因猜测，而是实质内容。
const CAUSE_MAX = 30;
const CAUSE_MAX_EN = 90;

// 「我做了这些检索：」后面的检索词列表只是过程；「建议按以下方式缩小范围：给我……链接」是请对方补信息；「有没有文档链接？」同理。
// 「顺带一句：……」是附带的闲聊，不是答案（#1304）。
const SEARCH_LEAD = /^\s*我?(?:做了|查了|搜了|试了|用了)(?:这些|以下|下面)(?:检索|搜索|查询)[：:]\s*$/;
const ASK_NARROW = /^\s*(?:如果你?想继续[，,]\s*)?建议(?:你)?按以下方式缩小范围[：:]\s*(?:给我|提供|告诉我|补充|贴)/;
const ASK_HAVE = /^\s*你?有没有[^。！？\n，,]{0,16}(?:链接|地址|网址|来源|出处|仓库|文档)[^。！？\n，,]{0,8}[？?]?\s*$/;
const ASIDE = /^\s*(?:另外)?顺带(?:一句|一提|说一句|提一句)[，,：:]/;
// 顺带句逐句判断：冒号后有数字/命令等实质内容，或以动词开头（先建表、把 timeout 调成……）就不是闲聊。
const isAside = (sentence: string): boolean => {
  const m = ASIDE.exec(sentence);
  if (!m) return false;
  const rest = sentence.slice(m[0].length);
  return !substantive(sentence) && !ACTION.test(rest);
};

// 顺带句后面紧跟的「……是很好的回答思路」是对闲聊的点评，没有数字、命令，不算内容。
const ASIDE_REMARK = /是(?:一个|个|很|挺|非常)?好的?(?:回答)?(?:思路|办法|习惯|做法|方式)/;

type Tail = 'cause' | 'ask' | 'askList' | 'irrelevant' | 'searchList';
// 原因列表里的例子（括号、引号里的东西）不算做法。
const withoutExamples = (text: string): string => text.replace(/[（(][^）)]*[）)]|[“"「][^”"」]*[”"」]/g, '');

function tailKind(sentence: string): Tail | undefined {
  if (SEARCH_LEAD.test(sentence)) return 'searchList';
  if (ASK_NARROW.test(sentence)) return substantive(sentence) ? undefined : 'ask';
  if (ASK_HAVE.test(sentence)) return substantive(sentence) ? undefined : 'irrelevant';
  if (ASIDE.test(sentence)) return isAside(sentence) ? 'irrelevant' : undefined;
  const cause = CAUSE_LEAD.exec(sentence);
  if (cause) {
    const rest = sentence.slice(cause[0].length);
    const limit = /[\u4e00-\u9fff]/.test(rest) ? CAUSE_MAX : CAUSE_MAX_EN;
    return substantive(rest) || bare(rest).length > limit ? undefined : 'cause';
  }
  if (ASK_LEAD.test(sentence)) {
    if (substantive(sentence)) return undefined;
    if (ASK_PROMISE.test(sentence)) return 'ask';
    return ASK_COLON.test(sentence) ? 'askList' : undefined;
  }
  if (sourceGuess(sentence)) return 'irrelevant';
  if (IRRELEVANT.test(sentence) && !substantive(sentence) && (RESULT_LEAD.test(sentence) || bare(sentence).length <= 20)) return 'irrelevant';
  return undefined;
}
const SENTENCE_END = /(?<=[。！？!?；;…\n])|(?<=\.)(?=\s|$)/;
// 去掉标点后少于这些字的碎片不算内容。
const CONTENT_MIN = 4;
// 没有圆点序号、一行一项的列表：每项都很短。
const LIST_ITEM_MAX = 40;

type Kind = 'miss' | 'preamble' | 'closing' | 'filler' | 'content';

const bare = (text: string): string => text.replace(/[\s\p{P}]/gu, '');

const closingRead = (sentence: string): boolean =>
  READ_RESOURCE.test(sentence) && READ_PROMISE.test(sentence) && !/[\d`=：:]|做法|步骤|先.*再/.test(sentence) && !CONTRAST.test(sentence) && bare(sentence).length <= CLOSING_MAX;

// 同段里除「不会猜」这一片以外，已经有明确没答上的片段（无法回答、没找到、暂时没有资料……）。
const paragraphMissed = (sentence: string, paragraph: string): boolean => {
  const rest = paragraph.replace(sentence, '');
  return rest !== paragraph && !CONTRAST.test(rest) && MISS.some((re) => re.test(rest));
};

function classify(sentence: string, paragraph: string): Kind {
  const short = bare(sentence).length <= (/[\u4e00-\u9fff]/.test(sentence) ? CLOSING_MAX : CLOSING_MAX_EN);
  if (GUESS.test(sentence) && !CONTRAST.test(sentence) && short && (GUESS_SELF.test(bare(sentence)) || paragraphMissed(sentence, paragraph))) return 'miss';
  if (((CLOSING.test(sentence) && short) || closingRead(sentence)) && !CONTRAST.test(sentence)) return 'closing';
  if (sourceGuess(sentence)) return 'closing';
  if (CONDITIONAL.test(sentence) || CONTRAST.test(sentence)) return 'content';
  if (MISS.some((re) => re.test(sentence))) return 'miss';
  if (PREAMBLE.test(bare(sentence))) return 'preamble';
  if (FILLER.test(sentence) || bare(sentence).length < CONTENT_MIN) return 'filler';
  return 'content';
}

export interface NoAnswerInput {
  status: string;
  answer: string | undefined;
}

export function isNoAnswer(input: NoAnswerInput): boolean {
  if (input.status !== 'ok' || typeof input.answer !== 'string') return false;
  // 弯引号归一成直引号，否则 couldn’t 这类写法匹配不上。
  const text = input.answer.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();
  if (!text) return false;
  // 不只看关键词：逐句看。出现"没找到/不知道"的句子，而且其余句子里没有实际内容（转折后的做法、条件句里的建议、
  // 别的事实），才算没答上。
  const paragraphs = text.split(/\n+/);
  const first = paragraphs[0]!.split(SENTENCE_END).find((sentence) => bare(sentence)) ?? '';
  const lead = LEAD_MISS.exec(first);
  const leadMiss = lead !== null && !CONTRAST.test(first.slice(lead[0].length));
  const kinds: Kind[] = [];
  // 开头已经说没答上之后，「可能的原因：」「如果你能提供……」后面的列表（带不带圆点序号都一样）是原因猜测或要对方补的东西，不算内容。
  // 列的是做法（把 ttl 调成 60 秒）且后面没有追问，才算内容。
  let mode: 'cause' | 'ask' | 'askList' | 'searchList' | undefined;
  let carry = false;
  let actions = 0;
  for (const paragraph of paragraphs) {
    if (!bare(paragraph)) continue;
    const marked = LIST_ITEM.test(paragraph);
    const short = bare(paragraph).length <= LIST_ITEM_MAX;
    const sentences = paragraph.split(SENTENCE_END).filter((sentence) => bare(sentence));
    let afterAside = false;
    for (const [i, sentence] of sentences.entries()) {
      if (leadMiss && afterAside && ASIDE_REMARK.test(sentence) && !substantive(sentence)) {
        kinds.push('filler');
        continue;
      }
      afterAside = leadMiss && isAside(sentence);
      const end = /[：:；;]\s*$/.test(sentence.trim());
      const tail = leadMiss ? tailKind(sentence) : undefined;
      if (leadMiss && mode && tail !== 'ask' && tail !== 'askList' && tail !== 'cause' && (marked || carry || (i === 0 && short))) {
        const item = sentence.replace(LIST_ITEM, '');
        if (mode === 'searchList') kinds.push('filler');
        else if (mode === 'cause' && (substantive(withoutExamples(item)) || ACTION.test(item))) actions++;
        else if (mode === 'askList' && substantive(item)) kinds.push('content');
        else kinds.push('filler');
        carry = end;
        continue;
      }
      mode = undefined;
      carry = false;
      if (leadMiss && sentence === first) {
        kinds.push('miss');
        // 开头之后的部分照常逐片判断：「没找到「Foo」，你可能想问的是 Bar：……」后半句是内容。
        // 逗号前的第一段还是「没找到」那句话的宾语，不单独判。
        for (const part of first.slice(lead![0].length).split(/[，,]/).slice(1)) if (bare(part)) kinds.push(tailKind(part) ? 'filler' : classify(part, paragraph));
        continue;
      }
      if (leadMiss && TAIL_REFUSE.test(sentence) && !CONTRAST.test(sentence) && !substantive(sentence)) {
        kinds.push('miss');
        continue;
      }
      if (tail) {
        kinds.push('filler');
        if (tail === 'ask' || tail === 'askList') actions = 0;
        if (tail !== 'irrelevant' && end) {
          mode = tail;
          carry = true;
        }
        continue;
      }
      if (closingRead(sentence)) {
        kinds.push('closing');
        continue;
      }
      const parts = CONTRAST.test(sentence) || CONDITIONAL.test(sentence) ? [sentence] : sentence.split(/[，,]/);
      for (const part of parts) if (bare(part)) kinds.push(classify(part, paragraph));
    }
  }
  if (actions) kinds.push('content');
  if (FICTIONAL.test(text) && ASK_PASTE.test(text) && !kinds.includes('content')) return true;
  if (kinds.includes('content')) return false;
  // 铺垫句（我查了一下）单独不算：要同时有没找到的表述或收尾话术，或整段只有铺垫句（「我翻遍了站内」）。
  return kinds.includes('miss') || (kinds.includes('preamble') && (kinds.includes('closing') || kinds.every((k) => k === 'preamble')));
}
