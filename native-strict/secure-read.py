"""Pinned-FD reading; a verified private-root anchor avoids opening unrelated sandbox ancestors."""
import os,re,sys,stat,hashlib,base64,json
MAX_BYTES=25*1024*1024
# QQNT reports different whole-file digests per transfer type; one match is enough.
ALGORITHMS={'md5':lambda b:hashlib.md5(b).hexdigest(),'sha1':lambda b:hashlib.sha1(b).hexdigest(),'sha3':lambda b:hashlib.sha3_512(b).hexdigest()}
def verify_digests(data,candidates):
    matched=[]
    for candidate in candidates if isinstance(candidates,list) else []:
        algorithm=candidate.get('algorithm') if isinstance(candidate,dict) else None
        value=str(candidate.get('value') if isinstance(candidate,dict) else '')
        if algorithm not in ALGORITHMS or not re.fullmatch(r'[a-f0-9]{32,128}',value):continue
        if ALGORITHMS[algorithm](data)==value:matched.append(algorithm)
    return matched
stage='startup'
def open_chain(file,root=None,root_identity=None,dir_identity=None):
    global stage
    if not file.startswith('/'):raise ValueError()
    anchor=root or '/'
    if root and (not root_identity or len(root_identity)!=2 or not dir_identity or len(dir_identity)!=2):raise ValueError()
    if root and (not root.startswith('/') or not file.startswith(root.rstrip('/')+'/')):raise ValueError()
    relative=file[len(root.rstrip('/'))+1:] if root else file[1:]
    parts=relative.split('/')
    if any(x in ('','.','..') for x in parts):raise ValueError()
    if root and (len(parts)!=2 or os.path.realpath(root)!=root):raise ValueError()
    fds=[];identities=[]
    try:
        stage='root_open'
        fd=os.open(anchor,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);fds.append(fd)
        s=os.fstat(fd)
        if root_identity and ((s.st_dev,s.st_ino)!=root_identity or s.st_uid!=os.getuid() or s.st_mode&0o077):raise ValueError()
        for part in parts[:-1]:
            stage='parent_open';fd=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fds[-1]);fds.append(fd);identities.append(os.fstat(fd))
        if dir_identity and (os.fstat(fds[-1]).st_dev,os.fstat(fds[-1]).st_ino)!=dir_identity:raise ValueError()
        return fds,identities,parts
    except Exception:
        for fd in reversed(fds):os.close(fd)
        raise

def read_verified(file,size,digests,hook=lambda:None,root=None,root_identity=None,dir_identity=None):
    global stage
    stage='path_validation'
    if size<0 or size>MAX_BYTES:raise ValueError()
    fds,identities,parts=open_chain(file,root,root_identity,dir_identity)
    try:
        stage='leaf_open';fd=os.open(parts[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fds[-1]);fds.append(fd)
        stage='file_metadata';before=os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_uid!=os.getuid() or before.st_size!=size:raise ValueError()
        hook();chunks=[];total=0;stage='bounded_read'
        while True:
            b=os.read(fd,min(65536,size+1-total))
            if not b:break
            chunks.append(b);total+=len(b)
            if total>size:raise ValueError()
        data=b''.join(chunks);after=os.fstat(fd)
        sig=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_nlink)
        stage='content_integrity'
        if sig(before)!=sig(after) or total!=size or not verify_digests(data,digests):raise ValueError()
        stage='path_identity';leaf=os.stat(parts[-1],dir_fd=fds[-2],follow_symlinks=False)
        if sig(leaf)!=sig(after):raise ValueError()
        for i,part in enumerate(parts[:-1]):
            s=os.stat(part,dir_fd=fds[i],follow_symlinks=False);old=identities[i]
            if not stat.S_ISDIR(s.st_mode) or (s.st_dev,s.st_ino)!=(old.st_dev,old.st_ino):raise ValueError()
        if root:
            current_root=os.stat(root,follow_symlinks=False)
            if os.path.realpath(root)!=root or not stat.S_ISDIR(current_root.st_mode) or (current_root.st_dev,current_root.st_ino)!=root_identity:raise ValueError()
        os.unlink(parts[-1],dir_fd=fds[-2]);return data
    finally:
        for fd in reversed(fds):os.close(fd)

def cleanup(file,dev,ino,root=None,root_identity=None):
    fds,_,parts=open_chain(file,root,root_identity,(dev,ino))
    try:
        s=os.fstat(fds[-1])
        if s.st_uid!=os.getuid():raise ValueError()
        try:os.unlink(parts[-1],dir_fd=fds[-1])
        except FileNotFoundError:pass
        os.rmdir(parts[-2],dir_fd=fds[-2])
    finally:
        for fd in reversed(fds):os.close(fd)
if __name__=='__main__':
    try:
        if sys.argv[1]=='--cleanup':
            extra=sys.argv[5:];root=extra[0] if extra else None;ri=tuple(map(int,extra[1:3])) if extra else None
            cleanup(sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),root,ri)
        else:
            extra=sys.argv[4:];root=extra[0] if extra else None;ri=tuple(map(int,extra[1:3])) if extra else None;di=tuple(map(int,extra[3:5])) if extra else None
            print(base64.b64encode(read_verified(sys.argv[1],int(sys.argv[2]),json.loads(sys.argv[3]),root=root,root_identity=ri,dir_identity=di)).decode())
    except Exception as error:
        print('QQBOT_STRICT_DIAG '+json.dumps({'stage':stage,'errno':getattr(error,'errno',None),'type':type(error).__name__}),file=sys.stderr)
        sys.exit(1)
