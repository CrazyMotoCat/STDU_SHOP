"""Small deterministic, synthetic, classic PDF 1.4 fixture builder."""

import zlib

HEADER = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
BASE = b"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td (MX17 | 1.125 | pcs) Tj ET\n"


def file(objects, *, trailer=None):
    data = bytearray(HEADER)
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(f"{i} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = len(data)
    data.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for start in offsets:
        data.extend(f"{start:010d} 00000 n \n".encode())
    tr = (
        trailer
        if trailer is not None
        else f"<< /Size {len(objects) + 1} /Root 1 0 R >>".encode()
    )
    data.extend(b"trailer\n" + tr + f"\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(data)


def objects(pages=2, streams=1, *, text=BASE, compressed=False):
    kids = []
    out = [None, None, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    entries = []
    for page in range(pages):
        p = len(out) + 1
        kids.append(f"{p} 0 R".encode())
        refs = [f"{p + 1 + i} 0 R".encode() for i in range(streams)]
        contents = refs[0] if streams == 1 else b"[" + b" ".join(refs) + b"]"
        out.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources "
            b"<< /Font << /F1 3 0 R >> >> /Contents " + contents + b" >>"
        )
        for idx in range(streams):
            payload = text if isinstance(text, bytes) else text(page, idx)
            use_flate = compressed or bool((page + idx) % 2)
            raw = zlib.compress(payload) if use_flate else payload
            fields = b" /Filter /FlateDecode" if use_flate else b""
            out.append(
                b"<< /Length "
                + str(len(raw)).encode()
                + fields
                + b" >>\nstream\n"
                + raw
                + b"\nendstream"
            )
            entries.append((len(out), page + 1, raw, payload))
    out[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
    out[1] = (
        b"<< /Type /Pages /Kids ["
        + b" ".join(kids)
        + b"] /Count "
        + str(pages).encode()
        + b" >>"
    )
    return out, entries
