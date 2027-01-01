"""Offline, test-only extraction of pinned CAT03 amd64 ClamD and CPython wheel inputs.

Fresh, caller-owned directory only. Never resolves a URL or installs into the user's Python.
"""
import hashlib
import os
import re
import shutil
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

# Linux/amd64 layer descriptors of the repository's existing frozen OCI manifest
# clamav/clamav:1.4.7_base@sha256:60b77d347ca2f9d6a828fd18ebf4fdb87b67f2d95c34bc55ac8cdab27315ff4d.
LAYERS = (
    '916b0eb93fdee80c2fba4dbe91e5d1bec47c7d8424a3a15ad7f7526b3032a30b',
    'f179d760eccf017855cdb2923ada8d203f41a78cabd23d11eb35a79996b66e10',
    'df8eb9af70e0d71c1fc720a38872ed2191b591bcdaaddbb568d5f4bdef6f60c8',
    '71dc899b6f94cb11b698131b1e2893f47dd29dc008d45fd9122599c6a123c4e2',
    'b091102827ff7863fb20f080689ae7e81b4a95de1afa28c89cd76306bfc5e8b9',
    '83e128cf50710a0c0fc30304f651771cdb8eeaab580ccde78da8be7aa26a13e9',
    '07ba2a8d0a4c9b95e269c1e1e3d51dd55603ae39eda5278d0073b31ba4520ae3',
)
WHEELS = {
    '255f372991ae82952998fe2cd5ee75d3e23486018fa626bb288bf08145f2d064',
    '42d63be3af4f9b951b199b0a9d23365d37ab14687e6d77b74940432c8515c4ca',
    '0871dd64bfd2e230a8ed6d05edcd94add024f8449f973a19dfec53708917ffc8',
    '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2',
}


def require(value):
    if not value:
        raise ValueError('M2 G02 offline inputs refused')


def main(root, layers, wheels, databases):
    require(root.is_absolute() and root.is_dir() and not root.is_symlink() and not any(root.iterdir()))
    require(all(p.is_absolute() and p.is_dir() for p in (layers, wheels, databases)))
    os.umask(0o077)
    bindir, deps, sigs = (root / s for s in ('clam', 'wheels', 'db'))
    for d in (bindir, deps, sigs):
        d.mkdir(mode=0o700)
    links = {}
    for digest in LAYERS:
        with (layers / digest).open('rb') as f:
            require(hashlib.file_digest(f, 'sha256').hexdigest() == digest)
            f.seek(0)
            with tarfile.open(fileobj=f, mode='r:gz') as arc:
                for member in arc:
                    n = member.name.removeprefix('./')
                    if n not in ('usr/sbin/clamd', 'usr/bin/sigtool') and not re.fullmatch(r'(?:usr/)?lib/[^/]+\.so(?:\.[^/]+)?', n):
                        continue
                    dest = bindir / n
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    if member.isfile():
                        if dest.exists():
                            dest.unlink()
                        with arc.extractfile(member) as source, dest.open('wb') as out:
                            shutil.copyfileobj(source, out)
                        dest.chmod(0o500 if n.startswith(('usr/sbin/', 'usr/bin/')) or n == 'lib/ld-musl-x86_64.so.1' else 0o400)
                        links.pop(n, None)
                    elif member.issym() or member.islnk():
                        # Materialize as a relative in-tree link only after all regular files have been written.
                        target = member.linkname
                        absolute = target.startswith('/') or member.islnk()
                        target = (bindir if absolute else dest.parent) / target.lstrip('/')
                        target.resolve().relative_to(bindir)
                        links[n] = os.path.relpath(target, dest.parent)
                    else:
                        raise ValueError('unexpected runtime entry')
    for n, target in links.items():
        dest = bindir / n
        if dest.exists():
            dest.unlink()
        dest.symlink_to(target)
    found = set()
    archives = sorted(wheels.glob('*.whl'))
    require(len(archives) == 4)
    for arch in archives:
        with arch.open('rb') as f:
            digest = hashlib.file_digest(f, 'sha256').hexdigest()
            require(digest in WHEELS and digest not in found)
            found.add(digest)
            f.seek(0)
            with zipfile.ZipFile(f) as z:
                for i in z.infolist():
                    path = PurePosixPath(i.filename)
                    require(not path.is_absolute() and '..' not in path.parts and '\\' not in i.filename)
                    if i.is_dir():
                        continue
                    dest = deps.joinpath(*path.parts)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(i) as src, dest.open('xb') as out:
                        shutil.copyfileobj(src, out)
    require(found == WHEELS)
    for base in ('main', 'daily', 'bytecode'):
        choices = [databases / (base + ext) for ext in ('.cvd', '.cld') if (databases / (base + ext)).is_file()]
        require(len(choices) == 1 and not choices[0].is_symlink())
        shutil.copyfile(choices[0], sigs / choices[0].name)
    print('M2 G02 frozen offline runtime assembled')


if __name__ == '__main__':
    main(*(Path(x) for x in sys.argv[1:]))
