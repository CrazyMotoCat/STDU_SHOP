"""Independent, test-only XLSX-TEXT-1 model. This module grants no authority.

Trusted bootstrap must call preload_decoder() *before* entering the OS sandbox
and before reading input. Once sealed, evaluate_with_members() does no I/O.
Never import the other structural model or accept its entries as input here.
"""

from __future__ import annotations

import binascii
import codecs
import ctypes
import datetime
import hashlib
import io
import os
import pyexpat
import struct
import sys
import zipfile

from xlsx_second_xml import classify, project

MIB = 1 << 20
MAX_ORIGINAL = MIB
MAX_DECODED_TOTAL = 4 * MIB
DENIED = "XLSX_NOT_VERIFIED"
LIB = "/usr/lib/x86_64-linux-gnu/libdeflate.so.0"
LIB_SHA = "1f21f19cb8406b030cdf01b598ff399e084618e53164b56c813d8c2cd6e88aca"
EXPAT_SHA = "415e03f238b3bc12bc18d3e4ad556e7ddf5a31e8086010c6ebdaaf67d0def4c1"
ZIP_SHA = "6190320a1e64275b0b5d8f30eefa620ea6c95a3c2428f10a32140ae477efd32a"
_CENTRAL = struct.Struct("<4s6H3I5H2I")
_END = struct.Struct("<4s4H2IH")
_decoder = None


def _check(condition: bool) -> None:
    if not condition:
        raise ValueError(DENIED)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def preload_decoder() -> None:
    """Load exact trusted read-only dependencies. Never call with untrusted paths."""
    global _decoder
    if _decoder is not None:
        return
    try:
        _check(sys.version_info[:3] == (3, 12, 16))
        _check(pyexpat.EXPAT_VERSION == "expat_2.9.0")
        for path, digest in (
            (LIB, LIB_SHA),
            (pyexpat.__file__, EXPAT_SHA),
            (zipfile.__file__, ZIP_SHA),
        ):
            with open(path, "rb") as file:
                _check(hashlib.file_digest(file, "sha256").hexdigest() == digest)
        # ZipFile otherwise lazily imports the codec when reading a member name.
        codecs.lookup("cp437")
        codecs.lookup("ascii")
        codecs.lookup("utf-8")
        api = ctypes.CDLL(LIB, mode=os.RTLD_LOCAL | os.RTLD_NOW)
        api.libdeflate_alloc_decompressor.argtypes = []
        api.libdeflate_alloc_decompressor.restype = ctypes.c_void_p
        api.libdeflate_free_decompressor.argtypes = [ctypes.c_void_p]
        api.libdeflate_free_decompressor.restype = None
        api.libdeflate_deflate_decompress_ex.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_size_t,
            ctypes.c_void_p,
            ctypes.c_size_t,
            ctypes.POINTER(ctypes.c_size_t),
            ctypes.POINTER(ctypes.c_size_t),
        ]
        api.libdeflate_deflate_decompress_ex.restype = ctypes.c_int
        # Prime hash and Expat initialization before entering the syscall filter.
        _sha(b"")
        pyexpat.ParserCreate(namespace_separator="|").Parse(b"<bootstrap/>", True)
        _decoder = api
    except Exception:
        raise ValueError("XLSX_VERIFIER_DEPENDENCY") from None


def _inflate(handle: int, packed: bytes, expected: int) -> bytes:
    # Capacity, ratio and aggregate budget were checked before this allocation.
    output = ctypes.create_string_buffer(expected)
    consumed = ctypes.c_size_t()
    produced = ctypes.c_size_t()
    result = _decoder.libdeflate_deflate_decompress_ex(
        handle,
        packed,
        len(packed),
        output,
        expected,
        ctypes.byref(consumed),
        ctypes.byref(produced),
    )
    _check(result == 0 and consumed.value == len(packed) and produced.value == expected)
    return output.raw


