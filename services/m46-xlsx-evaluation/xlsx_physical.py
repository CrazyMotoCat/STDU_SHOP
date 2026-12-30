"""Primary XLSX-TEXT-1 dry model. Never grants CLEAN, access or processing.

Use only inside the separately bounded non-networked child. This module does
no I/O and emits no diagnostics derived from the supplied data. Every offset is
in the exact original. The decoder does not use a ZIP directory library or
extract members to disk; XML is handled by the closed byte lexer in xlsx_grammar.
"""

from __future__ import annotations

import hashlib
import struct
import zlib
from datetime import date
from typing import TypedDict

from xlsx_grammar import Budget, ProfileRefusal, Sheet, part_kind, project, require

_MEMBER_MAX = 1_048_576
_TOTAL_MAX = 4_194_304
_LOCAL = struct.Struct("<4s5H3I2H")
_CENTRAL = struct.Struct("<4s6H3I5H2I")
_END = struct.Struct("<4s4H2IH")


class Member(TypedDict):
    index: int
    path: str
    localOffset: int
    dataOffset: int
    centralOffset: int
    method: int
    packedSize: int
    packedSha256: str
    crc32: str
    decodedSize: int
    decodedSha256: str
    mime: str
    role: str


class Observation(TypedDict):
    originalSize: int
    originalSha256: str
    members: list[Member]
    sheets: list[Sheet]


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _calendar(day: int, time: int) -> None:
    require((time >> 11) < 24 and ((time >> 5) & 63) < 60 and (time & 31) < 30)
    try:
        date(1980 + (day >> 9), (day >> 5) & 15, day & 31)
    except ValueError:
        raise ProfileRefusal() from None


def _decode(method: int, packed: bytes, size: int, crc: int) -> bytes:
    if method == 0:
        require(size == len(packed))
        out = packed
    else:
        require(method == 8)
        try:
            inflater = zlib.decompressobj(-15)
            # The proposed size, per-member and remaining aggregate ceilings
            # were checked before calling us. Never flush an unbounded stream.
            out = inflater.decompress(packed, max_length=size)
        except zlib.error:
            raise ProfileRefusal() from None
        require(inflater.eof and not inflater.unused_data and not inflater.unconsumed_tail)
    require(len(out) == size and zlib.crc32(out) == crc)
    return out


def _inventory(data: bytes, b: Budget) -> tuple[list[Member], dict[str, bytes]]:
    end = len(data) - _END.size
    require(end >= 0)
    sig, disk, first_disk, n_disk, count, cd_size, cd_start, comment = _END.unpack_from(data, end)
    require(
        sig == b"PK\x05\x06"
        and disk == first_disk == comment == 0
        and count == n_disk
        and 1 <= count <= 32
        and cd_start + cd_size == end
    )
    central = cd_start
    local = total_packed = total_decoded = 0
    members: list[Member] = []
    parts: dict[str, bytes] = {}
    for index in range(count):
        b.visit(2)  # Distinct local and central records for each member.
        require(central + _CENTRAL.size <= end)
        (
            sig,
            made,
            needed,
            flags,
            method,
            time,
            day,
            crc,
            packed_size,
            size,
            name_len,
            extra_len,
            comment_len,
            disk,
            internal,
            external,
            offset,
        ) = _CENTRAL.unpack_from(data, central)
        require(
            sig == b"PK\x01\x02"
            and made == needed == 20
            and flags == extra_len == comment_len == disk == internal == 0
            and external == 0x20
            and method in (0, 8)
            and 1 <= name_len <= 128
            and 1 <= size <= _MEMBER_MAX
            and 1 <= packed_size <= _MEMBER_MAX
            and size <= 32 * packed_size
            and local == offset
        )
        _calendar(day, time)
        name_pos = central + _CENTRAL.size
        central_next = name_pos + name_len
        require(central_next <= end)
        name = data[name_pos:central_next]
        require(name.isascii())
        path = name.decode("ascii")
        require(path not in parts)
        role, mime = part_kind(path)
        # Match every common header field before trusting any payload bounds.
        local_name = local + _LOCAL.size
        start = local_name + name_len
        stop = start + packed_size
        require(stop <= cd_start)
        require(
            _LOCAL.unpack_from(data, local)
            == (
                b"PK\x03\x04",
                needed,
                flags,
                method,
                time,
                day,
                crc,
                packed_size,
                size,
                name_len,
                0,
            )
            and data[local_name:start] == name
        )
        require(total_decoded + size <= _TOTAL_MAX)
        packed = data[start:stop]
        decoded = _decode(method, packed, size, crc)
        total_decoded += len(decoded)
        total_packed += len(packed)
        parts[path] = decoded
        members.append(
            Member(
                index=index,
                path=path,
                localOffset=local,
                dataOffset=start,
                centralOffset=central,
                method=method,
                packedSize=len(packed),
                packedSha256=_digest(packed),
                crc32=f"{crc:08x}",
                decodedSize=len(decoded),
                decodedSha256=_digest(decoded),
                mime=mime,
                role=role,
            )
        )
        local = stop
        central = central_next
    # Contrived directory records, gaps, unaccounted locals and prefixes are
    # not accepted even if all individually consumed members were readable.
    require(central == end and local == cd_start and total_decoded <= 32 * total_packed)
    return members, parts


def evaluate_with_members(original: bytes) -> tuple[Observation, tuple[bytes, ...]]:
    """Return observation plus exact XML bytes, only after complete validation."""
    require(type(original) is bytes and 1 <= len(original) <= _MEMBER_MAX)
    budget = Budget()
    members, parts = _inventory(original, budget)
    sheets = project(parts, budget)
    return Observation(
        originalSize=len(original), originalSha256=_digest(original), members=members, sheets=sheets
    ), tuple(parts.values())


def evaluate(original: bytes) -> Observation:
    """Return the exact physical and semantic observation (never permission)."""
    return evaluate_with_members(original)[0]
