import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,symlink,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createStrict,secureRead} from './strict.mjs';
import {privateTmpStatus} from './private-tmp.mjs';
const privateTmp=privateTmpStatus();
if(privateTmp.action==='fail')throw new Error(privateTmp.reason);
const strictSkip=privateTmp.action==='skip'?privateTmp.reason:false;
const strictTest=(name,fn)=>test(name,{skip:strictSkip},fn);
const bytes=Buffer.from('# Strict canary\nNo private content.\n');
const md5=createHash('md5').update(bytes).digest('hex');
const sha1=createHash('sha1').update(bytes).digest('hex');
const digests=[{field:'file10MMd5',algorithm:'md5',value:md5}];
const r={chat_type:'group',chat_id:'10',uploader:'1',message_id:'99',file_id:'uuid-1',name:'canary.md',size:bytes.length};
async function harness(){
 const root=await mkdtemp('/private/tmp/qqbot-strict-');let searches=0,downloads=0;
 let map={msgId:'100',elementId:'200',fileUUID:r.file_id,peer:{chatType:2,peerUid:'10'}};
 let binding={MsgId:'100',Peer:{chatType:2,peerUid:'10'}};
 let msg={msgId:'100',chatType:2,peerUid:'10',peerUin:'10',senderUin:'1',elements:[{elementId:'200',fileElement:{fileUuid:r.file_id,fileName:r.name,fileSize:r.size,file10MMd5:md5}}]};
 let hook=()=>{}, fetchHook=()=>{};
 const deps={mapping:()=>map,messageMapping:()=>binding,messages:async()=>{fetchHook();return {msgList:[msg]};},searchForFile:()=>{searches++;throw Error('forbidden');},download:async(...args)=>{downloads++;assert.deepEqual(args.slice(0,4),['100',2,'10','200']);await writeFile(args[4],bytes,{mode:0o600});hook();return args[4];}};
 return {root,deps,service:createStrict(deps,root),map,msg,setMap:v=>map=v,setBinding:v=>binding=v,hook:f=>hook=f,fetchHook:f=>fetchHook=f,get searches(){return searches},get downloads(){return downloads},close:()=>rm(root,{recursive:true,force:true})};
}
strictTest('actual strict service UUID path returns identical bytes and never searches',async()=>{const h=await harness();try{const v=await h.service.read(r);assert.equal(v.base64,bytes.toString('base64'));assert.equal(h.downloads,1);assert.equal(h.searches,0);}finally{await h.close()}});
for(const [name,mutate] of Object.entries({missing:h=>h.setMap(undefined),restart:h=>h.setBinding(null),wrongChat:h=>h.map.peer.peerUid='20',wrongUploader:h=>h.msg.senderUin='2',wrongMessage:h=>h.msg.msgId='101',wrongFile:h=>h.msg.elements[0].fileElement.fileUuid='different',wrongName:h=>h.msg.elements[0].fileElement.fileName='other.md',wrongSize:h=>h.msg.elements[0].fileElement.fileSize++,missingDigest:h=>delete h.msg.elements[0].fileElement.file10MMd5,eviction:h=>h.fetchHook(()=>h.setMap(undefined)),replacement:h=>h.fetchHook(()=>h.map.elementId='900')})){
 strictTest(name+' fails before download, search count zero',async()=>{const h=await harness();try{mutate(h);await assert.rejects(h.service.read(r));assert.equal(h.downloads,0);assert.equal(h.searches,0)}finally{await h.close()}});
}
strictTest('mapping change during download rejects immutable source result',async()=>{const h=await harness();try{h.hook(()=>h.map.elementId='900');await assert.rejects(h.service.read(r),/mapping_changed/);assert.equal(h.searches,0)}finally{await h.close()}});
strictTest('group-style element without file10MMd5 reads when another whole-file digest matches',async()=>{const h=await harness();try{const f=h.msg.elements[0].fileElement;delete f.file10MMd5;f.fileMd5=md5;const v=await h.service.read(r);assert.equal(v.base64,bytes.toString('base64'));assert.equal(h.downloads,1)}finally{await h.close()}});
test('unconfigured capability refuses before all native calls',async()=>{const s=createStrict({});assert.equal(s.capability().configured,false);await assert.rejects(s.read(r),/destination_unconfigured/)});
strictTest('path/extra/oversize requests fail closed',async()=>{const h=await harness();try{for(const q of [{...r,name:'../x.md'},{...r,path:'/etc/passwd'},{...r,size:25000001}])await assert.rejects(h.service.read(q),/invalid_request/);assert.equal(h.downloads,0)}finally{await h.close()}});
strictTest('secure reader rejects leaf and parent symlink and mismatching digest',async()=>{const h=await harness();try{const f=h.root+'/file';await writeFile(f,bytes);await symlink(f,h.root+'/link');await assert.rejects(secureRead(h.root+'/link',bytes.length,digests));await mkdir(h.root+'/parent');await writeFile(h.root+'/parent/file',bytes);await symlink(h.root+'/parent',h.root+'/alias');await assert.rejects(secureRead(h.root+'/alias/file',bytes.length,digests));await assert.rejects(secureRead(f,bytes.length,[{field:'file10MMd5',algorithm:'md5',value:'0'.repeat(32)}]));await assert.rejects(secureRead(h.root+'/parent/../file',bytes.length,digests));}finally{await h.close()}});
strictTest('post-download metadata change and wrong destination reject, no search',async()=>{
 for(const mode of ['metadata','destination','bytes']){const h=await harness();try{
 if(mode==='metadata')h.hook(()=>h.msg.elements[0].fileElement.fileName='changed.md');
 if(mode==='destination')h.deps.download=async()=>'/untrusted/elsewhere';
 if(mode==='bytes')h.deps.download=async(...args)=>{await writeFile(args[4],Buffer.alloc(bytes.length,65));return args[4];};
 await assert.rejects(h.service.read(r));assert.equal(h.searches,0);
 }finally{await h.close()}}
});
strictTest('private UID mapping is checked against native peer UIN, not caller path',async()=>{const h=await harness();try{h.map.peer={chatType:1,peerUid:'u_private'};h.setBinding({MsgId:'100',Peer:h.map.peer});h.msg.chatType=1;h.msg.peerUid='u_private';h.msg.peerUin='1';h.deps.download=async(...args)=>{assert.deepEqual(args.slice(0,4),['100',1,'u_private','200']);await writeFile(args[4],bytes);return args[4];};const v=await h.service.read({...r,chat_type:'private',chat_id:'1'});assert.equal(v.base64,bytes.toString('base64'));}finally{await h.close()}});

