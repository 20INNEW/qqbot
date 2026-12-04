/**
 * One classification of OneBot/NapCat message segments for every reader: reference expansion,
 * the direct-message material check and therefore the backup-model gate. The primary and backup
 * paths see the same rendered view; they differ only in the existing policy that the backup never
 * answers from material that was not fully read.
 *
 *  text           readable text (text, markdown content)
 *  representable  non-text segments whose meaning is fully carried by a marker (@ mentions,
 *                 standard QQ faces, dice/rps results, pokes)
 *  attachment     media handled by its own pipeline (image, file, voice, video)
 *  container      references and forwards expanded by references.ts
 *  unread         content neither model received: stickers/mface (may carry visual meaning),
 *                 unknown types, cards that are not merged forwards. Always an honest gap.
 */
export type SegmentClass = 'text' | 'representable' | 'attachment' | 'container' | 'unread';
export interface ClassifiedSegment { cls: SegmentClass; text?: string }

const clip = (value: unknown, max = 40) => String(value ?? '').replace(/[\r\n[\]]/g, ' ').trim().slice(0, max);
const ATTACHMENTS = new Set(['image', 'file', 'onlinefile', 'flashtransfer', 'record', 'video']);
const CONTAINERS = new Set(['reply', 'forward', 'node']);

export function classifySegment(segment: any): ClassifiedSegment {
  const type = String(segment?.type ?? '');
  const d = segment?.data ?? {};
  if (type === 'text') return { cls: 'text', text: String(d.text ?? '') };
  if (type === 'markdown' && typeof d.content === 'string') return { cls: 'text', text: d.content };
  if (type === 'at') {
    const qq = clip(d.qq, 20);
    if (!qq) return { cls: 'unread', text: '[@对象未知：未读取]' };
    return { cls: 'representable', text: qq === 'all' ? '@全体成员' : `@${clip(d.name) || qq}` };
  }
  if (type === 'face') {
    const name = clip(d.raw?.faceText ?? d.faceText).replace(/^\//, '');
    const id = clip(d.id, 12);
    if (!name && !id) return { cls: 'unread', text: '[QQ表情：未读取]' };
    const result = d.resultId ?? d.result;
    return { cls: 'representable', text: `[QQ表情:${name || id}${result !== undefined && result !== '' ? ` 结果${clip(result, 8)}` : ''}]` };
  }
  if (type === 'dice' || type === 'rps') {
    if (d.result === undefined || d.result === '') return { cls: 'unread', text: `[${type === 'dice' ? '骰子' : '猜拳'}：结果未读取]` };
    return { cls: 'representable', text: `[${type === 'dice' ? '骰子' : '猜拳'}:${clip(d.result, 8)}]` };
  }
  if (type === 'poke') return { cls: 'representable', text: '[戳一戳]' };
  if (type === 'mface') {
    const summary = clip(d.summary);
    return { cls: 'unread', text: `[超级表情${summary ? `「${summary}」` : ''}：图像未读取]` };
  }
  if (ATTACHMENTS.has(type)) return { cls: 'attachment' };
  if (CONTAINERS.has(type)) return { cls: 'container' };
  if (type === 'json') return { cls: 'container' };
  return { cls: 'unread', text: `[${clip(type, 20) || '未知'} 类型消息段：未读取]` };
}

/** Direct (sender's own) message: segments the handler cannot hand to either model. */
const ATTACHMENT_LABEL: Record<string, string> = { file: '文件', onlinefile: '在线文件', flashtransfer: '闪传文件', record: '语音', video: '视频' };
export function directUnread(segments: any[]): ClassifiedSegment[] {
  const list = Array.isArray(segments) ? segments : [];
  return list.flatMap((segment): ClassifiedSegment[] => {
    const type = String(segment?.type ?? '');
    const c = classifySegment(segment);
    // Only plain text becomes the question; markdown and other text-like segments do not.
    if (c.cls === 'text') return type === 'text' ? [] : [{ cls: 'unread', text: `[${clip(type, 20)} 类型消息段：未读取]` }];
    if (c.cls === 'attachment') return type === 'image' ? [] : [{ cls: 'unread', text: `[${ATTACHMENT_LABEL[type] ?? type}：未读取]` }];
    if (c.cls === 'container' || c.cls === 'representable') return [];
    return [c];
  });
}
