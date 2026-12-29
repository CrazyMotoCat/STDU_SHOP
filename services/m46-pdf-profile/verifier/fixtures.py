"""Independent deterministic synthetic fixtures, never caller-provided PDF bytes."""

import hashlib
import zlib
from dataclasses import dataclass

TWO_PAGES = "pdf-text-1-two-pages-v1"
MAX_PAGES = "pdf-text-1-sixteen-pages-v1"
SHAPES = {TWO_PAGES: (2, 1), MAX_PAGES: (16, 2)}
EXPECTED = {
    TWO_PAGES: (
        967,
        "93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1",
    ),
    MAX_PAGES: (
        8351,
        "4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50",
    ),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class Member:
    object_id: int
    page: int
    offset: int
    raw: bytes
    decoded: bytes


@dataclass(frozen=True)
class Fixture:
    fixture_id: str
    source: bytes
    pages: int
    members: tuple[Member, ...]


def generate(fixture_id):
    """Regenerate the reviewed hosted fixture without importing its builder."""
    if type(fixture_id) is not str or fixture_id not in SHAPES:
        raise ValueError("UNKNOWN_FIXTURE")
    pages, width = SHAPES[fixture_id]
    page_ids = [4 + i * (1 + width) for i in range(pages)]
    kids = b" ".join(f"{p} 0 R".encode("ascii") for p in page_ids)
    bodies = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids ["
        + kids
        + b"] /Count "
        + str(pages).encode("ascii")
        + b" >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    members = {}
    for index, page_obj in enumerate(page_ids):
        contents = b" ".join(
            f"{page_obj + 1 + i} 0 R".encode("ascii") for i in range(width)
        )
        if width > 1:
            contents = b"[" + contents + b"]"
        bodies.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources "
            b"<< /Font << /F1 3 0 R >> >> /Contents " + contents + b" >>"
        )
        for idx in range(width):
            decoded = (
                f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td "
                f"(MX{index + 17}-{idx} | {index + idx + 1}.125 | pcs) Tj ET\n"
            ).encode("ascii")
            compressed = bool((index + idx) % 2)
            raw = zlib.compress(decoded) if compressed else decoded
            prefix = (
                b"<< /Length "
                + str(len(raw)).encode("ascii")
                + (b" /Filter /FlateDecode" if compressed else b"")
                + b" >>\nstream\n"
            )
            bodies.append(prefix + raw + b"\nendstream")
            members[len(bodies)] = (index + 1, len(prefix), raw, decoded)
    data = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    inventory = []
    for number, body in enumerate(bodies, 1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode("ascii"))
        if number in members:
            page, start, raw, decoded = members[number]
            inventory.append(Member(number, page, len(data) + start, raw, decoded))
        data.extend(body + b"\nendobj\n")
    xref = len(data)
    count = len(bodies) + 1
    data.extend(f"xref\n0 {count}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets:
        data.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    data.extend(
        f"trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode(
            "ascii"
        )
    )
    source = bytes(data)
    if (len(source), digest(source)) != EXPECTED[fixture_id]:
        raise ValueError("FIXTURE_VERSION_MISMATCH")
    return Fixture(fixture_id, source, pages, tuple(inventory))
