"""Credentialless independent upload recipes; verifier never receives these bytes."""

import base64
import hashlib
import json
import sys

# Same reviewed builder as genuine hosted PDF component proof. The separate
# verifier's independent generator is deliberately NOT imported here.
sys.path.insert(0, "/opt/m46/services/m46-pdf-profile/tests")
from fixture import file, objects


def digest(value):
    return hashlib.sha256(value).hexdigest()


def sample(page, idx):
    return (
        f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td "
        f"(MX{page + 17}-{idx} | {page + idx + 1}.125 | pcs) Tj ET\n"
    ).encode("ascii")


def fixture(fixture_id, pages, streams, size, sha):
    objs, wanted = objects(pages=pages, streams=streams, text=sample)
    source = file(objs)
    assert len(source) == size and digest(source) == sha
    manifest = []
    for ordinal, (obj, page, raw, decoded) in enumerate(wanted, 1):
        assert source.count(raw) == 1
        manifest.append(
            {
                "ordinal": ordinal,
                "object_id": obj,
                "page": page,
                "raw_offset": source.index(raw),
                "raw_size": len(raw),
                "raw_sha": digest(raw),
                "decoded_size": len(decoded),
                "decoded_sha": digest(decoded),
            }
        )
    assert len(manifest) == pages * streams
    return {
        "fixture_id": fixture_id,
        "size": size,
        "sha": sha,
        "pages": pages,
        "source_b64": base64.b64encode(source).decode("ascii"),
        "manifest": manifest,
    }


if __name__ == "__main__":
    assert len(sys.argv) == 1
    print(
        json.dumps(
            [
                fixture(
                    "pdf-text-1-two-pages-v1",
                    2,
                    1,
                    967,
                    "93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1",
                ),
                fixture(
                    "pdf-text-1-sixteen-pages-v1",
                    16,
                    2,
                    8351,
                    "4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50",
                ),
            ],
            separators=(",", ":"),
        )
    )
