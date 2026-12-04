import type { ShadowSource } from './shadow-context.js';

export type OutcomeKind = 'answer' | 'notice' | 'refusal' | 'private_document';

export interface SessionEntry {
  /** ISO 时间戳 */
  t: string;
  kind: 'group' | 'private';
  /** user = 收到的消息；bot = bot 自己的回复 */
  role: 'user' | 'bot';
  groupId?: number;
  userId: number;
  nick?: string;
  text: string;
  /** Internal correlation of one incoming event and its reply; never returned by public APIs. */
  turnId?: string;
  contextEpoch?: number;
  privateKnowledge?: boolean;
  /** Source facts only; no shadow result is copied into public content. */
  shadowSource?: ShadowSource;
  shadowQuestionSource?: ShadowSource;
  experiment?: 'jev-v1';
  /** Private rows from the web agent (#215); private rows never reach the dashboard. */
  channel?: 'web';
  /**
   * Web rows of an asker without a QQ id (#270): userId is 0, which no conversation scope accepts,
   * so these rows never reach QQ memory. webAccount is the account id, webGuest a visitor's keyed IP hash.
   */
  webAccount?: string;
  webGuest?: string;
  /** #296: the account's web thread the row belongs to (rows of the QQ private thread carry the QQ id instead). */
  webThread?: string;
  /** Bot rows: what the turn produced. Absent on legacy rows. */
  outcome?: OutcomeKind;
  /** Bot rows: present only when the answer may have reached QQ without a complete ACK. */
  delivery?: 'uncertain';
  /** Bot rows: the answer text was not allowed to persist (ephemeral turn); `text` is a placeholder. */
  body?: 'withheld';
  /**
   * Bot rows that are uncertain or withheld carry their turn here instead of in turnId, so code that
   * pairs rows by turnId never imports them as ordinary answers. New code reads turnId ?? commitTurn.
   */
  commitTurn?: string;
}
