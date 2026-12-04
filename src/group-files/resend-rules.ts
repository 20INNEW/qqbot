/**
 * Re-send rules shared by the bot (src/group-files/resend.ts) and the group Worker (#882): which rows may be sent,
 * the fixed sentences, and the rate limit. No Node imports: the Worker bundles this file.
 */
import { Type } from 'typebox';
import type { GroupFileRow } from './rows.js';

export const OPAQUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Per user and per group. A refusal before upload does not count. A started upload does. */
export const GROUP_FILE_SEND_LIMIT = { perUser: 3, perGroup: 10, windowMs: 10 * 60_000 };

export const RESEND_TEXT = {
  badId: '只能使用本群存档的文件编号。',
  missing: '本群存档里没有这个文件。',
  recalled: '这个文件已经撤回，发不了。',
  deleted: '这个文件已经删除，发不了。',
  unavailable: '这个文件没有存档，发不了。',
  unreadable: '这个文件的存档读不出来，发不了。',
  rateUser: '你发送得太频繁了，请稍后再让我发文件。',
  rateGroup: '这个群发送文件太频繁了，请稍后再试。',
  sent: '已经发到本群。',
  failed: '发送没有完成，我不会再自动发一次。',
  notGroup: '只能在群里发送本群存档的文件。',
  disabled: '这个群没有打开群文件，发不了。',
  archiveDown: '群文件存档现在不可用。',
  cancelled: '操作已取消。',
} as const;

export function oversizeText(maxBytes: number): string {
  const limit = maxBytes === 50_000_000 ? '50MB' : maxBytes % 1_000_000 === 0 ? `${maxBytes / 1_000_000}MB` : `${maxBytes} 字节`;
  return `这个文件超过 ${limit}，当时没有存档，发不了。`;
}

export const SEND_GROUP_FILE_DESCRIPTION = '把本群存档里的一个文件重新发到当前群。参数只有文件编号。不能填写路径、链接或其他群的编号。已经撤回、已经删除，或超过大小上限没有存档的文件发不了。';
export const SEND_GROUP_FILE_PARAMETERS = Type.Object({
  id: Type.String({ description: '本群存档文件的编号' }),
}, { additionalProperties: false });

/** The sentence for a row that cannot be sent, or undefined when it can. Another group's row is the same as none. */
export function resendRowRefusal(id: unknown, row: GroupFileRow | undefined, groupId: number, maxBytes: number): string | undefined {
  if (typeof id !== 'string' || !OPAQUE_ID.test(id)) return RESEND_TEXT.badId;
  if (!row || row.groupId !== groupId) return RESEND_TEXT.missing;
  if (row.status === 'recalled') return RESEND_TEXT.recalled;
  if (row.status === 'deleted') return RESEND_TEXT.deleted;
  if (row.status === 'oversize') return oversizeText(maxBytes);
  if (row.status !== 'stored') return RESEND_TEXT.unavailable;
  return undefined;
}

export class GroupFileSendLimit {
  private userHits = new Map<string, number[]>();
  private groupHits = new Map<string, number[]>();
  private lastSweep = 0;
  constructor(private limits = GROUP_FILE_SEND_LIMIT, private now = () => Date.now()) {}

  /** `user` or `group` when refused. A refusal writes nothing. */
  take(groupId: number, userId: number): 'user' | 'group' | undefined {
    const now = this.now();
    this.sweep(now);
    const userKey = `${groupId}:${userId}`;
    const users = (this.userHits.get(userKey) ?? []).filter(t => now - t < this.limits.windowMs);
    const groups = (this.groupHits.get(String(groupId)) ?? []).filter(t => now - t < this.limits.windowMs);
    if (users.length >= this.limits.perUser) { this.userHits.set(userKey, users); return 'user'; }
    if (groups.length >= this.limits.perGroup) { this.groupHits.set(String(groupId), groups); return 'group'; }
    users.push(now);
    groups.push(now);
    this.userHits.set(userKey, users);
    this.groupHits.set(String(groupId), groups);
  }

  private sweep(now: number) {
    if (now - this.lastSweep < this.limits.windowMs) return;
    this.lastSweep = now;
    for (const [key, hits] of this.userHits) if (!(now - hits.at(-1)! < this.limits.windowMs)) this.userHits.delete(key);
    for (const [key, hits] of this.groupHits) if (!(now - hits.at(-1)! < this.limits.windowMs)) this.groupHits.delete(key);
  }
}

