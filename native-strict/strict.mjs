import {mkdtemp, lstat, realpath, open} from 'node:fs/promises';
import {openSync,readFileSync,fstatSync,closeSync,constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
const exec = promisify(execFile);
export const VERSION = 'qqbot-strict-document-v2';
const fail = code => {throw new Error(code);};
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const MAX = 25_000_000;
// QQNT populates different whole-file digests per transfer type: group files carry
// fileMd5/fileSha/fileSha3 while quick private transfers carry file10MMd5. Any single
// matching digest still proves the downloaded bytes belong to this exact element.
const DIGEST_FIELDS = Object.freeze([
  ['file10MMd5','md5'],['fileMd5','md5'],['fileFullMd5','md5'],['fileSha','sha1'],['fileSha3','sha3']
]);
const HEX = Object.freeze({md5:32,sha1:40,sha3:128});
function runtimeConfig() {
  let fd;
  try {
    fd=openSync(fileURLToPath(new URL('./runtime.json',import.meta.url)),constants.O_RDONLY|constants.O_NOFOLLOW);
    const st=fstatSync(fd);if(!st.isFile()||(st.mode&0o777)!==0o600||st.uid!==process.getuid())return {};
    const c=JSON.parse(readFileSync(fd,'utf8'));
    if(Object.keys(c).some(k=>!['root','python'].includes(k))||!path.isAbsolute(c.root)||!path.isAbsolute(c.python))return {};
    return c;
  } catch { return {}; } finally { if(fd!==undefined)closeSync(fd); }
}
const localConfig=runtimeConfig();
const PYTHON = process.env.QQBOT_STRICT_DOCUMENT_PYTHON || localConfig.python || '/usr/bin/python3';
export function descriptor(mapping, request, message) {
  if (!mapping?.msgId || !mapping.elementId || !mapping.peer) fail('missing_mapping');
  const m = mapping, r = request, msg = message;
  const el = msg?.elements?.find(e => String(e.elementId) === String(m.elementId));
  const f = el?.fileElement;
  if (!msg || String(msg.msgId)!==String(m.msgId) || Number(msg.chatType)!==Number(m.peer.chatType) || String(msg.peerUid)!==String(m.peer.peerUid) ||
      String(msg.senderUin)!==r.uploader || String(msg.peerUin)!==r.chat_id || Number(msg.chatType)!==(r.chat_type==='group'?2:1)) fail('scope_mismatch');
  if (!f || String(f.fileUuid)!==r.file_id || String(m.fileUUID)!==r.file_id || String(f.fileName)!==r.name || Number(f.fileSize)!==r.size) fail('metadata_mismatch');
  const digests=[];
  for(const [field,algorithm] of DIGEST_FIELDS){
    const value=String(f[field] ?? '').toLowerCase();
    if(!new RegExp(`^[a-f0-9]{${HEX[algorithm]}}$`).test(value))continue;
    if(!digests.some(d=>d.value===value))digests.push({field,algorithm,value});
  }
  // Which fields exist is metadata about QQ's message element, not user content.
  console.warn('[qqbot-strict] digest_fields '+JSON.stringify({present:DIGEST_FIELDS.filter(([field])=>f[field]!==undefined&&f[field]!==null&&String(f[field]).length>0).map(([field])=>field),usable:digests.map(d=>d.algorithm)}));
  if(!digests.length)fail('missing_content_digest');
  return Object.freeze({msgId:String(m.msgId),elementId:String(m.elementId),peerUid:String(m.peer.peerUid),chatType:Number(m.peer.chatType),uploader:r.uploader,chatId:r.chat_id,fileId:r.file_id,name:r.name,size:r.size,digests:Object.freeze(digests.map(d=>Object.freeze({field:d.field,algorithm:d.algorithm,value:d.value}))) });
}
function validate(r) {
  if (!r || Object.keys(r).sort().join(',')!=='chat_id,chat_type,file_id,message_id,name,size,uploader' || !['group','private'].includes(r.chat_type) ||
      !['chat_id','uploader','message_id'].every(k=>typeof r[k]==='string'&&/^-?\d{1,24}$/.test(r[k])) || typeof r.file_id!=='string' || (!/^[^\x00-\x20\x7f]{1,512}$/.test(r.file_id)||/^(?:file|https?|data):/i.test(r.file_id)) ||
      typeof r.name!=='string' || !/^[^\x00-\x1f\x7f/\\:]{1,1024}\.(md|markdown|pdf)$/i.test(r.name) || r.name.length>1024 || !Number.isSafeInteger(r.size) || r.size<0 || r.size>MAX) fail('invalid_request');
}
export async function secureRead(file,size,digests,root,rootIdentity,dirIdentity) {
  try {
    const anchor = root ? [root,String(rootIdentity.dev),String(rootIdentity.ino),String(dirIdentity.dev),String(dirIdentity.ino)] : [];
    const {stdout}=await exec(PYTHON,[fileURLToPath(new URL('./secure-read.py',import.meta.url)),file,String(size),JSON.stringify(digests),...anchor],{maxBuffer:MAX*3,timeout:120000});
    return Buffer.from(stdout.trim(),'base64');
  } catch (error) {
    const stderr=String(error.stderr??'');let detail={stage:'python_startup',errno:null};
    try { const line=stderr.split('\n').find(s=>s.startsWith('QQBOT_STRICT_DIAG '));if(line){const d=JSON.parse(line.slice(18));if(/^[a-z_]{1,40}$/.test(d.stage))detail={stage:d.stage,errno:Number.isInteger(d.errno)?d.errno:null};} } catch {}
    console.warn('[qqbot-strict] helper_failure '+JSON.stringify({...detail,launcherRejected:/xcrun|sandbox/i.test(stderr),exitCode:Number.isInteger(error.code)?error.code:null}));
    fail('unsafe_download_file');
  }
}
// #976/#977: image bytes for the cloud relay.
export const IMAGE_VERSION = 'qqbot-strict-image-v1';
export const IMAGE_MAX = 15*1024*1024;
const IMAGE_TIMEOUT = 60000;
function validateImage(r) {
  if (!r || Object.keys(r).sort().join(',')!=='file,group_id,message_id' || typeof r.group_id!=='string' || !/^\d{1,24}$/.test(r.group_id) ||
      typeof r.message_id!=='string' || !/^-?\d{1,24}$/.test(r.message_id) || typeof r.file!=='string' ||
      !/^[^\x00-\x20\x7f/\\]{1,512}$/.test(r.file) || /^(?:file|https?|data|base64):/i.test(r.file)) fail('invalid_request');
}
// Exactly one element of this group message carries `file`, and it is a picture. No search, no other message.
export function imageDescriptor(bound, r, message) {
  if (!message || String(message.msgId)!==bound.msgId || Number(message.chatType)!==2 || String(message.peerUid)!==r.group_id || String(message.peerUin)!==r.group_id) fail('scope_mismatch');
  const named=(message.elements??[]).filter(e=>e&&typeof e==='object'&&Object.values(e).some(v=>v&&typeof v==='object'&&(String(v.fileName)===r.file||String(v.fileUuid)===r.file)));
  if (!named.length) fail('image_not_found');
  if (named.length>1) fail('ambiguous_image');
  const el=named[0],pic=el.picElement;
  if (!pic || !(String(pic.fileName)===r.file||String(pic.fileUuid)===r.file)) fail('not_image');
  const size=Number(pic.fileSize);
  if (!Number.isSafeInteger(size) || size<=0) fail('metadata_mismatch');
  if (size>IMAGE_MAX) fail('too_large');
  const md5=String(pic.md5HexStr??'').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(md5)) fail('missing_content_digest');
  return Object.freeze({msgId:bound.msgId,chatType:2,peerUid:r.group_id,elementId:String(el.elementId),fileName:String(pic.fileName??''),fileUuid:String(pic.fileUuid??''),size,md5});
}
const isImage = b => [137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x) || (b[0]===255&&b[1]===216&&b[2]===255) ||
  /^GIF8[79]a$/.test(b.subarray(0,6).toString('latin1')) || (b.subarray(0,4).toString('latin1')==='RIFF'&&b.subarray(8,12).toString('latin1')==='WEBP') || b.subarray(0,2).toString('latin1')==='BM';
