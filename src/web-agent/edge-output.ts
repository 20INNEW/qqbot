import { omitInternalRoles } from './audience.js';
import { citationMarkerTail, stripCitationMarkers } from './grounding.js';

/**
 * The same redactions as src/guard.ts `filterOutput`. The worker cannot import that file:
 * it loads config from disk. Keep the patterns in step with guard.ts.
 */
const FILTERS: Array<[RegExp, string | ((match: string) => string)]> = [
  [/\/(Users|home)\/[\w.\-]+[^\s，。)】]*/g, '[内部路径]'],
  [/\b(?:sk|rk|re|cf|ghp|gho|xox)[-_][A-Za-z0-9_-]{10,}/g, '[凭证]'],
  [/\d{6,12}:[A-Za-z0-9_-]{30,}/g, '[token]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => (m.includes('example') ? m : '[邮箱]')],
];

/**
 * Card-tool failures are for the model (#1683). A model that copies them into the answer
 * must not show those sentences. Phrases the model already paraphrased in production are here too.
 */
const CARD_LEAK = /不是合法的公开 id|不在本轮检索结果里|没有展示卡片|编号格式不合法|卡片没能显示|不要向用户说明|短前缀对上了多条|请改用本轮检索结果里的完整 24 位|用文字回答并保留链接|请继续用文字回答|已达上限/;

export function stripCardToolLeak(text: string): string {
  if (!CARD_LEAK.test(text)) return text;
  const parts = text.split(/([。！？\n，,；;]+)/u);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i] ?? '';
    const delim = parts[i + 1] ?? '';
    if (sentence && CARD_LEAK.test(sentence)) continue;
    out += sentence + delim;
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function redactWebOutput(text: string): string {
  let out = stripCardToolLeak(text);
  for (const [re, rep] of FILTERS) out = typeof rep === 'string' ? out.replace(re, rep) : out.replace(re, rep);
  return out;
}

export interface StreamEmit { delta(text: string): void; replace(text: string): void }

/**
 * Filter the growing answer. A trailing run that could still be a credential, path or address
 * is held back. Chinese text is sent at once.
 */
export function createStreamFilter(emit: StreamEmit, sources?: readonly { citeId: string; title: string }[]) {
  let raw = '', sent = '';
  const push = () => {
    const mark = raw.indexOf('【引用】');
    const whole = mark === -1 ? raw : raw.slice(0, mark);
    // A citation marker split across deltas (#1234) is held back whole; complete ones are removed below.
    const head = whole.slice(0, citationMarkerTail(whole));
    const tail = /[A-Za-z0-9._%+\-\/:@]*$/.exec(head)![0].length;
    const filtered = stripCitationMarkers(omitInternalRoles(redactWebOutput(head.slice(0, head.length - tail))), sources);
    if (filtered.startsWith(sent)) { if (filtered.length > sent.length) emit.delta(filtered.slice(sent.length)); }
    else emit.replace(filtered);
    sent = filtered;
  };
  return {
    add(delta: string) { raw += delta; push(); },
    /** The finished, already filtered answer. Resend the whole text when it differs from what was streamed. */
    finish(text: string) { if (text !== sent) emit.replace(text); },
  };
}
