import importlib.util,os,stat,errno,tempfile,hashlib,unittest
from pathlib import Path
# Do not create /private/tmp here. The runner provides a real directory.
def private_tmp_gate(path='/private/tmp'):
 try:st=os.lstat(path)
 except FileNotFoundError:
  raise unittest.SkipTest(f'{path} is not a directory; strict tests skip. The runner must provide a real directory, not a symlink. This suite does not create it.')
 except OSError as e:
  raise AssertionError(f'{path} is not usable ({errno.errorcode.get(e.errno,"error")}). The runner must provide a real directory. This suite does not create it.')
 if stat.S_ISLNK(st.st_mode):raise AssertionError(f'{path} is a symlink; strict tests need a real directory. This suite does not create it.')
 if not stat.S_ISDIR(st.st_mode):raise AssertionError(f'{path} is not a directory. This suite does not create it.')
def setUpModule():private_tmp_gate()
spec=importlib.util.spec_from_file_location('reader',os.path.join(os.path.dirname(__file__),'secure-read.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class ReaderTest(unittest.TestCase):
 def test_races(self):
  for mode in ['replace','grow','parent']:
   with tempfile.TemporaryDirectory(dir='/private/tmp') as root:
    parent=root+'/parent';os.mkdir(parent);file=parent+'/x.md';Path(file).write_bytes(b'abc')
    def hook():
     if mode=='replace':os.rename(file,file+'.old');Path(file).write_bytes(b'abc')
     elif mode=='grow':Path(file).write_bytes(b'abcd')
     else:os.rename(parent,parent+'.old');os.symlink(parent+'.old',parent)
    with self.assertRaises(ValueError):m.read_verified(file,3,[{'field':'file10MMd5','algorithm':'md5','value':hashlib.md5(b'abc').hexdigest()}],hook)
 def test_verified_private_anchor_and_identity_rejection(self):
  with tempfile.TemporaryDirectory(dir='/private/tmp') as root:
   parent=root+'/strict-fixture';os.mkdir(parent,0o700);file=parent+'/x.md';Path(file).write_bytes(b'abc')
   rs=os.stat(root);ds=os.stat(parent);ri=(rs.st_dev,rs.st_ino);di=(ds.st_dev,ds.st_ino)
   with self.assertRaises(ValueError):m.read_verified(file,3,[{'field':'file10MMd5','algorithm':'md5','value':hashlib.md5(b'abc').hexdigest()}],root=root,root_identity=(0,0),dir_identity=di)
   with self.assertRaises(ValueError):m.read_verified(file,3,[{'field':'file10MMd5','algorithm':'md5','value':hashlib.md5(b'abc').hexdigest()}],root=root,root_identity=ri,dir_identity=(0,0))
   self.assertEqual(m.read_verified(file,3,[{'field':'file10MMd5','algorithm':'md5','value':hashlib.md5(b'abc').hexdigest()}],root=root,root_identity=ri,dir_identity=di),b'abc')
 def test_anchored_parent_symlink_replacement_is_rejected(self):
  with tempfile.TemporaryDirectory(dir='/private/tmp') as root:
   parent=root+'/strict-fixture';os.mkdir(parent,0o700);file=parent+'/x.md';Path(file).write_bytes(b'abc');rs=os.stat(root);ds=os.stat(parent)
   def hook():os.rename(parent,parent+'.old');os.symlink(parent+'.old',parent)
   with self.assertRaises(ValueError):m.read_verified(file,3,[{'field':'file10MMd5','algorithm':'md5','value':hashlib.md5(b'abc').hexdigest()}],hook,root,(rs.st_dev,rs.st_ino),(ds.st_dev,ds.st_ino))
if __name__=='__main__':unittest.main()
