// 实现在 gateway/lib/qa-permalink.js：Worker 不能加载 TypeScript。
import { qaCanonicalPath } from '../../gateway/lib/qa-permalink.js';
import { presentPublicText, type NicknameMaps } from './nicknames.js';

export {
  QA_ID,
  QA_CODE,
  QA_CANONICAL_PATH,
  qaSlug,
  qaCanonicalPath,
  parseQaPermalink,
  legacyQaPathId,
  legacyQaId,
  isCanonicalQaPath,
  qaRedirectTarget,
} from '../../gateway/lib/qa-permalink.js';

/**
 * 短名的输入：访客在问答页上看到的提问（昵称换成化名，去掉账号形状的数字），不是库里的原文（#1574）。
 * 用基础昵称表、不看访客身份和署名设置，所以同一条问答在源站和 Worker、对谁都是同一个地址。
 */
export function qaSlugSource(question: string, maps: NicknameMaps): string {
  return presentPublicText(question, maps, false);
}

/** 公开问答的规范路径。所有对外给出 `/qa/<短编号>-<短名>` 的地方都用它，不要直接拿原文调 qaCanonicalPath。 */
export function qaPublicPath(code: string, question: string, maps: NicknameMaps): string {
  return qaCanonicalPath(code, qaSlugSource(question, maps));
}

