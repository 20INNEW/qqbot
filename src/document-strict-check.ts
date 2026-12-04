/**
 * The native strict reader's answers, checked the same way by the bot (src/document-strict.ts) and by the
 * group Worker's archive (#882). Each check throws the short code the caller stores or logs. No Node imports:
 * the Worker bundles this file. Do not loosen a check on one side only.
 */
import { mediaKeyMatches } from '../connector/lib/media-keys.js';

export const STRICT_VERSION = 'qqbot-strict-document-v2';
export type AttachmentBinding = { chat_type: 'group' | 'private'; chat_id: string; uploader: string; message_id: string; file_id: string; name: string; size: number };
export type NoticeInput = { chat_id: string; uploader: string; notice_id: string; name: string; size: number; busid: number };

const READ_ERRORS = ['missing_mapping', 'scope_mismatch', 'metadata_mismatch', 'mapping_changed', 'metadata_changed', 'missing_content_digest', 'destination_unconfigured', 'unsafe_destination', 'destination_not_honored', 'unsafe_download_file', 'invalid_request', 'busy', 'download_error'];
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Before a read: the plugin must be this version, never search globally, and have a destination. */
export function checkReadCapability(capability: any, binding: AttachmentBinding): void {
  if (capability?.data?.version !== STRICT_VERSION || capability.data.no_global_search !== true) throw new Error('unsupported_strict_capability');
  if (capability.data.configured !== true) throw new Error('destination_unconfigured');
  if (binding.name.length > 180 && capability.data.max_name_chars !== 1024) throw new Error('native_name_limit');
}

/** Before resolving a group_upload notice: the plugin must bind notices itself. */
export function checkNoticeCapability(capability: any): void {
  if (capability?.data?.version !== STRICT_VERSION || capability.data.no_global_search !== true || capability.data.notice_binding !== true) throw new Error('unsupported_strict_capability');
}

/**
 * Where the bytes of a read are: inline base64, or an R2 key in this chat's file scope that names the hash.
 * The caller still checks the decoded or fetched bytes against `size` and `sha256`.
 */
export function strictReadData(binding: AttachmentBinding, response: any): { base64: string; sha256: unknown } | { r2Key: string; sha256: string } {
  const d = response?.data;
  if (d?.version === STRICT_VERSION && READ_ERRORS.includes(d.error)) throw new Error(d.error);
  if (d?.version !== STRICT_VERSION || !d.identity || Object.keys(binding).some(k => d.identity[k] !== binding[k as keyof AttachmentBinding]) || d.size !== binding.size) throw new Error('strict_response_mismatch');
  if (typeof d.base64 === 'string') {
    if (d.base64.length > Math.ceil(binding.size / 3) * 4 || !BASE64.test(d.base64)) throw new Error('strict_response_mismatch');
    return { base64: d.base64, sha256: d.sha256 };
  }
  if (typeof d.r2Key === 'string') {
    const scope = { kind: binding.chat_type === 'private' ? 'private' as const : 'group' as const, id: binding.chat_id };
    if (!mediaKeyMatches(d.r2Key, scope, 'file') || d.sha256 !== d.r2Key.slice(d.r2Key.lastIndexOf('/') + 1)) throw new Error('strict_response_mismatch');
    return { r2Key: d.r2Key, sha256: d.sha256 };
  }
  throw new Error('strict_response_mismatch');
}

/** The message a group_upload notice belongs to. Only the plugin's exact binding for this notice is accepted. */
export function noticeBinding(input: NoticeInput, response: any): AttachmentBinding {
  const b = response?.data?.binding;
  if (response?.data?.version !== STRICT_VERSION || !b || Object.keys(b).sort().join(',') !== 'chat_id,chat_type,file_id,message_id,name,size,uploader' || b.chat_type !== 'group' || b.chat_id !== input.chat_id || b.uploader !== input.uploader || b.name !== input.name || b.size !== input.size || typeof b.message_id !== 'string' || !/^\-?\d{1,24}$/.test(b.message_id) || typeof b.file_id !== 'string' || !/^[^\x00-\x20\x7f]{1,512}$/.test(b.file_id) || /^(?:file|https?|data):/i.test(b.file_id)) throw Error('notice_binding_unavailable');
  return Object.freeze({ ...b });
}
