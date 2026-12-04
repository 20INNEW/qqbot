"""Offline only: writes a sibling staged bundle; never overwrites the installed source."""
import pathlib,hashlib,json,sys,shutil
EXPECTED='eeed7d12ab4dba2adea6b85a49a85f842661adc9a597de92a4b406b597c0adf6'
source=pathlib.Path(sys.argv[1]).resolve();out=pathlib.Path(sys.argv[2]).resolve()
if out.exists() or source==out:raise SystemExit('output must be a new private staging directory')
b=source.read_bytes()
if hashlib.sha256(b).hexdigest()!=EXPECTED:raise SystemExit('version/hash drift: refused')
s=b.decode();anchor='    new C1e(t, e),';head='class C1e extends B2 {'
if s.count(anchor)!=1 or s.count(head)!=1:raise SystemExit('nonunique anchor')
insert='''const qqbotStrictInstances = new WeakMap();
function qqbotStrictFor(action) {
  let service = qqbotStrictInstances.get(action.core);
  if (!service) {
    service = qqbotCreateStrict({
      mapping: id => Xt.decode(id),
      shortMessageId: id => rt.getShortIdByMsgId(id),
      messageMapping: id => { const short = rt.getShortIdByMsgId(id); return rt.getMsgIdAndPeerByShortId(short ?? +id); },
      messages: (peer, ids) => action.core.apis.MsgApi.getMsgsByMsgId(peer, ids),
      download: (...args) => action.core.apis.FileApi.downloadMedia(...args)
    }, process.env.QQBOT_STRICT_DOCUMENT_ROOT || '');
    qqbotStrictInstances.set(action.core, service);
  }
  return service;
}
class QQBotStrictCapability extends le {
  actionName = 'qqbot_strict_document_capability';
  payloadSchema = p.Object({});
  async _handle() { return qqbotStrictFor(this).capability(); }
}
class QQBotStrictNotice extends le {
  actionName = 'qqbot_strict_document_notice';
  payloadSchema = p.Object({chat_id:p.String(),uploader:p.String(),notice_id:p.String(),name:p.String(),size:p.Number(),busid:p.Number()});
  async _handle(request) { try { return await qqbotStrictFor(this).resolveNotice(request); } catch (error) { return {version:'qqbot-strict-document-v2',error: /^[a-z_]+$/.test(error.message) ? error.message : 'download_error'}; } }
}
class QQBotStrictRead extends le {
  actionName = 'qqbot_strict_document_read';
  payloadSchema = p.Object({chat_type:p.String(),chat_id:p.String(),uploader:p.String(),message_id:p.String(),file_id:p.String(),name:p.String(),size:p.Number()});
  async _handle(request) { try { return await qqbotStrictFor(this).read(request); } catch (error) { return {version:'qqbot-strict-document-v2',error: /^[a-z_]+$/.test(error.message) ? error.message : 'download_error'}; } }
}
class QQBotStrictImageRead extends le {
  actionName = 'qqbot_strict_image_read';
  payloadSchema = p.Object({group_id:p.String(),message_id:p.String(),file:p.String()});
  async _handle(request) { try { return await qqbotStrictFor(this).readImage(request); } catch (error) { return {version:'qqbot-strict-image-v1',error: /^[a-z_]+$/.test(error.message) ? error.message : 'download_error'}; } }
}
'''
s="import {createStrict as qqbotCreateStrict} from './qqbot-strict/strict.mjs';\n"+s.replace(head,insert+head).replace(anchor,anchor+'\n    new QQBotStrictCapability(t, e),\n    new QQBotStrictRead(t, e),\n    new QQBotStrictNotice(t, e),\n    new QQBotStrictImageRead(t, e),')
out.mkdir(mode=0o700,parents=True);(out/'napcat.mjs').write_text(s)
(out/'qqbot-strict').mkdir(mode=0o700)
for name in ['strict.mjs','secure-read.py']:shutil.copy2(pathlib.Path(__file__).parent/name,out/'qqbot-strict'/name)
(out/'patch-manifest.json').write_text(json.dumps({'version':'4.18.19','inputSha256':EXPECTED,'outputSha256':hashlib.sha256(s.encode()).hexdigest(),'source':str(source),'productionChanged':False,'anchors':[head,anchor],'helperHashes':{name:hashlib.sha256((out/'qqbot-strict'/name).read_bytes()).hexdigest() for name in ['strict.mjs','secure-read.py']}},indent=2))
