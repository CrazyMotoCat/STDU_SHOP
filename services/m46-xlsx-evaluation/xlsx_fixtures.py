"""Fixed XLSX-TEXT-1 test recipes and a source-side oracle. Not a file reader.

The entry points take only the three recipe names below. No user-supplied
workbooks, scanner, filesystem, grant, matching decision or business approval.
The expected graph, cells and member inventory come from the source recipes,
not from either of the models whose results are compared with this oracle.
"""

from __future__ import annotations

import hashlib
import io
import zipfile
import zlib
from typing import NamedTuple

RECIPES = ("e2e07-store", "e2e07-deflate", "av-control")
AV_CONTROL_MEMBER = "xl/worksheets/sheet2.xml"
AV_CONTROL_CELL = "E20"
# Official harmless, non-executable AV test string. The control worksheet
# contains the literal as an ordinary ASCII text cell; no transforms.
AV_CONTROL = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
SEALED_DIGESTS: dict[str, tuple[str, int]] = {
    "e2e07-store": ("960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d", 4073),
    "e2e07-deflate": ("6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258", 2209),
    "av-control": ("e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f", 2280),
}

_BASE = "http://schemas.openxmlformats.org/"
_BOOK_NS = _BASE + "spreadsheetml/2006/main"
_PKG_REL_NS = _BASE + "package/2006/relationships"
_DOC_REL_NS = _BASE + "officeDocument/2006/relationships"
_CT_NS = _BASE + "package/2006/content-types"
_CT = "[Content_Types].xml"
_ROOT = "_rels/.rels"
_WB = "xl/workbook.xml"
_WREL = "xl/_rels/workbook.xml.rels"
_S1 = "xl/worksheets/sheet1.xml"
_S2 = AV_CONTROL_MEMBER
_SS = "xl/sharedStrings.xml"
_REL_MIME = "application/vnd.openxmlformats-package.relationships+xml"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
_ROLES = {
    _CT: ("content-types", "application/xml"),
    _ROOT: ("root-relationships", _REL_MIME),
    _WB: ("workbook", _MIME + "sheet.main+xml"),
    _WREL: ("workbook-relationships", _REL_MIME),
    _S1: ("worksheet", _MIME + "worksheet+xml"),
    _S2: ("worksheet", _MIME + "worksheet+xml"),
    _SS: ("shared-strings", _MIME + "sharedStrings+xml"),
}
_HEADER = ("name", "sku", "unit", "quantity", "notes")
# Explicit source order; never generate continuous rows from the sparse coordinates.
_PANEL_A = (
    (1, _HEADER),
    (4, ("Section: Panel A",)),
    (6, ("Relay", "00017", "pcs", "1.125", "fit")),
)
_PANEL_B = (
    (2, _HEADER),
    (7, ("Section: Panel B",)),
    (9, ("Relay", "00017", "pcs", "2.25", "fit")),
    (13, ("Unknown", "NOT-FOUND", "pcs", "1", "manual check")),
    (20, ("Ambiguous", "AMB-1", "pcs", "1", "manual check")),
)
_SST = ("00017", "pcs")  # two SKU references and four unit references


class _Cell(NamedTuple):
    ref: str
    kind: str
    raw: str
    value: str


class _Row(NamedTuple):
    row: int
    cells: tuple[_Cell, ...]


class _Sheet(NamedTuple):
    name: str
    path: str
    rows: tuple[_Row, ...]


def _check(recipe: str) -> None:
    if type(recipe) is not str or recipe not in RECIPES:
        raise ValueError("UNKNOWN_FIXTURE")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sheets(recipe: str) -> tuple[_Sheet, ...]:
    """Declarative expected physical cell values: no XML, ZIP or office reader."""
    _check(recipe)
    out = []
    for name, path, source_rows in (("Panel A", _S1, _PANEL_A), ("Panel B", _S2, _PANEL_B)):
        rows = []
        for number, values in source_rows:
            cells = []
            for column, value in zip("ABCDE", values, strict=False):
                ref = f"{column}{number}"
                if recipe == "av-control" and path == AV_CONTROL_MEMBER and ref == AV_CONTROL_CELL:
                    value = AV_CONTROL
                if column == "D" and values != _HEADER:
                    kind, raw = "number", value
                elif recipe != "e2e07-store" and value in _SST:
                    kind, raw = "shared", str(_SST.index(value))
                else:
                    kind, raw = "inline", value
                cells.append(_Cell(ref, kind, raw, value))
            rows.append(_Row(number, tuple(cells)))
        out.append(_Sheet(name, path, tuple(rows)))
    return tuple(out)


def _xml_sheet(sheet: _Sheet) -> str:
    result = [f'<worksheet xmlns="{_BOOK_NS}"><sheetData>']
    for row in sheet.rows:
        result.append(f'<row r="{row.row}">')
        for ref, kind, raw, _ in row.cells:
            if kind == "shared":
                result.append(f'<c r="{ref}" t="s"><v>{raw}</v></c>')
            elif kind == "number":
                # Both allowed number forms occur; neither authorizes conversion to float.
                typ = ' t="n"' if sheet.name == "Panel A" else ""
                result.append(f'<c r="{ref}"{typ}><v>{raw}</v></c>')
            else:
                result.append(f'<c r="{ref}" t="inlineStr"><is><t>{raw}</t></is></c>')
        result.append("</row>")
    return "".join(result) + "</sheetData></worksheet>"


