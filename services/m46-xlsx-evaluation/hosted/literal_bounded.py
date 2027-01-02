"""Private, bounded, dual-child IPC for the three source-sealed occurrence observations."""

import json
import math
import os
import re
import selectors
import struct
import subprocess
import sys
import time
from pathlib import Path

import bounded
from bounded import Refused, _cpu, _limits, canonical, left, need, sha
from xlsx_fixtures import RECIPES, SEALED_DIGESTS, build_fixture, expected_manifest, expected_parts

CHILD = Path(__file__).resolve().with_name("literal_child.py")
MAX_HEADER = 64 * 1024
MAX_FRAME = 96 * 1024
# Source oracle for these exact immutable fixture generator byte layouts, NOT
# an XML reader or admission rule. Bind every context and compare the entire
# member against the generator before asking for any spans.
_CELL = re.compile(
    rb'<c r="([A-Z]{1,2}[1-9][0-9]{0,3})"(?: t="(inlineStr|s|n)")?>'
    rb"(?:<is><t>([^<>&]+)</t></is>|<v>([^<>&]+)</v>)</c>"
)
_SHARED = re.compile(rb"<si><t>([^<>&]+)</t></si>")


def _source_recipe(src, size, digest):
    need(
        type(src) is bytes
        and type(size) is int
        and len(src) == size
        and size in (4073, 2209, 2280)
        and type(digest) is str
        and len(digest) == 64
        and sha(src) == digest,
        "SOURCE_MISMATCH",
    )
    for name in RECIPES:
        if SEALED_DIGESTS[name] == (digest, size):
            need(src == build_fixture(name), "SOURCE_MISMATCH")
            return name
    raise Refused("SOURCE_MISMATCH")


def expected_occurrences(manifest, parts):
    """Derive exact source-byte windows *without either child lexer*.

    Only called with verified generator manifest and verified complete decoded
    bytes. Match each full cell including kind, repeat shared targets per use,
    and cross-check token and literal against its own source-declared cell.
    """
    lookup = {row["path"]: row for row in manifest["members"]}
    shared = lookup.get("xl/sharedStrings.xml")
    shared_text = [] if shared is None else list(_SHARED.finditer(parts[shared["index"]]))
    wanted = []
    total = 0
    for sheet in manifest["sheets"]:
        member = lookup[sheet["path"]]
        sheet_bytes = parts[member["index"]]
        cells = [c for row in sheet["rows"] for c in row["cells"]]
        matches = list(_CELL.finditer(sheet_bytes))
        need(len(matches) == len(cells))
        for match, cell in zip(matches, cells, strict=True):
            ref, typ, inline, _ = match.groups()
            kind = {None: "number", b"n": "number", b"inlineStr": "inline", b"s": "shared"}[typ]
            need(ref.decode("ascii") == cell["ref"] and kind == cell["kind"])
            need((inline is not None) == (kind == "inline"))
            t0, t1 = match.span(3 if kind == "inline" else 4)
            token = sheet_bytes[t0:t1]
            need(token == cell["raw"].encode("ascii") and match.start() < t0 < t1 < match.end())
            target = member
            a, b = t0, t1
            if kind == "shared":
                need(shared is not None and token.isdigit())
                idx = int(token)
                need(str(idx).encode("ascii") == token and idx < len(shared_text))
                target = shared
                a, b = shared_text[idx].span(1)
            data = parts[target["index"]]
            literal = data[a:b]
            need(0 <= a < b <= len(data) and literal == cell["value"].encode("ascii"))
            total += len(literal)
            need(len(wanted) < 32 and total <= 239)
            wanted.append(
                {
                    "ordinal": len(wanted) + 1,
                    "sheetId": sheet["sheetId"],
                    "sheetPath": member["path"],
                    "cell": cell["ref"],
                    "kind": kind,
                    "worksheetMemberIndex": member["index"],
                    "worksheetMemberSha256": member["decodedSha256"],
                    "cellStart": match.start(),
                    "cellEnd": match.end(),
                    "tokenStart": t0,
                    "tokenEnd": t1,
                    "literalMemberIndex": target["index"],
                    "literalMemberPath": target["path"],
                    "literalMemberSha256": target["decodedSha256"],
                    "literalStart": a,
                    "literalEnd": b,
                    "literalSize": b - a,
                    "literalSha256": sha(literal),
                }
            )
    control = manifest["originalSha256"] == SEALED_DIGESTS["av-control"][0]
    need(len(wanted) == 32 and total == (239 if control else 183))
    return wanted


def decode_literal(src, buf, recipe):
    """Validate all framed bytes, exact JSON types/order, source ranges and EOF."""
    need(type(buf) is bytes and 4 < len(buf) <= MAX_FRAME and recipe in RECIPES)
    size = int.from_bytes(buf[:4], "big")
    need(0 < size <= MAX_HEADER and 4 + size < len(buf))
    header = buf[4 : 4 + size]
    try:
        envelope = json.loads(header.decode("ascii"), object_pairs_hook=bounded._pairs)
        need(type(envelope) is dict and set(envelope) == {"manifest", "occurrences"})
        need(canonical(envelope) == header)
        manifest = envelope["manifest"]
        occurrences = envelope["occurrences"]
        need(type(occurrences) is list and len(occurrences) == 32)
        man_header = canonical(manifest)
    except (TypeError, ValueError, OverflowError, RecursionError):
        raise Refused("INVALID_INVENTORY") from None
    # The unchanged whole-member verifier binds physical ZIP structure, member
    # hashes/CRC, all decoded bodies, EOF. It does NOT prove cell boundaries.
    need(type(src) is bytes and len(src) in (4073, 2209, 2280))
    need(_source_recipe(src, len(src), sha(src)) == recipe, "SOURCE_MISMATCH")
    man, parts = bounded.decode(
        src, struct.pack("!I", len(man_header)) + man_header + buf[4 + size :]
    )
    oracle = expected_manifest(recipe)
    need(canonical(man) == canonical(oracle), "INVALID_INVENTORY")
    need(
        tuple((m["path"], b) for m, b in zip(man["members"], parts, strict=True))
        == expected_parts(recipe)
    )
    # Canonical JSON comparison distinguishes false, 0, 0.0, missing/added
    # fields etc. Even two children agreeing on the same shift must be refused.
    need(canonical(occurrences) == canonical(expected_occurrences(oracle, parts)))
    return man, parts, occurrences


def run_literal_child(kind, src, recipe, stop, cancelled, cpu):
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
        return decode_literal(src, bytes(out), recipe)
    finally:
        if p.poll() is None:
            p.kill()
        p.wait(timeout=2)
        for f in (p.stdin, p.stdout, p.stderr):
            f.close()


def inspect_literal_both(src, expected_size, expected_sha, stop, cancelled=None):
    """One absolute budget, two real isolated processes, and the source oracle."""
    left(stop, cancelled)
    stop = min(stop, time.monotonic() + 30)
    start = _cpu()
    recipe = _source_recipe(src, expected_size, expected_sha)
    a = run_literal_child("primary", src, recipe, stop, cancelled, 20)
    remaining = math.floor(20 - (_cpu() - start))
    need(remaining >= 1, "PARSER_RESOURCE_LIMIT")
    b = run_literal_child("independent", src, recipe, stop, cancelled, remaining)
    need(
        canonical(a[0]) == canonical(b[0]) and a[1] == b[1] and canonical(a[2]) == canonical(b[2]),
        "INDEPENDENT_DISAGREEMENT",
    )
    need(_cpu() - start <= 20, "PARSER_RESOURCE_LIMIT")
    left(stop, cancelled)
    return a
