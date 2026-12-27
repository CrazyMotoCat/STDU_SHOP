"""Run the synthetic offline profile and emit evidence bound to the tested source."""
import json
import os
from pathlib import Path
import platform
import re
import sqlite3
import subprocess
import sys
import time

from PIL import Image, features

from pipeline import LAB, POLICY, PROFILE, canonical, run_attempt, sha
from test_offline import attempt, fixture


def git(*args):
    return subprocess.check_output(["git", *args], cwd=LAB, text=True, timeout=10).strip()


# The public media proof remains on the original V1 media boundary. The owner
# approved exactly two additive catalog directory methods on 2026-12-27.
# Pin both historical blobs and the effective amendment, independently validate
# subtraction of only that amendment, and keep the original proof provenance.
BASELINE_COMMIT = '661c742ff4c47b5adc93a0b646a09015482012b1'
STAFF_PATH = 'docs/contracts/R1-002-staff.openapi.json'
CATALOG_PATH = 'docs/contracts/R1-004-catalog.openapi.json'
V1_BASELINE_BLOBS = {
    STAFF_PATH: 'f0401168b08ed30c0b63db8d5c245a9c84cc3230',
    CATALOG_PATH: '15b403bddf2eefcdf88762850c265424d9594055',
}
APPROVED_CATALOG_BLOB = 'b2c435aa900ae20313677b1f66955ca1736e6f71'
APPROVED_AMENDMENT = {
    'task': 'M2-CAT-01',
    'baselineVersion': '1.0.0',
    'approvedProposalSha': '5fccac92824b8d9ab4f17aaeed49652c5ba21a87',
    'approvedAt': '2026-12-27T17:09:00+10:00',
    'document': 'R1-004-M2-CAT-01-amendment.md',
}


def verify_v1_contracts(root, head):
    paths = (STAFF_PATH, CATALOG_PATH)
    baseline = {path: git('rev-parse', f'{BASELINE_COMMIT}:{path}') for path in paths}
    if baseline != V1_BASELINE_BLOBS:
        raise RuntimeError('V1_BASELINE_DRIFT')
    tested = {path: git('rev-parse', f'{head}:{path}') for path in paths}
    if any(git('hash-object', root / path) != blob for path, blob in tested.items()):
        raise RuntimeError('V1_WORKTREE_DRIFT')
    if tested != {STAFF_PATH: baseline[STAFF_PATH], CATALOG_PATH: APPROVED_CATALOG_BLOB}:
        raise RuntimeError('V1_UNAPPROVED_CONTRACT_DRIFT')

    original = json.loads(git('show', f'{BASELINE_COMMIT}:{CATALOG_PATH}'))
    current = json.loads((root / CATALOG_PATH).read_text(encoding='utf-8'))
    if current.pop('x-additive-amendment', None) != APPROVED_AMENDMENT or current['info']['version'] != '1.1.0':
        raise RuntimeError('V1_AMENDMENT_PROVENANCE')
    suffix = ' Additive M2-CAT-01 1.1.0 approved 2026-12-27 17:09 UTC+10: only public brands and exact-category filters; see R1-004-M2-CAT-01-amendment.md.'
    if not current['info']['description'].endswith(suffix):
        raise RuntimeError('V1_AMENDMENT_DESCRIPTION')
    current['info']['version'] = '1.0.0'
    current['info']['description'] = current['info']['description'][:-len(suffix)]
    for name in ('/v1/public/catalog/brands', '/v1/public/catalog/categories/{slug}/filters'):
        del current['paths'][name]
    for name in ('PublicDirectoryCursor', 'PublicFilterCategorySlug', 'PublicFilterPageSize'):
        del current['components']['parameters'][name]
    for name in ('PublicCatalogDirectoryCursorPageMeta', 'PublicCatalogCategoryFilter',
                 'PublicCatalogBrandListResponse', 'PublicCatalogCategoryFilterListResponse'):
        del current['components']['schemas'][name]
    if current != original:
        raise RuntimeError('V1_ORIGINAL_SEMANTICS_DRIFT')
    return baseline, tested


def main():
    root = LAB.parent.parent
    sources = sorted(
        path for directory in (LAB, LAB.parent / "vis-cat-02b", LAB.parent / "vis-cat-02c")
        for path in directory.glob("*.py")
    )

    def source_record():
        return {path.relative_to(root).as_posix(): sha(path.read_bytes()) for path in sources}

    head = git("rev-parse", "HEAD")
    status = git("status", "--porcelain=v1", "--untracked-files=normal")
    source_hashes = source_record()
    v1_blobs, tested_contract_blobs = verify_v1_contracts(root, head)
    metrics = []
    for fmt in ("JPEG", "PNG", "WEBP"):
        raw = fixture(fmt)
        started = time.perf_counter_ns()
        manifest, _ = run_attempt(raw, attempt(raw, fmt))
        metrics.append(dict(format=fmt, source_sha256=sha(raw), manifest=manifest,
                            manifest_sha256=sha(canonical(manifest)),
                            host_elapsed_ms=(time.perf_counter_ns() - started) / 1_000_000))
    suites = []
    success = True
    for directory, pattern in (
        (LAB, "test_offline.py"),
        (LAB.parent / "vis-cat-02b", "test_lifecycle.py"),
        (LAB.parent / "vis-cat-02c", "test_models.py"),
    ):
        result = subprocess.run(
            [sys.executable, "-B", "-m", "unittest", "discover", "-v", "-s", str(directory), "-p", pattern],
            capture_output=True, text=True, timeout=45, cwd=root, check=False,
        )
        print(result.stderr, file=sys.stderr, end="")
        match = re.search(r"^Ran (\d+) tests?", result.stderr, re.MULTILINE)
        count = int(match[1]) if match else 0
        passed = result.returncode == 0 and count > 0
        suites.append(dict(directory=directory.name, test=pattern, count=count, passed=passed))
        success &= passed
    if source_record() != source_hashes or git("rev-parse", "HEAD") != head or git("status", "--porcelain=v1", "--untracked-files=normal") != status:
        raise RuntimeError("SOURCE_CHANGED")
    if verify_v1_contracts(root, head) != (v1_blobs, tested_contract_blobs):
        raise RuntimeError('V1_CONTRACT_CHANGED')
    print(json.dumps(dict(
        status="OFFLINE_PASS" if success else "OFFLINE_FAIL", head=head, clean=not status,
        profile=PROFILE, policy=POLICY, sources=source_hashes, synthetic=True,
        cd01="NARROW_EXCEPTION_SEMANTICS_SIMULATED", scanner="NOT_RUN",
        environment=dict(system=platform.system(), release=platform.release(), arch=platform.machine(),
                         python=platform.python_version(), pillow=Image.__version__,
                         sqlite=sqlite3.sqlite_version, directory_fsync=os.name == "posix",
                         codecs={key: features.version(key) for key in ("jpg", "zlib", "webp")}),
        suites=suites, frozen_v1_blobs=v1_blobs, tested_contract_blobs=tested_contract_blobs,
        catalog_additive_amendment=APPROVED_AMENDMENT, host_process_samples=metrics,
        not_proven=["container isolation", "codec diversity", "cgroup performance",
                    "PostgreSQL/target volume durability", "power loss", "production HTTP/cache",
                    "real photo rights and marking readability", "antivirus"],
    ), ensure_ascii=True, indent=2))
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