// QQ's own cache file, read in place and never removed: canonical path (no symlink anywhere), regular file owned by
// this user, exact size, unchanged while read, MD5 of the picture element.
export async function readImageFile(file, size, md5) {
  if (typeof file!=='string' || !path.isAbsolute(file) || file.includes('\0') || file.length>4096) fail('unsafe_download_file');
  let real;try{real=await realpath(file);}catch{fail('unsafe_download_file');}
  if (real!==file) fail('unsafe_download_file');
  let h;
  try { h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK); } catch { fail('unsafe_download_file'); }
  try {
    const before=await h.stat();
    if (!before.isFile() || before.uid!==process.getuid()) fail('unsafe_download_file');
    if (before.size!==size) fail('size_mismatch');
    const bytes=Buffer.alloc(size+1);let total=0;
    for(;;){const {bytesRead}=await h.read(bytes,total,size+1-total,null);if(!bytesRead)break;total+=bytesRead;if(total>size)fail('size_mismatch');}
    const after=await h.stat(),leaf=await lstat(file);
    const sig=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
    if (total!==size || sig(before)!==sig(after) || sig(leaf)!==sig(after) || await realpath(file)!==file) fail('unsafe_download_file');
    const data=bytes.subarray(0,size);
    if (createHash('md5').update(data).digest('hex')!==md5) fail('digest_mismatch');
    if (!isImage(data)) fail('not_image_bytes');
    return data;
  } finally { await h.close(); }
}
export function createStrict(deps, root = '') {
  root=root||localConfig.root||'';
  let busy=false, imageBusy=false;
  const capability=()=>({version:VERSION,configured:!!root,no_global_search:true,max_bytes:MAX,root_policy:'private_destination_required',max_name_chars:1024,notice_binding:true});
  // group_upload IDs are exact cache aliases (often digest strings), not file UUIDs.
  // Resolve only this observed alias, then cross-check the native message and short ID.
  async function resolveNotice(input) {
    if(!input || Object.keys(input).sort().join(',')!=='busid,chat_id,name,notice_id,size,uploader' || !Number.isSafeInteger(input.busid)||input.busid<0 ||
      !['chat_id','uploader'].every(k=>typeof input[k]==='string'&&/^\d{1,24}$/.test(input[k])) ||
      typeof input.notice_id!=='string'||!/^[^\x00-\x20\x7f]{1,512}$/.test(input.notice_id)||/^(?:file|https?|data):/i.test(input.notice_id))fail('invalid_request');
    const r=Object.freeze({...input}),map=deps.mapping(r.notice_id);
    if(!map?.msgId||!map.elementId||!map.fileUUID||!map.peer)fail('missing_mapping');
    const m={msgId:String(map.msgId),elementId:String(map.elementId),fileUUID:String(map.fileUUID),peer:{chatType:Number(map.peer.chatType),peerUid:String(map.peer.peerUid),guildId:''}};
    const short=deps.shortMessageId?.(m.msgId);
    if(short===undefined||short===null)fail('missing_mapping');
    const binding={chat_type:'group',chat_id:r.chat_id,uploader:r.uploader,message_id:String(short),file_id:m.fileUUID,name:r.name,size:r.size};
    validate(binding);
    const messageBound=()=>{const b=deps.messageMapping(binding.message_id);return b&&String(b.MsgId)===m.msgId&&Number(b.Peer?.chatType)===m.peer.chatType&&String(b.Peer?.peerUid)===m.peer.peerUid;};
    if(!messageBound())fail('scope_mismatch');
    let timer;
    try {
      const response=await Promise.race([deps.messages(m.peer,[m.msgId]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('download_error')),5000);})]);
      const message=response?.msgList?.find(v=>String(v.msgId)===m.msgId);
      descriptor(m,binding,message);
      const file=message.elements.find(e=>String(e.elementId)===m.elementId)?.fileElement;
      if(Number(file?.fileBizId??0)!==r.busid)fail('metadata_mismatch');
      const current=deps.mapping(r.notice_id);
      if(current!==map||String(current.msgId)!==m.msgId||String(current.elementId)!==m.elementId||String(current.fileUUID)!==m.fileUUID||Number(current.peer?.chatType)!==m.peer.chatType||String(current.peer?.peerUid)!==m.peer.peerUid||!messageBound())fail('mapping_changed');
      // The UUID mapping used by read() must identify the very same native element.
      const uuid=deps.mapping(binding.file_id);
      if(!uuid||String(uuid.msgId)!==m.msgId||String(uuid.elementId)!==m.elementId||String(uuid.fileUUID)!==m.fileUUID||Number(uuid.peer?.chatType)!==m.peer.chatType||String(uuid.peer?.peerUid)!==m.peer.peerUid)fail('missing_mapping');
      return {version:VERSION,binding};
    } finally {clearTimeout(timer);}
  }
  async function read(input) {
    validate(input); const r=Object.freeze({...input});
    if(!root)fail('destination_unconfigured');
    if(busy)fail('busy');busy=true;
    let dir, target, dirIdentity, rootIdentity;
    try {
      // No await before primitive snapshots: never retain the mutable map object.
      const map=deps.mapping(r.file_id); if(!map?.msgId||!map?.elementId||!map?.peer)fail('missing_mapping');
      const m=Object.freeze({msgId:String(map.msgId??''),elementId:String(map.elementId??''),fileUUID:String(map.fileUUID??''),peer:Object.freeze({chatType:Number(map.peer?.chatType),peerUid:String(map.peer?.peerUid??''),guildId:''})});
      const resolve=()=>{const v=deps.messageMapping(r.message_id);return v?{msgId:String(v.MsgId),peerUid:String(v.Peer?.peerUid),chatType:Number(v.Peer?.chatType)}:null;};
      const bound=resolve();if(!bound)fail('missing_mapping');
      if(bound.msgId!==m.msgId||bound.peerUid!==m.peer.peerUid||bound.chatType!==m.peer.chatType)fail('scope_mismatch');
      const fetch=async()=>{let timer;try{const v=await Promise.race([deps.messages(m.peer,[m.msgId]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('download_error')),5000);})]);return v?.msgList?.find(x=>String(x.msgId)===m.msgId);}finally{clearTimeout(timer);}};
      const d=descriptor(m,r,await fetch());
      const current=()=>{const x=deps.mapping(r.file_id);return x===map&&String(x.msgId)===m.msgId&&String(x.elementId)===m.elementId&&String(x.fileUUID)===m.fileUUID&&Number(x.peer?.chatType)===m.peer.chatType&&String(x.peer?.peerUid)===m.peer.peerUid&&same(resolve(),bound);};
      if(!current())fail('mapping_changed');
      if(!path.isAbsolute(root)||await realpath(root)!==root)fail('unsafe_destination');
      const st=await lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077))fail('unsafe_destination');
      rootIdentity=st;
      dir=await mkdtemp(path.join(root,'strict-'));dirIdentity=await lstat(dir);target=path.join(dir,'document.bin');
      if(!current())fail('mapping_changed');
      let returned;try{returned=await deps.download(d.msgId,d.chatType,d.peerUid,d.elementId,target,'',60000);}catch{fail('download_error');}
      if(returned!==target)fail('destination_not_honored');
      if(!current())fail('mapping_changed');
      if(!same(d,descriptor(m,r,await fetch())))fail('metadata_changed');
      const bytes=await secureRead(target,d.size,d.digests,root,rootIdentity,dirIdentity);
      if(!current()||!same(d,descriptor(m,r,await fetch())))fail('metadata_changed');
      return {version:VERSION,identity:r,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    } finally {
      // A native timeout may leave an uncancelled download. Cleanup is best-effort
      // for this proven directory only; late writes or cleanup failure are NOT ruled out.
      // Do not recursively traverse a callback path or a potentially replaced directory.
      if(target&&dirIdentity&&rootIdentity)await exec(PYTHON,[fileURLToPath(new URL('./secure-read.py',import.meta.url)),'--cleanup',target,String(dirIdentity.dev),String(dirIdentity.ino),root,String(rootIdentity.dev),String(rootIdentity.ino)],{timeout:5000,maxBuffer:1024}).catch(()=>{});busy=false;
    }
  }
  // Default destination, the same QQ cache get_image uses (NapCat and QQ are one user): no private root needed.
  async function readImage(input) {
    validateImage(input); const r=Object.freeze({...input});
    if(imageBusy)fail('busy');imageBusy=true;
    try {
      const resolve=()=>{const v=deps.messageMapping(r.message_id);return v?{msgId:String(v.MsgId),peerUid:String(v.Peer?.peerUid),chatType:Number(v.Peer?.chatType)}:null;};
      const bound=resolve();if(!bound)fail('missing_mapping');
      if(bound.chatType!==2||bound.peerUid!==r.group_id)fail('scope_mismatch');
      const peer=Object.freeze({chatType:2,peerUid:r.group_id,guildId:''});
      const fetch=async()=>{let timer;try{const v=await Promise.race([deps.messages(peer,[bound.msgId]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('download_error')),5000);})]);return v?.msgList?.find(x=>String(x.msgId)===bound.msgId);}finally{clearTimeout(timer);}};
      const unchanged=async d=>{let now;try{now=imageDescriptor(bound,r,await fetch());}catch{return false;}return same(resolve(),bound)&&same(d,now);};
      const d=imageDescriptor(bound,r,await fetch());
      let returned;try{returned=await deps.download(d.msgId,d.chatType,d.peerUid,d.elementId,'','',IMAGE_TIMEOUT);}catch{fail('download_error');}
      if(!await unchanged(d))fail('metadata_changed');
      const bytes=await readImageFile(returned,d.size,d.md5);
      if(!await unchanged(d))fail('metadata_changed');
      return {version:IMAGE_VERSION,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    } finally { imageBusy=false; }
  }
  return {capability,read,resolveNotice,readImage};
}