strictTest('helper URL decodes spaces and Chinese installation path',async()=>{
 const {copyFile}=await import('node:fs/promises');
 const {pathToFileURL}=await import('node:url');
 const root=await mkdtemp('/private/tmp/strict 中文 ');
 try {
  for(const name of ['strict.mjs','secure-read.py'])await copyFile(new URL('./'+name,import.meta.url),root+'/'+name);
  const file=root+'/sample.md';
  const helper=await import(pathToFileURL(root+'/strict.mjs').href);
  // The verified copy is unlinked after every read, so each call gets its own file.
  await writeFile(file,bytes);
  assert.deepEqual(await helper.secureRead(file,bytes.length,digests),bytes);
  // Group transfers carry fileMd5/fileSha instead of file10MMd5; any single match is accepted.
  await writeFile(file,bytes);
  assert.deepEqual(await helper.secureRead(file,bytes.length,[{field:'fileMd5',algorithm:'md5',value:md5}]),bytes);
  await writeFile(file,bytes);
  assert.deepEqual(await helper.secureRead(file,bytes.length,[{field:'fileSha',algorithm:'sha1',value:sha1}]),bytes);
  await writeFile(file,bytes);
  await assert.rejects(helper.secureRead(file,bytes.length,[{field:'fileSha',algorithm:'sha1',value:'0'.repeat(40)}]));
 } finally {await rm(root,{recursive:true,force:true});}
});

strictTest('long Unicode names stay metadata; native writes a fixed safe leaf',async()=>{
 const h=await harness();try{
  const name='合成'.repeat(150)+'.md';h.msg.elements[0].fileElement.fileName=name;
  h.deps.download=async(...args)=>{assert.equal(args[4].split('/').at(-1),'document.bin');await writeFile(args[4],bytes);return args[4];};
  const out=await h.service.read({...r,name});assert.equal(out.base64,bytes.toString('base64'));assert.equal(out.identity.name,name);
 }finally{await h.close();}
});
strictTest('notice resolves exact alias + native identity + short ID without downloading',async()=>{
 const h=await harness();try{
  h.deps.shortMessageId=()=>r.message_id;
  const n={chat_id:r.chat_id,uploader:r.uploader,notice_id:'digest-alias',name:r.name,size:r.size,busid:0};
  assert.deepEqual((await h.service.resolveNotice(n)).binding,r);assert.equal(h.downloads,0);assert.equal(h.searches,0);
  for(const bad of [{...n,busid:102},{...n,busid:undefined},{...n,uploader:'2'},{...n,chat_id:'20'},{...n,name:'other.md'},{...n,size:1},{...n,url:'https://invalid'},{...n,notice_id:'file:///tmp/a'}])await assert.rejects(h.service.resolveNotice(bad));
  h.deps.shortMessageId=()=>undefined;await assert.rejects(h.service.resolveNotice(n),/missing_mapping/);
 }finally{await h.close();}
});
strictTest('notice resolution rejects changed mappings, wrong native message and absent UUID mapping',async()=>{
 for(const mode of ['changed','message','uuid']){const h=await harness();try{
  h.deps.shortMessageId=()=>r.message_id;
  if(mode==='changed')h.fetchHook(()=>h.map.elementId='changed');
  if(mode==='message')h.msg.msgId='wrong';
  if(mode==='uuid')h.deps.mapping=id=>id==='digest-alias'?h.map:undefined;
  await assert.rejects(h.service.resolveNotice({chat_id:r.chat_id,uploader:r.uploader,notice_id:'digest-alias',name:r.name,size:r.size,busid:0}));assert.equal(h.downloads,0);
 }finally{await h.close();}}
});

