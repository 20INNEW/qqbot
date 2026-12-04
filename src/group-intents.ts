/**
 * Text predicates that decide how a group message is logged (src/handler.ts). The group Worker (#334) logs
 * cloud groups with the same copy. The original modules re-export these.
 */
/** Explicit interview submissions and queries: never archived as chat. Also the routing object's entry (#923). */
export { interviewIntent } from './interview-intent.js';

/** Applied only to event text segments, never extracted reference/image/web text. */
export function directLearningIntent(text: string): boolean {
  return /^(?:请\s*)?(?:帮我\s*)?(?:收录|记到知识库|加进语料|存下来|学习[：:])/u.test(text.trim());
}

/** SOA messages used to carry a member's own repository (the registration tool, retired in #1178); they stay private. */
export const soaSensitiveText = (text: string) => /soa|summer\s+of\s+agents/i.test(text);

/** Deliberately small command grammar, evaluated only against trusted ingress text. The cloud group Worker uses it too (#876). */
export function entertainmentIntent(text: string): { enabled: boolean; groupId?: number } | undefined {
  const match = /^(?:请|麻烦)?(?:(?:把|将)?群\s*(\d+)\s*(?:的)?)?(?:本群|当前群|群)?\s*(开启(?:本群|当前群)?(?:的)?娱乐(?:模式|话题)?|打开(?:本群|当前群)?(?:的)?娱乐(?:模式)?|允许(?:本群|当前群)?(?:的)?娱乐(?:话题)?|解除(?:本群|当前群)?(?:的)?娱乐限制|关闭(?:本群|当前群)?(?:的)?娱乐(?:模式|话题)?|禁止(?:本群|当前群)?(?:的)?娱乐(?:话题)?|恢复(?:本群|当前群)?(?:的)?娱乐限制)[。！!\s]*$/.exec(text.trim());
  if (!match) return;
  return { enabled: /^(开启|打开|允许|解除)/.test(match[2]), ...(match[1] ? { groupId: Number(match[1]) } : {}) };
}
