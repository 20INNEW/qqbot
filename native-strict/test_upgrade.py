"""Temporary fake installations only; no live QQ path or subprocess/model/network."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('upgrade', Path(__file__).with_name('upgrade-reviewed.py'))
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='qq-native-upgrade-')
        self.root = Path(self.temp.name).resolve()
        self.target, self.stage, self.backup = [self.root / p for p in ('install', 'stage', 'backup')]
        for p in (self.target, self.stage):
            (p / 'qqbot-strict').mkdir(parents=True, mode=0o700)
        self.download = self.root / 'downloads'
        self.download.mkdir(mode=0o700)
        (self.download / 'keep').write_bytes(b'synthetic retained download')
        self.old, self.new = {}, {}
        for name in u.ORDER:
            a, b = ('old-' + name).encode(), ('new-' + name).encode()
            (self.target / name).write_bytes(a)
            (self.stage / name).write_bytes(b)
            self.old[name], self.new[name] = u.digest(a), u.digest(b)
        # The production check lstat()s the interpreter but never runs it, so a private stub with
        # qualifying owner and mode stands in for sys.executable; hosted runners ship toolcache
        # Pythons that are group/other-writable and would be (correctly) refused.
        self.python = self.root / 'python-stub'
        self.python.write_bytes(b'#!/bin/sh\n')
        self.python.chmod(0o755)
        self.runtime = self.target / 'qqbot-strict/runtime.json'
        self.runtime.write_text(json.dumps({'root': str(self.download), 'python': str(self.python.resolve())}))
        self.runtime.chmod(0o600)
        self.original_runtime = self.runtime.read_bytes()
        self.record = self.root / 'old.json'
        self.record.write_text(json.dumps({n: {'sha256': h} for n, h in self.old.items()}))
        self.manifest = self.stage / 'patch-manifest.json'
        self.manifest.write_text(json.dumps({'version': u.VERSION, 'inputSha256': u.ORIGINAL,
            'outputSha256': self.new['napcat.mjs'], 'helperHashes': {Path(n).name: h for n, h in self.new.items() if n != 'napcat.mjs'}}))
        self.mhash = u.digest(self.manifest.read_bytes())
        # Only tests substitute reviewed fixture pins. CLI has no override for OLD.
        self.pins = patch.object(u, 'OLD', self.old)
        self.pins.start()

    def tearDown(self):
        self.assertEqual(self.runtime.read_bytes(), self.original_runtime)
        self.assertEqual((self.download / 'keep').read_bytes(), b'synthetic retained download')
        self.pins.stop()
        self.temp.cleanup()

    def run_mode(self, mode):
        u.run(mode, self.target, self.stage, self.record, self.backup, self.mhash, u.VERSION)

    def hashes(self):
        return {n: u.digest((self.target / n).read_bytes()) for n in u.ORDER}

    def test_check_apply_rollback(self):
        before = {str(p): (p.stat().st_mode, p.read_bytes()) for p in self.target.rglob('*') if p.is_file()}
        self.run_mode('check')
        self.assertFalse(self.backup.exists())
        self.assertEqual(before, {str(p): (p.stat().st_mode, p.read_bytes()) for p in self.target.rglob('*') if p.is_file()})
        self.run_mode('apply')
        self.assertEqual(self.hashes(), self.new)
        self.assertEqual(stat.S_IMODE(self.backup.stat().st_mode), 0o700)
        self.run_mode('rollback')
        self.assertEqual(self.hashes(), self.old)
        for p, (mode, _) in before.items():
            self.assertEqual(Path(p).stat().st_mode, mode)
        self.run_mode('rollback')  # idempotent recovery

    def test_preflight_refuses_all_drift_before_any_replacement(self):
        for where, name, operation in [
            ('stage', 'napcat.mjs', 'hash'), ('install', 'napcat.mjs', 'hash'),
            ('stage', 'qqbot-strict/strict.mjs', 'missing'),
            ('install', 'qqbot-strict/secure-read.py', 'symlink'),
            ('stage', 'qqbot-strict/strict.mjs', 'symlink'),
            ('install', 'qqbot-strict/strict.mjs', 'mode'),
            ('install', 'qqbot-strict/strict.mjs', 'hardlink')]:
            with self.subTest(where=where, name=name, operation=operation):
                p = self.root / where / name
                data, mode = p.read_bytes(), p.stat().st_mode
                p.unlink()
                other = self.root / 'other'
                if operation == 'hash': p.write_bytes(b'drift')
                elif operation == 'symlink': other.write_bytes(data); p.symlink_to(other)
                elif operation == 'mode': p.write_bytes(data); p.chmod(0o666)
                elif operation == 'hardlink': other.write_bytes(data); os.link(other, p)
                expected = (self.target / 'qqbot-strict/secure-read.py').read_bytes()
                with self.assertRaises((ValueError, OSError)): self.run_mode('apply')
                self.assertFalse(self.backup.exists())
                self.assertEqual((self.target / 'qqbot-strict/secure-read.py').read_bytes(), expected)
                if p.exists() or p.is_symlink(): p.unlink()
                p.write_bytes(data); p.chmod(stat.S_IMODE(mode))
                if other.exists(): other.unlink()
                self.assertEqual(self.hashes(), self.old)

    def test_wrong_record_manifest_version_owner_runtime_and_parents(self):
        with patch.object(u, 'UID', os.getuid() + 10000):
            with self.assertRaises(ValueError): self.run_mode('check')
        self.runtime.chmod(0o644)
        with self.assertRaises(ValueError): self.run_mode('apply')
        self.runtime.chmod(0o600)
        with patch.object(u, 'VERSION', 'unreviewed'):
            with self.assertRaises(ValueError): self.run_mode('apply')
        self.record.write_text(json.dumps({n: {'sha256': '0' * 64} for n in self.old}))
        with self.assertRaises(ValueError): self.run_mode('apply')
        self.record.write_text(json.dumps({n: {'sha256': h} for n, h in self.old.items()}))
        self.mhash = '0' * 64
        with self.assertRaises(ValueError): self.run_mode('apply')
        self.mhash = u.digest(self.manifest.read_bytes())
        alias = self.root / 'alias'; alias.symlink_to(self.target, target_is_directory=True)
        with self.assertRaises(ValueError):
            u.run('check', alias, self.stage, self.record, self.backup, self.mhash, u.VERSION)
        self.target.chmod(0o777)
        with self.assertRaises(ValueError): self.run_mode('apply')
        self.target.chmod(0o700)
        self.assertEqual(self.hashes(), self.old)
        self.assertFalse(self.backup.exists())

    def test_unqualified_interpreter_is_still_refused(self):
        def refusal():
            with self.assertRaises(u.Refusal) as ctx: u.runtime_snapshot(self.target)
            return str(ctx.exception)
        u.runtime_snapshot(self.target)
        for mode in (0o775, 0o757, 0o666):  # group/other writable, as on hosted toolcache
            self.python.chmod(mode)
            self.assertEqual(refusal(), 'python_type_owner_permissions')
        self.python.chmod(0o644)  # not executable
        self.assertEqual(refusal(), 'python_type_owner_permissions')
        self.python.chmod(0o755)
        self.python.unlink(); self.python.mkdir(mode=0o755)  # not a regular file
        self.assertEqual(refusal(), 'python_type_owner_permissions')
        self.assertEqual(self.hashes(), self.old)

    def test_partial_replace_failure_restores_all(self):
        replace = u.os.replace
        for fail_at in (2, 3):
            count = 0
            def fail_once(source, target):
                nonlocal count
                count += 1
                if count == fail_at: raise OSError('synthetic atomic replacement failure')
                return replace(source, target)
            with patch.object(u.os, 'replace', fail_once):
                with self.assertRaises(OSError): self.run_mode('apply')
            self.assertEqual(self.hashes(), self.old)
            self.assertFalse(list(self.target.rglob('*.reviewed-upgrade-tmp')))
            self.run_mode('rollback')
            shutil.rmtree(self.backup)

    def test_short_write_failure_removes_own_temp_and_rolls_back(self):
        exclusive, fdopen = u.exclusive, u.os.fdopen
        failed = False
        class ShortWriter:
            def __init__(self, fd, mode): self.stream = fdopen(fd, mode)
            def __enter__(self): return self
            def __exit__(self, *args): self.stream.close()
            def write(self, data):
                self.stream.write(data[:2]); self.stream.flush()
                raise OSError('synthetic short write')
        def fail_once(path, data, mode=0o600):
            nonlocal failed
            if not failed and path.name == 'strict.mjs.reviewed-upgrade-tmp':
                failed = True
                with patch.object(u.os, 'fdopen', ShortWriter):
                    return exclusive(path, data, mode)
            return exclusive(path, data, mode)
        with patch.object(u, 'exclusive', fail_once):
            with self.assertRaises(OSError): self.run_mode('apply')
        self.assertTrue(failed)
        self.assertEqual(self.hashes(), self.old)
        self.assertFalse(list(self.target.rglob('*.reviewed-upgrade-tmp')))

    def test_interrupted_partial_transaction_can_rollback(self):
        before, after, modes, new, runtime = u.preflight(self.target, self.stage, self.record, self.mhash, u.VERSION)
        u.backup_plan(self.backup, self.target, before, modes, new, runtime, self.mhash)
        name = u.ORDER[1]
        u.replace(self.target / name, after[name], modes[name], self.old[name])
        self.run_mode('rollback')
        self.assertEqual(self.hashes(), self.old)

    def test_interrupted_staged_sibling_and_private_child_root(self):
        # The deployed download root is inside the installation; never overwrite it.
        child = self.target / 'downloads'
        self.download.rename(child)
        self.download = child
        self.runtime.write_text(json.dumps({'root': str(child), 'python': str(self.python.resolve())}))
        self.original_runtime = self.runtime.read_bytes()
        before, after, modes, new, runtime = u.preflight(self.target, self.stage, self.record, self.mhash, u.VERSION)
        u.backup_plan(self.backup, self.target, before, modes, new, runtime, self.mhash)
        name = u.ORDER[1]
        temp = self.target / (name + '.reviewed-upgrade-tmp')
        u.exclusive(temp, after[name], modes[name])
        self.run_mode('rollback')
        self.assertFalse(temp.exists())
        self.assertEqual(self.hashes(), self.old)

    def test_runtime_symlink_and_missing_installed_file(self):
        original = self.root / 'runtime-copy'
        self.runtime.rename(original)
        self.runtime.symlink_to(original)
        with self.assertRaises(OSError): self.run_mode('apply')
        self.runtime.unlink(); original.rename(self.runtime)
        p = self.target / u.ORDER[0]; data = p.read_bytes(); p.unlink()
        with self.assertRaises(OSError): self.run_mode('apply')
        self.assertFalse(self.backup.exists())
        p.write_bytes(data)
        self.assertEqual(self.hashes(), self.old)

    def test_rollback_drift_refuses_without_partial_restore(self):
        self.run_mode('apply')
        p = self.target / 'napcat.mjs'; p.write_bytes(b'unreviewed drift')
        expected = self.hashes()
        with self.assertRaises(ValueError): self.run_mode('rollback')
        self.assertEqual(self.hashes(), expected)

    def test_corrupt_backup_refuses_before_restore(self):
        self.run_mode('apply')
        (self.backup / 'napcat.mjs').write_bytes(b'corrupt')
        with self.assertRaises(ValueError): self.run_mode('rollback')
        self.assertEqual(self.hashes(), self.new)


if __name__ == '__main__':
    unittest.main()