// offline cases. The cache file is QQ's own and stays.
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('synthetic image, no private content')]);
const pngMd5=createHash('md5').update(png).digest('hex');
const ir={group_id:'10',message_id:'-99',file:'ABCDEF.png'};
async function imageHarness(){
 const root=await mkdtemp('/private/tmp/qqbot-strict-image-');await mkdir(root+'/cache');let searches=0,downloads=0;
 const cached=root+'/cache/'+ir.file;
 let binding={MsgId:'100',Peer:{chatType:2,peerUid:'10'}};
 const msg={msgId:'100',chatType:2,peerUid:'10',peerUin:'10',senderUin:'1',elements:[{elementId:'300',textElement:{content:'看图'}},{elementId:'200',picElement:{fileName:ir.file,fileUuid:'uuid-pic',fileSize:String(png.length),md5HexStr:pngMd5.toUpperCase(),sourcePath:cached}}]};
 let hook=()=>{},fetchHook=()=>{},content=png;
 const deps={mapping:()=>{throw Error('no file-token cache');},messageMapping:id=>{assert.equal(id,ir.message_id);return binding;},messages:async(peer,ids)=>{assert.deepEqual([peer.chatType,peer.peerUid,ids],[2,'10',['100']]);fetchHook();return {msgList:[msg]};},searchForFile:()=>{searches++;throw Error('forbidden');},
  download:async(...args)=>{downloads++;assert.deepEqual(args,['100',2,'10','200','','',60000]);await writeFile(cached,content);hook();return cached;}};
 return {root,cached,deps,service:createStrict(deps),msg,pic:()=>msg.elements[1].picElement,setBinding:v=>binding=v,setContent:v=>content=v,hook:f=>hook=f,fetchHook:f=>fetchHook=f,get searches(){return searches},get downloads(){return downloads},close:()=>rm(root,{recursive:true,force:true})};
}
strictTest('image read returns the exact bytes and sha256, leaves the cache file, never searches',async()=>{const h=await imageHarness();try{
 const v=await h.service.readImage(ir);
 assert.deepEqual(Object.keys(v).sort(),['base64','sha256','size','version']);assert.equal(v.version,'qqbot-strict-image-v1');
 assert.equal(v.base64,png.toString('base64'));assert.equal(v.size,png.length);assert.equal(v.sha256,createHash('sha256').update(png).digest('hex'));
 assert.deepEqual(await readFile(h.cached),png);assert.equal(h.downloads,1);assert.equal(h.searches,0);
 const byUuid=await h.service.readImage({...ir,file:'uuid-pic'});assert.equal(byUuid.base64,png.toString('base64'));
}finally{await h.close()}});
for(const [name,code,mutate] of [
 ['missing mapping','missing_mapping',h=>h.setBinding(null)],
 ['other group','scope_mismatch',h=>h.setBinding({MsgId:'100',Peer:{chatType:2,peerUid:'20'}})],
 ['private peer','scope_mismatch',h=>h.setBinding({MsgId:'100',Peer:{chatType:1,peerUid:'10'}})],
 ['native message missing','scope_mismatch',h=>h.msg.msgId='101'],
 ['native message of another group','scope_mismatch',h=>h.msg.peerUin='20'],
 ['not a picture element','not_image',h=>{const p=h.pic();delete h.msg.elements[1].picElement;h.msg.elements[1].fileElement=p;}],
 ['file does not match','image_not_found',h=>{h.pic().fileName='other.png';h.pic().fileUuid='other';}],
 ['two elements with the same name','ambiguous_image',h=>h.msg.elements.push({elementId:'201',picElement:{...h.pic()}})],
 ['picture and file with the same name','ambiguous_image',h=>h.msg.elements.push({elementId:'201',fileElement:{fileName:ir.file}})],
 ['over 15 MiB','too_large',h=>h.pic().fileSize=String(15*1024*1024+1)],
 ['no md5','missing_content_digest',h=>delete h.pic().md5HexStr],
 ['bad size','metadata_mismatch',h=>h.pic().fileSize='x'],
]){
 strictTest('image '+name+' refuses before download, no search',async()=>{const h=await imageHarness();try{mutate(h);await assert.rejects(h.service.readImage(ir),new RegExp('^Error: '+code+'$'));assert.equal(h.downloads,0);assert.equal(h.searches,0)}finally{await h.close()}});
}
strictTest('image request must be exactly group_id, message_id and a plain file',async()=>{const h=await imageHarness();try{
 for(const q of [{...ir,extra:'1'},{group_id:ir.group_id,message_id:ir.message_id},{...ir,group_id:10},{...ir,group_id:'-10'},{...ir,message_id:'1e3'},{...ir,file:'https://x/a.png'},{...ir,file:'file:///tmp/a.png'},{...ir,file:'base64://AAAA'},{...ir,file:'data:image/png;base64,AA'},{...ir,file:'a/b.png'},{...ir,file:'a\\b.png'},{...ir,file:'a b.png'},{...ir,file:''},{...ir,file:'x'.repeat(513)}])
  await assert.rejects(h.service.readImage(q),/^Error: invalid_request$/);
 assert.equal(h.downloads,0);assert.equal(h.searches,0);
}finally{await h.close()}});
strictTest('image bytes are checked after download: md5, size, format, path and symlink',async()=>{
 for(const [mode,code] of [['md5','digest_mismatch'],['size','size_mismatch'],['format','not_image_bytes'],['elsewhere','unsafe_download_file'],['relative','unsafe_download_file'],['symlink','unsafe_download_file'],['parentSymlink','unsafe_download_file'],['directory','unsafe_download_file'],['missing','unsafe_download_file']]){const h=await imageHarness();try{
  if(mode==='md5')h.setContent(Buffer.concat([png.subarray(0,8),Buffer.alloc(png.length-8,65)]));
  if(mode==='size')h.setContent(Buffer.concat([png,Buffer.from('x')]));
  if(mode==='format'){const other=Buffer.alloc(png.length,65);h.setContent(other);h.pic().md5HexStr=createHash('md5').update(other).digest('hex');}
  if(mode==='elsewhere')h.deps.download=async()=>'/untrusted/elsewhere.png';
  if(mode==='relative')h.deps.download=async()=>{await writeFile(h.cached,png);return 'cache/'+ir.file;};
  if(mode==='symlink')h.deps.download=async()=>{await writeFile(h.root+'/real.png',png);await symlink(h.root+'/real.png',h.root+'/link.png');return h.root+'/link.png';};
  if(mode==='parentSymlink')h.deps.download=async()=>{await writeFile(h.cached,png);await symlink(h.root+'/cache',h.root+'/alias');return h.root+'/alias/'+ir.file;};
  if(mode==='directory')h.deps.download=async()=>h.root+'/cache';
  if(mode==='missing')h.deps.download=async()=>h.root+'/cache/none.png';
  await assert.rejects(h.service.readImage(ir),new RegExp('^Error: '+code+'$'),mode);assert.equal(h.searches,0);
 }finally{await h.close()}}
});
strictTest('image element or mapping changed around the download refuses',async()=>{
 for(const mode of ['element','digest','mapping','gone','afterRead']){const h=await imageHarness();try{
  if(mode==='element')h.hook(()=>h.msg.elements[1].elementId='900');
  if(mode==='digest')h.hook(()=>h.pic().md5HexStr='0'.repeat(32));
  if(mode==='mapping')h.hook(()=>h.setBinding({MsgId:'100',Peer:{chatType:2,peerUid:'20'}}));
  if(mode==='gone')h.hook(()=>h.msg.elements.pop());
  if(mode==='afterRead'){let n=0;h.fetchHook(()=>{if(++n===3)h.pic().fileName='changed.png';});}
  await assert.rejects(h.service.readImage(ir),/^Error: metadata_changed$/,mode);assert.equal(h.downloads,1);assert.equal(h.searches,0);
 }finally{await h.close()}}
});
strictTest('image download failure and a second concurrent read fail with fixed codes',async()=>{const h=await imageHarness();try{
 h.deps.download=async()=>{throw new Error('/private/path leaked?');};
 await assert.rejects(h.service.readImage(ir),/^Error: download_error$/);
 let release;h.deps.download=async()=>{await new Promise(r=>release=r);await writeFile(h.cached,png);return h.cached;};
 const first=h.service.readImage(ir);await new Promise(r=>setTimeout(r,20));
 await assert.rejects(h.service.readImage(ir),/^Error: busy$/);release();assert.equal((await first).base64,png.toString('base64'));
 assert.equal(h.searches,0);
}finally{await h.close()}});
