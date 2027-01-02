"""Independent physical literal observations for three sealed synthetic originals only.

Trusted bootstrap preloads the existing xlsx_second decoder before OS isolation.
Afterwards this module works solely on bounded in-memory bytes. An occurrence
identifies exact byte ranges; it does not confer any processing authority.
"""

from __future__ import annotations

import hashlib
import pyexpat
import re
from typing import NamedTuple

import xlsx_second

_DENIED = "XLSX_LITERAL_NOT_VERIFIED"
_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main|"
_SHARED = "xl/sharedStrings.xml"
# Size, original digest, member count, sum of literal lengths (repeated uses included).
_SEALS = (
    (4073, "960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d", 6, 183),
    (2209, "6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258", 7, 183),
    (2280, "e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f", 7, 239),
)
_LEAVES = {"inline": "t", "number": "v", "shared": "v"}
_CLOSE = re.compile(rb"</([A-Za-z]+)[ \t\r\n]*>")


def _require(condition: object) -> None:
    if not condition:
        raise ValueError(_DENIED)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class _CellSpan(NamedTuple):
    row: str
    ref: str
    kind: str
    start: int
    end: int
    token: tuple[int, int]


def _spans(raw: bytes, *, shared: bool) -> tuple[list[_CellSpan], list[tuple[int, int]]]:
    """Use Expat's event byte index on the exact member, not XML reserialization."""
    _require(type(raw) is bytes and 0 < len(raw) <= 4096)
    parser = pyexpat.ParserCreate(namespace_separator="|")
    stack: list[tuple[str, int, int]] = []
    cells: list[_CellSpan] = []
    table: list[tuple[int, int]] = []
    row = ref = kind = ""
    token: tuple[int, int] | None = None
    elements = 0

    def start(expanded: str, attrs: dict[str, str]) -> None:
        nonlocal elements, row, ref, kind
        elements += 1
        _require(elements <= 256 and len(stack) < 8 and expanded.startswith(_NS))
        name = expanded[len(_NS) :]
        at = parser.CurrentByteIndex
        _require(raw[at : at + 1] == b"<")
        gt = raw.find(b">", at + 1)
        # The base independent model verified the closed XML grammar. Only its
        # sealed inputs are processed here, none with a quoted '>' or empty tag.
        _require(gt > at and raw[gt - 1 : gt] != b"/")
        parent = stack[-1][0] if stack else ""
        if shared:
            _require((parent, name) in {("", "sst"), ("sst", "si"), ("si", "t")})
        elif name == "row":
            _require(parent == "sheetData" and not row)
            row = attrs["r"]
        elif name == "c":
            _require(parent == "row" and row and not ref and token is None)
            ref = attrs["r"]
            kind = {None: "number", "n": "number", "s": "shared", "inlineStr": "inline"}.get(
                attrs.get("t"), ""
            )
            _require(ref and kind)
        elif name == "is":
            _require(parent == "c" and kind == "inline")
        elif name in {"v", "t"}:
            _require(ref and token is None and _LEAVES[kind] == name)
            _require(parent == ("is" if kind == "inline" else "c"))
        else:
            _require((parent, name) in {("", "worksheet"), ("worksheet", "sheetData")})
        stack.append((name, at, gt + 1))

    def end(expanded: str) -> None:
        nonlocal row, ref, kind, token
        name, start_at, content_at = stack.pop()
        end_at = parser.CurrentByteIndex
        _require(expanded == _NS + name and end_at >= content_at)
        close = _CLOSE.match(raw, end_at)
        _require(close is not None and close[1] == name.encode("ascii"))
        if name in {"t", "v"}:
            _require(0 < end_at - content_at <= 239)
            if shared:
                _require(name == "t" and len(table) < 32)
                table.append((content_at, end_at))
            else:
                _require(token is None)
                token = (content_at, end_at)
        elif name == "c":
            _require(ref and token is not None and len(cells) < 32)
            cells.append(_CellSpan(row, ref, kind, start_at, close.end(), token))
            ref = kind = ""
            token = None
        elif name == "row":
            _require(row and not ref)
            row = ""

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    try:
        parser.Parse(raw, True)
    finally:
        parser.StartElementHandler = None
        parser.EndElementHandler = None
    _require(not stack and not row and not ref and token is None)
    return cells, table


