"""Explicit offline upgrade of the reviewed 4.18.19 patch. Never restarts QQ.

No force flag. Runtime must be quiesced by the operator before apply/rollback.
check is read-only; apply journals backups before replacing any installed file;
rollback also recovers a process interrupted between per-file atomic replacements.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

VERSION = '4.18.19'
ORIGINAL = 'eeed7d12ab4dba2adea6b85a49a85f842661adc9a597de92a4b406b597c0adf6'
# Installed now (#977): the 2026-09-22 document upgrade (098cf9dd/9503fb7c). napcat.mjs is the
# maintainer's shasum of the running bundle, equal to that upgrade's staged output; the helpers are
# the versions with resolveNotice (strict.mjs ac8adfa2, secure-read.py unchanged since ad933261).
# The earlier pin 2d3644ac was the patch before that upgrade.
OLD = {
    'napcat.mjs': 'ac77b346bbb0bc0f1a2b5fcbe3ebf35a165572e7c4b4687d5aebd195111a2614',
    'qqbot-strict/strict.mjs': 'ac8adfa20c84ac2b3f4b18e3c7d32e8da46aa252ec083fd05114c5bf044443b7',
    'qqbot-strict/secure-read.py': '2f5a26140ff81fa452ed7da8caf41a9cd702154a6da5c69586f800558ed5ae8e',
}
# Helpers first, bundle last. Multi-file transactions require a stopped reader;
# atomic replace applies to each file, not to the whole set.
ORDER = ('qqbot-strict/secure-read.py', 'qqbot-strict/strict.mjs', 'napcat.mjs')
UID = os.getuid()


class Refusal(ValueError):
    """Only fixed reviewed validation codes may appear in operator output."""


def require(condition, code):
    if not condition:
        raise Refusal(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def directory(path, private=False):
    require(path.is_absolute() and '..' not in path.parts, 'absolute_canonical_path_required')
    for parent in (*reversed(path.parents), path):
        s = parent.lstat()
        require(stat.S_ISDIR(s.st_mode), 'symlink_or_non_directory_parent')
        require(s.st_uid in (0, UID), 'parent_owner')
        # A root-owned sticky temp ancestor is safe; controlled leaf is never shared.
        sticky_root = s.st_uid == 0 and bool(s.st_mode & stat.S_ISVTX) and parent != path
        require(not s.st_mode & 0o022 or sticky_root, 'writable_parent')
    s = path.lstat()
    require(s.st_uid == UID and not s.st_mode & 0o022, 'directory_owner_or_mode')
    if private:
        require(stat.S_IMODE(s.st_mode) == 0o700, 'private_directory_mode')
    return (s.st_dev, s.st_ino)


def read_file(path, mode=None):
    directory(path.parent)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid == UID and s.st_nlink == 1,
                'file_type_owner_or_links')
        require(not s.st_mode & 0o022 and not s.st_mode & 0o7000, 'file_permissions')
        if mode is not None:
            require(stat.S_IMODE(s.st_mode) == mode, 'file_mode')
        with os.fdopen(os.dup(fd), 'rb') as f:
            data = f.read()
        current = path.lstat()
        require((current.st_dev, current.st_ino) == (s.st_dev, s.st_ino), 'file_replaced_during_read')
        return data, stat.S_IMODE(s.st_mode)
    finally:
        os.close(fd)


def runtime_snapshot(target):
    data, _ = read_file(target / 'qqbot-strict/runtime.json', 0o600)
    conf = json.loads(data)
    require(set(conf) == {'root', 'python'}, 'runtime_fields')
    require(all(isinstance(conf[k], str) for k in conf), 'runtime_values')
    root, python = Path(conf['root']), Path(conf['python'])
    directory(root, private=True)
    require(python.is_absolute() and python.resolve() == python, 'python_canonical_path')
    s = python.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid in (0, UID) and not s.st_mode & 0o022
            and s.st_mode & 0o111, 'python_type_owner_permissions')
    # No reads/writes inside the download root, and no credential access.
    require(root not in (target, target / 'qqbot-strict') and root not in target.parents,
            'download_root_overlaps_replaced_directories')
    return digest(data)


def reviewed_new(stage, old_record, manifest_hash, version):
    require(version == VERSION, 'version_not_reviewed')
    directory(stage)
    recorded = json.loads(read_file(old_record)[0])
    require(set(recorded) == set(OLD) and
            {k: v['sha256'] for k, v in recorded.items()} == OLD, 'old_record_not_reviewed')
    raw = read_file(stage / 'patch-manifest.json')[0]
    require(digest(raw) == manifest_hash, 'manifest_hash_mismatch')
    manifest = json.loads(raw)
    require(manifest['version'] == VERSION and manifest['inputSha256'] == ORIGINAL,
            'staged_version_or_base')
    require(set(manifest['helperHashes']) == {'strict.mjs', 'secure-read.py'}, 'helper_allowlist')
    new = {'napcat.mjs': manifest['outputSha256'],
           **{'qqbot-strict/' + k: v for k, v in manifest['helperHashes'].items()}}
    require(all(isinstance(h, str) and len(h) == 64 and all(c in '0123456789abcdef' for c in h) for h in new.values()), 'manifest_hash_format')
    for name in ORDER:
        require(digest(read_file(stage / name)[0]) == new[name], 'staged_hash_mismatch')
    return new


def preflight(target, stage, old_record, manifest_hash, version):
    directory(target)
    directory(target / 'qqbot-strict')
    new = reviewed_new(stage, old_record, manifest_hash, version)
    before, after, modes = {}, {}, {}
    for name in ORDER:
        before[name], modes[name] = read_file(target / name)
        after[name], _ = read_file(stage / name)
        require(digest(before[name]) == OLD[name], 'installed_hash_mismatch')
        require(digest(after[name]) == new[name], 'staged_hash_mismatch')
    for name in ORDER:
        require(not os.path.lexists(target / (name + '.reviewed-upgrade-tmp')), 'unfinished_temp_requires_rollback')
    return before, after, modes, new, runtime_snapshot(target)


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exclusive(path, data, mode=0o600):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        with os.fdopen(os.dup(fd), 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.fchmod(fd, mode)
    except BaseException:
        # Remove only the file this invocation created, including a short write.
        own, current = os.fstat(fd), path.lstat()
        if (own.st_dev, own.st_ino) == (current.st_dev, current.st_ino):
            path.unlink()
        raise
    finally:
        os.close(fd)
    sync_dir(path.parent)


def replace(path, data, mode, expected):
    identity = directory(path.parent)
    temp = path.with_name(path.name + '.reviewed-upgrade-tmp')
    exclusive(temp, data, mode)
    try:
        require(directory(path.parent) == identity, 'parent_changed')
        require(digest(read_file(path)[0]) == expected, 'concurrent_file_drift')
        os.replace(temp, path)
        sync_dir(path.parent)
    finally:
        if temp.exists():
            temp.unlink()


def backup_plan(backup, target, before, modes, new, runtime, manifest_hash):
    directory(backup.parent)
    backup.mkdir(mode=0o700)  # Must be new; never reuse/overwrite an earlier backup.
    (backup / 'qqbot-strict').mkdir(mode=0o700)
    for name in ORDER:
        exclusive(backup / name, before[name])
    plan = {'version': VERSION, 'target': str(target), 'old': OLD, 'new': new,
            'modes': modes, 'runtimeSha256': runtime, 'manifestSha256': manifest_hash}
    exclusive(backup / 'transaction.json', json.dumps(plan, sort_keys=True).encode())
    sync_dir(backup.parent)
    return plan


def restore(target, backup, manifest_hash, new):
    directory(backup, private=True)
    plan = json.loads(read_file(backup / 'transaction.json', 0o600)[0])
    require(plan['version'] == VERSION and plan['old'] == OLD and plan['target'] == str(target)
            and plan['manifestSha256'] == manifest_hash and plan['new'] == new, 'backup_plan_mismatch')
    require(set(plan['new']) == set(OLD) and set(plan['modes']) == set(OLD), 'backup_allowlist')
    require(runtime_snapshot(target) == plan['runtimeSha256'], 'runtime_changed')
    data, current, temps = {}, {}, []
    # Preflight every backup and installed file BEFORE restoring any file.
    for name in ORDER:
        data[name] = read_file(backup / name, 0o600)[0]
        require(digest(data[name]) == OLD[name], 'backup_hash_mismatch')
        current[name] = digest(read_file(target / name)[0])
        require(current[name] in (OLD[name], plan['new'][name]), 'rollback_target_drift')
        require(isinstance(plan['modes'][name], int) and 0 < plan['modes'][name] <= 0o777
                and not plan['modes'][name] & 0o022, 'backup_mode')
        temp = target / (name + '.reviewed-upgrade-tmp')
        if os.path.lexists(temp):
            require(digest(read_file(temp)[0]) in (OLD[name], new[name]), 'recovery_temp_drift')
            temps.append(temp)
    # A killed process may leave a fully staged sibling. Only proven bytes are removed.
    for temp in temps:
        temp.unlink()
        sync_dir(temp.parent)
    for name in reversed(ORDER):
        if current[name] != OLD[name]:
            replace(target / name, data[name], plan['modes'][name], current[name])
    require(all(digest(read_file(target / n)[0]) == OLD[n] for n in ORDER), 'rollback_verify')


def run(mode, target, stage, old_record, backup, manifest_hash, version):
    # No resolve() on inputs: symlink aliases must be rejected, not silently followed.
    target, stage, old_record, backup = map(Path, (target, stage, old_record, backup))
    require(len(manifest_hash) == 64 and all(c in '0123456789abcdef' for c in manifest_hash),
            'manifest_sha256_required')
    require(mode in ('check', 'apply', 'rollback') and version == VERSION, 'mode_or_version')
    directory(target)
    directory(backup.parent)
    require(stage != target and target not in stage.parents and stage not in target.parents, 'stage_install_overlap')
    require(not backup.exists() if mode != 'rollback' else backup.is_dir(), 'backup_state')
    require(backup != target and target not in backup.parents and stage not in backup.parents
            and backup not in target.parents and backup not in stage.parents, 'backup_overlap')
    runtime_snapshot(target)
    root = Path(json.loads(read_file(target / 'qqbot-strict/runtime.json', 0o600)[0])['root'])
    require(all(p != root and root not in p.parents for p in (backup, stage, old_record)),
            'upgrade_artifacts_overlap_download_root')
    if mode == 'check':
        preflight(target, stage, old_record, manifest_hash, version)
        return
    new = reviewed_new(stage, old_record, manifest_hash, version)
    if mode == 'apply':
        preflight(target, stage, old_record, manifest_hash, version)
    lock = target / '.qqbot-reviewed-upgrade.lock'
    lock_fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        ls = os.fstat(lock_fd)
        require(stat.S_ISREG(ls.st_mode) and ls.st_uid == UID and ls.st_nlink == 1
                and stat.S_IMODE(ls.st_mode) == 0o600, 'lock_type_owner_mode')
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if mode == 'rollback':
            restore(target, backup, manifest_hash, new)
            return
        before, after, modes, new, runtime = preflight(target, stage, old_record, manifest_hash, version)
        backup_plan(backup, target, before, modes, new, runtime, manifest_hash)
        # Recheck all inputs after durable backup, before the first replacement.
        preflight(target, stage, old_record, manifest_hash, version)
        try:
            for name in ORDER:
                require(runtime_snapshot(target) == runtime, 'runtime_changed')
                replace(target / name, after[name], modes[name], OLD[name])
            require(all(digest(read_file(target / n)[0]) == new[n] for n in ORDER), 'upgrade_verify')
            require(runtime_snapshot(target) == runtime, 'runtime_changed')
        except BaseException:
            restore(target, backup, manifest_hash, new)
            raise
    finally:
        os.close(lock_fd)  # Kernel releases the lock on exceptions and process death.
        # Keep the zero-byte lock inode: unlinking could create concurrent lock domains.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['check', 'apply', 'rollback'])
    for name in ('target', 'stage', 'old-record', 'backup', 'manifest-sha256', 'version'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    try:
        run(args.mode, args.target, args.stage, args.old_record, args.backup, args.manifest_sha256, args.version)
    except Exception as error:
        # No raw paths, runtime data or arbitrary exception text in output.
        print(json.dumps({'status': 'refused_or_failed', 'errorType': type(error).__name__,
                          'code': str(error) if isinstance(error, Refusal) else 'io_or_data_failure',
                          'restartPerformed': False}), file=sys.stderr)
        return 1
    print(json.dumps({'status': 'ok', 'mode': args.mode, 'restartPerformed': False}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
