"""Two independent bounded children and exact, limited private IPC. Never an authorization."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import resource
import selectors
import struct
import subprocess
import sys
import time
import zlib
from pathlib import Path

_BAD_MANIFEST = (TypeError, ValueError, OverflowError, RecursionError)
MIB = 1024**2
CHILD = Path(__file__).resolve().with_name("child.py")
MAX_MANIFEST = 16 * MIB
MAX_FRAME = 4 + MAX_MANIFEST + 4 * 13 + 4 * MIB


class Refused(ValueError):
    """Fixed safe code only (no source or scanner content)."""


def need(ok, reason="INVALID_INVENTORY"):
    if not ok:
        raise Refused(reason)


def left(stop, cancelled):
    if cancelled is not None and cancelled.is_set():
        raise Refused("CANCELLED")
    need(type(stop) in (float, int) and math.isfinite(stop), "DEADLINE_EXPIRED")
    delta = stop - time.monotonic()
    need(delta > 0, "DEADLINE_EXPIRED")
    return delta


def canonical(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def _pairs(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out)
        out[key] = value
    return out


def decode(src, buf):
    pos = 0

    def block(limit):
        nonlocal pos
        need(pos + 4 <= len(buf))
        n = struct.unpack_from("!I", buf, pos)[0]
        pos += 4
        need(0 < n <= limit and pos + n <= len(buf))
        out = buf[pos : pos + n]
        pos += n
        return out

    need(
        type(src) is bytes and type(buf) is bytes and 0 < len(src) <= MIB and len(buf) <= MAX_FRAME
    )
    raw = block(MAX_MANIFEST)
    try:
        man = json.loads(raw.decode("ascii"), object_pairs_hook=_pairs)
        need(canonical(man) == raw)
    except _BAD_MANIFEST:
        raise Refused("INVALID_INVENTORY") from None
    need(type(man) is dict and set(man) == {"originalSize", "originalSha256", "members", "sheets"})
    need(
        type(man["originalSize"]) is int
        and man["originalSize"] == len(src)
        and man["originalSha256"] == sha(src)
    )
    entries = man["members"]
    sheets = man["sheets"]
    need(
        type(entries) is list
        and type(sheets) is list
        and 1 <= len(sheets) <= 8
        and len(entries) in (4 + len(sheets), 5 + len(sheets))
    )
    paths = {
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
        *(f"xl/worksheets/sheet{i}.xml" for i in range(1, len(sheets) + 1)),
    }
    if len(entries) == 5 + len(sheets):
        paths.add("xl/sharedStrings.xml")
    end = len(src) - 22
    need(end > 0)
    sig, d1, d2, n1, n2, ncentral, central, comment = struct.unpack_from("<4s4H2IH", src, end)
    need(
        sig == b"PK\x05\x06"
        and d1 == d2 == comment == 0
        and n1 == n2 == len(entries)
        and ncentral + central == end
    )
    first_central = central
    cursor = total = packed_total = 0
    decoded = []
    for i, member in enumerate(entries):
        need(
            type(member) is dict
            and set(member)
            == {
                "index",
                "path",
                "method",
                "localOffset",
                "dataOffset",
                "centralOffset",
                "packedSize",
                "packedSha256",
                "crc32",
                "decodedSize",
                "decodedSha256",
                "mime",
                "role",
            }
        )
        need(
            all(
                type(member[k]) is int
                for k in (
                    "index",
                    "method",
                    "localOffset",
                    "dataOffset",
                    "centralOffset",
                    "packedSize",
                    "decodedSize",
                )
            )
        )
        path = member["path"]
        need(type(path) is str and path in paths)
        paths.remove(path)
        name = path.encode("ascii")
        if path == "[Content_Types].xml":
            role, mime = "content-types", "application/xml"
        elif path.endswith(".rels"):
            role, mime = (
                ("root-relationships" if path == "_rels/.rels" else "workbook-relationships"),
                "application/vnd.openxmlformats-package.relationships+xml",
            )
        elif path == "xl/workbook.xml":
            role, mime = (
                "workbook",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
            )
        elif path == "xl/sharedStrings.xml":
            role, mime = (
                "shared-strings",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
            )
        else:
            role, mime = (
                "worksheet",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
            )
        need((member["role"], member["mime"]) == (role, mime))
        pk, dec = member["packedSize"], member["decodedSize"]
        off = cursor + 30 + len(name)
        need(
            (member["index"], member["localOffset"], member["dataOffset"], member["centralOffset"])
            == (i, cursor, off, central)
            and member["method"] in (0, 8)
        )
        need(
            0 < pk <= MIB
            and 0 < dec <= min(32 * pk, MIB)
            and off + pk <= first_central
            and central + 46 + len(name) <= end
            and total + dec <= 4 * MIB
        )
        lh = struct.unpack_from("<4s5H3I2H", src, cursor)
        cd = struct.unpack_from("<4s6H3I5H2I", src, central)
        need(
            lh[0] == b"PK\x03\x04"
            and lh[1:4] == (20, 0, member["method"])
            and lh[7:] == (pk, dec, len(name), 0)
            and src[cursor + 30 : off] == name
        )
        need(
            cd[0] == b"PK\x01\x02"
            and cd[1] == 20
            and cd[2:12] == lh[1:]
            and cd[12:] == (0, 0, 0, 32, cursor)
            and src[central + 46 : central + 46 + len(name)] == name
        )
        part = block(MIB)
        pack = src[off : off + pk]
        need(
            len(part) == dec
            and member["packedSha256"] == sha(pack)
            and member["decodedSha256"] == sha(part)
            and zlib.crc32(part) == lh[6]
            and member["crc32"] == f"{lh[6]:08x}"
        )
        need(member["method"] != 0 or part == pack)
        cursor = off + pk
        central += 46 + len(name)
        total += dec
        packed_total += pk
        decoded.append(part)
    need(
        pos == len(buf)
        and cursor == first_central
        and central == end
        and total <= 32 * packed_total
        and not paths
    )
    return man, tuple(decoded)


def _hard(kind, bound):
    old = resource.getrlimit(kind)[1]
    new = bound if old == resource.RLIM_INFINITY else min(bound, old)
    resource.setrlimit(kind, (new, new))


def _limits(cpu):
    _hard(resource.RLIMIT_AS, 512 * MIB)
    _hard(resource.RLIMIT_CPU, cpu)
    _hard(resource.RLIMIT_FSIZE, 0)
    _hard(resource.RLIMIT_CORE, 0)


def _cpu():
    r = resource.getrusage(resource.RUSAGE_CHILDREN)
    return r.ru_utime + r.ru_stime + time.process_time()


def run_child(kind, src, stop, cancelled, cpu):
    need(kind in ("primary", "independent") and 1 <= cpu <= 20)
    left(stop, cancelled)
    p = subprocess.Popen(
        [sys.executable, "-I", "-S", "-B", str(CHILD), kind],
        cwd="/",
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        close_fds=True,
        start_new_session=True,
        env={"LANG": "C.UTF-8", "TZ": "UTC"},
        preexec_fn=lambda: _limits(cpu),
    )
    sent = 0
    out = bytearray()
    try:
        with selectors.DefaultSelector() as sel:
            for fd, ev in (
                (p.stdin, selectors.EVENT_WRITE),
                (p.stdout, selectors.EVENT_READ),
                (p.stderr, selectors.EVENT_READ),
            ):
                os.set_blocking(fd.fileno(), False)
                sel.register(fd, ev)
            while sel.get_map():
                for key, _ in sel.select(min(0.05, left(stop, cancelled))):
                    fd = key.fileobj
                    if fd is p.stdin:
                        try:
                            sent += os.write(fd.fileno(), src[sent : sent + 65536])
                        except BlockingIOError:
                            continue
                        except BrokenPipeError:
                            pass
                        else:
                            if sent < len(src):
                                continue
                        sel.unregister(fd)
                        fd.close()
                    else:
                        try:
                            data = os.read(fd.fileno(), 65536)
                        except BlockingIOError:
                            continue
                        if not data:
                            sel.unregister(fd)
                            fd.close()
                            continue
                        need(
                            fd is p.stdout and len(out) + len(data) <= MAX_FRAME,
                            "PARSER_RESOURCE_LIMIT",
                        )
                        out.extend(data)
        while p.poll() is None:
            try:
                p.wait(timeout=min(0.05, left(stop, cancelled)))
            except subprocess.TimeoutExpired:
                continue
        left(stop, cancelled)
        if p.returncode == 2:
            raise Refused("STRUCTURE_REFUSED")
        need(p.returncode == 0 and sent == len(src), "PARSER_UNAVAILABLE")
        return decode(src, bytes(out))
    finally:
        if p.poll() is None:
            p.kill()
        p.wait(timeout=2)
        for f in (p.stdin, p.stdout, p.stderr):
            f.close()


def inspect_both(src, expected_size, expected_sha, stop, cancelled=None):
    need(
        type(src) is bytes
        and type(expected_size) is int
        and 0 < len(src) == expected_size <= MIB
        and type(expected_sha) is str
        and re.fullmatch("[a-f0-9]{64}", expected_sha)
        and sha(src) == expected_sha,
        "SOURCE_MISMATCH",
    )
    left(stop, cancelled)
    stop = min(stop, time.monotonic() + 30)
    start = _cpu()
    a = run_child("primary", src, stop, cancelled, 20)
    remaining_cpu = math.floor(20 - (_cpu() - start))
    need(remaining_cpu >= 1, "PARSER_RESOURCE_LIMIT")
    b = run_child("independent", src, stop, cancelled, remaining_cpu)
    need(canonical(a[0]) == canonical(b[0]) and a[1] == b[1], "INDEPENDENT_DISAGREEMENT")
    left(stop, cancelled)
    need(_cpu() - start <= 20, "PARSER_RESOURCE_LIMIT")
    return a