def _occurrences(
    manifest: dict, parts: tuple[bytes, ...], count: int, expected_octets: int
) -> list:
    members = manifest["members"]
    _require(len(members) == len(parts) == count and count in {6, 7})
    by_path = {}
    for index, (member, part) in enumerate(zip(members, parts, strict=True)):
        path = member["path"]
        _require(type(part) is bytes and path not in by_path and member["index"] == index)
        _require(len(part) == member["decodedSize"] and _sha(part) == member["decodedSha256"])
        by_path[path] = index
    shared_index = by_path.get(_SHARED)
    table = []
    if shared_index is not None:
        _, table = _spans(parts[shared_index], shared=True)
        _require(len(table) == 2)
    result = []
    row_count = octets = 0
    sheets = manifest["sheets"]
    _require(len(sheets) == 2)
    for sid, sheet in enumerate(sheets, 1):
        path = sheet["path"]
        _require(sheet["sheetId"] == sid and path == f"xl/worksheets/sheet{sid}.xml")
        index = by_path[path]
        source = parts[index]
        spans, _ = _spans(source, shared=False)
        row_count += len(sheet["rows"])
        cells = [(str(row["row"]), cell) for row in sheet["rows"] for cell in row["cells"]]
        for (row, cell), pos in zip(cells, spans, strict=True):
            _require((pos.row, pos.ref, pos.kind) == (row, cell["ref"], cell["kind"]))
            ts, te = pos.token
            value = source[ts:te]
            _require(pos.start < ts < te < pos.end <= len(source))
            _require(value == cell["raw"].encode("ascii"))
            lo, hi = pos.token
            target = index
            if pos.kind == "shared":
                _require(shared_index is not None and value in (b"0", b"1"))
                lo, hi = table[int(value)]
                target = shared_index
            literal = parts[target][lo:hi]
            _require(literal and literal == cell["value"].encode("ascii"))
            octets += len(literal)
            _require(len(result) < 32 and octets <= 239)
            result.append(
                {
                    "ordinal": len(result) + 1,
                    "sheetId": sid,
                    "sheetPath": path,
                    "cell": pos.ref,
                    "kind": pos.kind,
                    "worksheetMemberIndex": index,
                    "worksheetMemberSha256": members[index]["decodedSha256"],
                    "cellStart": pos.start,
                    "cellEnd": pos.end,
                    "tokenStart": ts,
                    "tokenEnd": te,
                    "literalMemberIndex": target,
                    "literalMemberPath": members[target]["path"],
                    "literalMemberSha256": members[target]["decodedSha256"],
                    "literalStart": lo,
                    "literalEnd": hi,
                    "literalSize": hi - lo,
                    "literalSha256": _sha(literal),
                }
            )
    _require(row_count == 8 and len(result) == 32 and octets == expected_octets)
    return result


def evaluate_literal_with_members(original: bytes) -> tuple[dict, tuple[bytes, ...]]:
    """Return the bounded private structural observation plus occurrence metadata."""
    try:
        _require(type(original) is bytes and len(original) in (4073, 2209, 2280))
        digest = _sha(original)
        size, _, count, octets = next(row for row in _SEALS if row[:2] == (len(original), digest))
        manifest, parts = xlsx_second.evaluate_with_members(original)
        _require(manifest["originalSize"] == size and manifest["originalSha256"] == digest)
        return {**manifest, "occurrences": _occurrences(manifest, parts, count, octets)}, parts
    except Exception:
        raise ValueError(_DENIED) from None


def literal_occurrences(original: bytes) -> list[dict]:
    """Return observations only, without raw bytes, cell values or an authority field."""
    return evaluate_literal_with_members(original)[0]["occurrences"]
