"""Private length-prefixed pipe frame; no paths, source text or diagnostics."""

import hashlib
import struct
from dataclasses import dataclass

MAGIC = b"PDFTEXT1\x00"
HEADER = struct.Struct("!9s32sHH")
ENTRY = struct.Struct("!HHIII32s32s")
MIB = 1024 * 1024
MAX_REPLY = HEADER.size + 32 * ENTRY.size + 2 * MIB


class Refused(Exception):
    """Report one fixed reason only."""


def must(ok, reason="INVALID_INVENTORY"):
    if not ok:
        raise Refused(reason)


def digest(x):
    return hashlib.sha256(x).digest()


@dataclass(frozen=True)
class Item:
    obj: int
    page: int
    start: int
    raw_length: int
    raw_digest: bytes
    decoded_digest: bytes
    decoded: bytes


def encode(data, pages, members):
    out = bytearray(HEADER.pack(MAGIC, digest(data), pages, len(members)))
    for m in members:
        out.extend(
            ENTRY.pack(
                m.number,
                m.page,
                m.start,
                len(m.raw),
                len(m.decoded),
                digest(m.raw),
                digest(m.decoded),
            )
        )
        out.extend(m.decoded)
    must(len(out) <= MAX_REPLY)
    return bytes(out)


def decode(data, frame):
    must(HEADER.size <= len(frame) <= MAX_REPLY)
    magic, original, pages, total = HEADER.unpack_from(frame)
    must(magic == MAGIC and original == digest(data))
    must(1 <= pages <= 16 and pages <= total <= min(32, 2 * pages))
    pos, last_obj, last_end, aggregate = HEADER.size, 0, 0, 0
    per_page = [0] * pages
    items = []
    for _ in range(total):
        must(pos + ENTRY.size <= len(frame))
        obj, page, start, raw_len, dec_len, raw_sha, dec_sha = ENTRY.unpack_from(
            frame, pos
        )
        pos += ENTRY.size
        must(last_obj < obj <= 256 and 1 <= page <= pages and start >= last_end)
        must(0 < raw_len <= 256 * 1024 and start + raw_len <= len(data))
        must(
            0 < dec_len <= min(256 * 1024, 20 * raw_len) and pos + dec_len <= len(frame)
        )
        aggregate += dec_len
        must(aggregate <= 2 * MIB)
        content = frame[pos : pos + dec_len]
        must(
            digest(data[start : start + raw_len]) == raw_sha
            and digest(content) == dec_sha
        )
        items.append(Item(obj, page, start, raw_len, raw_sha, dec_sha, content))
        pos += dec_len
        last_obj, last_end = obj, start + raw_len
        per_page[page - 1] += 1
    must(pos == len(frame) and all(1 <= n <= 2 for n in per_page))
    return pages, tuple(items)