def _members(original: bytes, handle: int) -> tuple[list[dict], tuple[bytes, ...]]:
    _check(type(original) is bytes and 22 < len(original) <= MAX_ORIGINAL)
    eocd = len(original) - _END.size
    sig, disk, disk_cd, disk_count, count, cd_length, start_dir, comment = _END.unpack_from(
        original, eocd
    )
    _check(sig == b"PK\x05\x06" and disk == disk_cd == comment == 0)
    _check(disk_count == count and 5 <= count <= 13)
    # Bound stdlib directory parsing before it allocates ZipInfo objects.
    _check(46 * count < cd_length <= (46 + 128) * count)
    _check(start_dir > 0 and start_dir + cd_length == eocd)

    records = []
    spans = set()
    offset = start_dir
    for _ in range(count):
        _check(offset + _CENTRAL.size <= eocd)
        (
            sig,
            created,
            needed,
            flags,
            method,
            tm,
            date,
            crc,
            packed,
            unpacked,
            name_len,
            extra_len,
            comment_len,
            disk_number,
            internal,
            external,
            local,
        ) = _CENTRAL.unpack_from(original, offset)
        _check(sig == b"PK\x01\x02" and created == needed == 20)
        _check(flags == extra_len == comment_len == disk_number == internal == 0)
        _check(external == 0x20 and method in (0, 8))
        _check(1 <= name_len <= 128 and offset + 46 + name_len <= eocd)
        name = original[offset + 46 : offset + 46 + name_len].decode("ascii")
        role, mime = classify(name)
        _check(name not in spans)
        spans.add(name)
        _check(0 < packed <= MIB and 0 < unpacked <= min(MIB, packed * 32))
        if method == 0:
            _check(packed == unpacked)
        # The ZIP counters alone permit hour=31, second=62, or invalid leap days.
        stamp = (
            (date >> 9) + 1980,
            (date >> 5) & 15,
            date & 31,
            tm >> 11,
            (tm >> 5) & 63,
            (tm & 31) * 2,
        )
        datetime.datetime(*stamp)
        records.append((name, role, mime, method, crc, packed, unpacked, local, offset, stamp))
        offset += 46 + name_len
    _check(offset == eocd)
    declared = sum(item[6] for item in records)
    _check(declared <= MAX_DECODED_TOTAL and declared <= 32 * sum(item[5] for item in records))

    entries = []
    parts = []
    next_local = 0
    decoded_total = 0
    # Compare independently parsed stdlib directory to every raw record;
    # reconstruct the *entire* exact local header from validated ZipInfo.
    # No normalizing or recovering an unindexed local span, suffix, or gap.
    with zipfile.ZipFile(io.BytesIO(original), mode="r", allowZip64=False) as archive:
        infos = archive.infolist()
        _check(archive.start_dir == start_dir and not archive.comment and len(infos) == count)
        for index, (info, raw) in enumerate(zip(infos, records, strict=True)):
            name, role, mime, method, crc, n, length, local, central, stamp = raw
            _check(info.filename == info.orig_filename == name)
            _check(info.create_system == info.reserved == info.volume == info.flag_bits == 0)
            _check(info.create_version == info.extract_version == 20)
            _check(not info.extra and not info.comment and info.internal_attr == 0)
            _check(info.external_attr == 0x20 and info.compress_type == method)
            _check(info.CRC == crc and info.file_size == length and info.compress_size == n)
            _check(info.header_offset == local == next_local and info.date_time == stamp)
            header = info.FileHeader(zip64=False)
            data_offset = local + len(header)
            end = data_offset + n
            _check(end <= start_dir and original[local:data_offset] == header)
            packed_data = original[data_offset:end]
            # Do NOT use ZipExtFile.read() for DEFLATE. Its eof convention cannot
            # establish consumption of the complete physical compressed span.
            payload = packed_data if method == 0 else _inflate(handle, packed_data, length)
            _check(len(payload) == length and (binascii.crc32(payload) & 0xFFFFFFFF) == crc)
            decoded_total += len(payload)
            parts.append(payload)
            entries.append(
                {
                    "index": index,
                    "path": name,
                    "localOffset": local,
                    "dataOffset": data_offset,
                    "centralOffset": central,
                    "method": method,
                    "packedSize": n,
                    "packedSha256": _sha(packed_data),
                    "crc32": f"{crc:08x}",
                    "decodedSize": length,
                    "decodedSha256": _sha(payload),
                    "mime": mime,
                    "role": role,
                }
            )
            next_local = end
    _check(next_local == start_dir and decoded_total == declared)
    return entries, tuple(parts)


def evaluate_with_members(original: bytes) -> tuple[dict, tuple[bytes, ...]]:
    """Only callable after trusted bootstrap. Return observations, never a grant."""
    try:
        _check(_decoder is not None and type(original) is bytes)
        _check(0 < len(original) <= MAX_ORIGINAL)
        handle = _decoder.libdeflate_alloc_decompressor()
        _check(bool(handle))
        try:
            entries, parts = _members(original, handle)
        finally:
            _decoder.libdeflate_free_decompressor(handle)
        sheets = project(entries, parts)
        return {
            "originalSize": len(original),
            "originalSha256": _sha(original),
            "members": entries,
            "sheets": sheets,
        }, parts
    except Exception:
        # Never return partially decoded output, package paths, or raw diagnostics.
        raise ValueError(DENIED) from None


def evaluate(original: bytes) -> dict:
    return evaluate_with_members(original)[0]
