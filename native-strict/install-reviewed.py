"""MAIN AGENT ONLY, after review. No restart. apply/rollback require exact hashes."""
import pathlib,sys,json,hashlib,shutil,os
mode,bundle,target=sys.argv[1:];bundle=pathlib.Path(bundle).resolve();target=pathlib.Path(target).resolve()
m=json.loads((bundle/'patch-manifest.json').read_text());sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
if mode not in ('apply','rollback'):raise SystemExit('apply or rollback')
expected=m['inputSha256'] if mode=='apply' else m['outputSha256']
if target.name!='napcat.mjs' or sha(target)!=expected:raise SystemExit('target drift: refused')
if sha(bundle/'napcat.mjs')!=m['outputSha256']:raise SystemExit('staged output drift: refused')
for name,h in m['helperHashes'].items():
 if sha(bundle/'qqbot-strict'/name)!=h:raise SystemExit('helper drift: refused')
if target.with_name('napcat.mjs.strict-tmp').exists():raise SystemExit('temporary file exists: refused')
backup=target.with_name('napcat.mjs.pre-qqbot-strict-'+m['inputSha256'][:12])
helper=target.parent/'qqbot-strict'
if mode=='apply':
 if backup.exists() or helper.exists():raise SystemExit('existing backup/helper: refused')
 shutil.copy2(target,backup)
 if sha(backup)!=m['inputSha256']:raise SystemExit('backup mismatch')
 shutil.copytree(bundle/'qqbot-strict',helper)
 source=bundle/'napcat.mjs'
else:
 if not backup.exists() or sha(backup)!=m['inputSha256']:raise SystemExit('backup missing/drift')
 source=backup
# Copy to exclusive sibling, then atomic replace; recheck current input first.
temp=target.with_name('napcat.mjs.strict-tmp')
with temp.open('xb') as f:f.write(source.read_bytes());f.flush();os.fsync(f.fileno())
os.chmod(temp,target.stat().st_mode & 0o777)
if sha(target)!=expected:temp.unlink();raise SystemExit('concurrent drift: refused')
os.replace(temp,target)
print(json.dumps({'mode':mode,'sha256':sha(target),'restartPerformed':False}))
# Rollback leaves the inert helper and backup for audit; old bundle does not import it.