def expected_parts(recipe: str) -> tuple[tuple[str, bytes], ...]:
    """Exact decoded bytes for every entry, in local/central physical order."""
    sheets = _sheets(recipe)
    shared = recipe != "e2e07-store"
    overrides = [_WB, _S1, _S2] + ([_SS] if shared else [])
    overrides_xml = "".join(
        f'<Override PartName="/{part}" ContentType="{_ROLES[part][1]}"/>' for part in overrides
    )
    rels_xml = "".join(
        f'<Relationship Id="rId{i}" Type="{_DOC_REL_NS}/worksheet" '
        f'Target="worksheets/sheet{i}.xml"/>'
        for i in (1, 2)
    )
    if shared:
        rels_xml += (
            f'<Relationship Id="rId3" Type="{_DOC_REL_NS}/sharedStrings" '
            'Target="sharedStrings.xml"/>'
        )
    parts = [
        (
            _CT,
            f'<Types xmlns="{_CT_NS}"><Default Extension="rels" ContentType="{_REL_MIME}"/>'
            f"{overrides_xml}</Types>",
        ),
        (
            _ROOT,
            f'<Relationships xmlns="{_PKG_REL_NS}"><Relationship Id="rId1" '
            f'Type="{_DOC_REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        ),
        (
            _WB,
            f'<workbook xmlns="{_BOOK_NS}" xmlns:r="{_DOC_REL_NS}"><sheets>'
            '<sheet name="Panel A" sheetId="1" r:id="rId1"/>'
            '<sheet name="Panel B" sheetId="2" r:id="rId2"/></sheets></workbook>',
        ),
        (_WREL, f'<Relationships xmlns="{_PKG_REL_NS}">{rels_xml}</Relationships>'),
        *((s.path, _xml_sheet(s)) for s in sheets),
    ]
    if shared:
        parts.append(
            (
                _SS,
                f'<sst xmlns="{_BOOK_NS}" count="6" uniqueCount="2">'
                "<si><t>00017</t></si><si><t>pcs</t></si></sst>",
            )
        )
    return tuple((name, data.encode("ascii")) for name, data in parts)


def _write_archive(parts: tuple[tuple[str, bytes], ...], method: int) -> bytes:
    """Archive writer for synthetic tests only, always in memory; no read path."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", allowZip64=False) as archive:
        for name, data in parts:
            info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.create_system = 0
            info.create_version = 20
            info.extract_version = 20
            info.external_attr = 0x20
            archive.writestr(info, data, compress_type=method, compresslevel=6)
    return buffer.getvalue()


def _method(recipe: str) -> int:
    return zipfile.ZIP_STORED if recipe == "e2e07-store" else zipfile.ZIP_DEFLATED


def build_fixture(recipe: str) -> bytes:
    """Produce only an exact sealed test original; never repair or parse inputs."""
    source = _write_archive(expected_parts(recipe), _method(recipe))
    if (_sha(source), len(source)) != SEALED_DIGESTS[recipe]:
        raise ValueError("FIXTURE_VERSION_MISMATCH")
    return source


def _packed(decoded: bytes, method: int) -> bytes:
    if method == zipfile.ZIP_STORED:
        return decoded
    stream = zlib.compressobj(6, zlib.DEFLATED, -15)
    return stream.compress(decoded) + stream.flush()


def expected_manifest(recipe: str) -> dict[str, object]:
    """Source-side oracle; derive spans by layout, never by reading a ZIP header.

    Raw/original identities are seals. Cell inventory is known before any
    archive is built. No import of either parser, and no observation of a
    scanner response. This helper cannot mint or authorize anything.
    """
    parts = expected_parts(recipe)
    method = _method(recipe)
    # Exact ZIP32 record lengths, no descriptors, comments, extras or padding.
    packed = [_packed(data, method) for _, data in parts]
    directory = sum(30 + len(name) + len(raw) for (name, _), raw in zip(parts, packed, strict=True))
    local, central = 0, directory
    members = []
    for index, ((path, decoded), raw) in enumerate(zip(parts, packed, strict=True)):
        role, mime = _ROLES[path]
        data_offset = local + 30 + len(path)
        members.append(
            {
                "index": index,
                "path": path,
                "localOffset": local,
                "dataOffset": data_offset,
                "centralOffset": central,
                "method": method,
                "packedSize": len(raw),
                "packedSha256": _sha(raw),
                "crc32": f"{zlib.crc32(decoded):08x}",
                "decodedSize": len(decoded),
                "decodedSha256": _sha(decoded),
                "mime": mime,
                "role": role,
            }
        )
        local = data_offset + len(raw)
        central += 46 + len(path)
    sha, size = SEALED_DIGESTS[recipe]
    if central + 22 != size:
        raise ValueError("FIXTURE_INVENTORY_MISMATCH")
    return {
        "originalSize": size,
        "originalSha256": sha,
        "members": members,
        "sheets": [
            {
                "name": sheet.name,
                "sheetId": sid,
                "path": sheet.path,
                "rows": [
                    {"row": row.row, "cells": [cell._asdict() for cell in row.cells]}
                    for row in sheet.rows
                ],
            }
            for sid, sheet in enumerate(_sheets(recipe), 1)
        ],
    }
