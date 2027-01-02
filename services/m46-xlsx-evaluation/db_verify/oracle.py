"""Source-derived metadata only. Never read an original or invoke either decoder."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PACKAGE / "hosted"), str(PACKAGE)]

from literal_bounded import expected_occurrences  # noqa: E402
from xlsx_fixtures import (  # noqa: E402
    RECIPES,
    SEALED_DIGESTS,
    build_fixture,
    expected_manifest,
    expected_parts,
)

# Pinned independent source-oracle vectors. Digests cover manifest with lexical
# values, projection, physical occurrence inventory, and physical members.
_VECTORS = {
    "e2e07-store": (
        "488aecfe1ac3cb8e639de51a90b8b9a5e3eeb8591b81f6b7f779411b5d221f2d",
        "595cd4c98436b69d175ad1849c80ca7fc080689fa63b0915fb3c0786c884d309",
        "72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5",
        "49395d71f336428ca9dff0f4f75792723fc0a2ae4178af49e3187b33b486a7df",
    ),
    "e2e07-deflate": (
        "0c50307c85c8cbf2c6cb4b568830790deda04bab79939ae78dc1b28db80c9af2",
        "dac04ef30127b686e09703bc6865cac161de7db39db54c1134beff19a37e7640",
        "d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6",
        "0e75ec040bf6371e313dab765ce26d4aa5c3d6a6ce037d8773d90b9599bf7371",
    ),
    "av-control": (
        "e0f8fcd6992406e8bf04533175fd9c3426b01a966c6c15e13d73e88c88f7eae2",
        "4357a0f4eafacdded81d081fcc7c7168115e90db0b6816bee9fa44b3bbdcd543",
        "4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6",
        "82662acfeee9e664f4bfe7eceacfc1cea8b2205e9f6b882b0f5868bd65dc7e81",
    ),
}


def canonical(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def sha(value):
    return hashlib.sha256(value).hexdigest()


def seed(recipe):
    if type(recipe) is not str or recipe not in RECIPES:
        raise ValueError("SOURCE_SEAL_REQUIRED")
    expected_sha, size = SEALED_DIGESTS[recipe]
    sealed = build_fixture(recipe)
    manifest = expected_manifest(recipe)
    parts = expected_parts(recipe)
    members = manifest["members"]
    occ = expected_occurrences(manifest, tuple(data for _, data in parts))
    dg = tuple(sha(canonical(value)) for value in (manifest, manifest["sheets"], occ, members))
    literal_bytes = sum(o["literalSize"] for o in occ)
    if (
        (sha(sealed), len(sealed)) != (expected_sha, size)
        or dg != _VECTORS[recipe]
        or len(members) != (6 if recipe == "e2e07-store" else 7)
        or len(occ) != 32
        or literal_bytes != (239 if recipe == "av-control" else 183)
    ):
        raise ValueError("SOURCE_ORACLE_MISMATCH")
    return {
        "fixtureId": recipe,
        "originalSha256": expected_sha,
        "originalSize": size,
        "manifestSha256": dg[0],
        "projectionSha256": dg[1],
        "occurrenceInventorySha256": dg[2],
        "literalBytes": literal_bytes,
        "members": members,
        "occurrences": occ,
    }


def all_seeds():
    return [seed(recipe) for recipe in RECIPES]


if __name__ == "__main__":
    try:
        if len(sys.argv) != 1:
            raise ValueError("SOURCE_SEAL_REQUIRED")
        sys.stdout.buffer.write(canonical(all_seeds()) + b"\n")
    except Exception:
        raise SystemExit("Source oracle refused.") from None
