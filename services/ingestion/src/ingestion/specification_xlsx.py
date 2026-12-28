"""Bounded, in-memory reader of the XML-only Office 2006 spreadsheet subset.

This offline candidate reader is not file admission. No formula, style, macro,
relationship, ZIP member, URL or XML entity is ever executed or opened on disk.
Complex/unsupported packages require manual review; no partial success on error.
"""

import io
import re
import struct
import zlib
from dataclasses import dataclass
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile, ZipInfo

from .specification_extraction_types import (
    MAX_ARCHIVE_EXPANDED_BYTES,
    MAX_ARCHIVE_EXPANSION_RATIO,
    MAX_ARCHIVE_MEMBER_BYTES,
    MAX_ARCHIVE_MEMBERS,
    MAX_CELLS,
    MAX_COLUMNS,
    MAX_FIELD_CHARS,
    MAX_INPUT_BYTES,
    MAX_SHEETS,
    MAX_TOTAL_TEXT_CHARS,
    ExtractionFailure,
    ParsedRecords,
    RawCell,
    RawRecord,
    RecordBudget,
    SourceCoordinate,
)

_BASE = "http://schemas.openxmlformats.org/"
_MAIN = "{" + _BASE + "spreadsheetml/2006/main}"
_CT = "{" + _BASE + "package/2006/content-types}"
_PKG = "{" + _BASE + "package/2006/relationships}"
_OFFICE = _BASE + "officeDocument/2006/relationships/"
_RID = "{" + _OFFICE[:-1] + "}id"
_WORKBOOK, _SHEET, _SST = (_OFFICE + n for n in ("officeDocument", "worksheet", "sharedStrings"))
_MIME = "application/vnd.openxmlformats-officedocument."
_TYPES = {
    _WORKBOOK: _MIME + "spreadsheetml.sheet.main+xml",
    _SHEET: _MIME + "spreadsheetml.worksheet+xml",
    _SST: _MIME + "spreadsheetml.sharedStrings+xml",
    _OFFICE + "styles": _MIME + "spreadsheetml.styles+xml",
    _OFFICE + "calcChain": _MIME + "spreadsheetml.calcChain+xml",
    _OFFICE + "theme": _MIME + "theme+xml",
    _OFFICE + "extended-properties": _MIME + "extended-properties+xml",
    _OFFICE + "custom-properties": _MIME + "custom-properties+xml",
    _BASE + "package/2006/relationships/metadata/core-properties": (
        "application/vnd.openxmlformats-package.core-properties+xml"
    ),
}
_ROOT_ROLES = {
    _WORKBOOK,
    _OFFICE + "extended-properties",
    _OFFICE + "custom-properties",
    _BASE + "package/2006/relationships/metadata/core-properties",
}
_CORE = _BASE + "package/2006/relationships/metadata/core-properties"
_ROOT_TAGS = {
    _WORKBOOK: _MAIN + "workbook",
    _SHEET: _MAIN + "worksheet",
    _SST: _MAIN + "sst",
    _OFFICE + "styles": _MAIN + "styleSheet",
    _OFFICE + "calcChain": _MAIN + "calcChain",
    _OFFICE + "theme": "{" + _BASE + "drawingml/2006/main}theme",
    _OFFICE + "extended-properties": "{"
    + _BASE
    + "officeDocument/2006/extended-properties}Properties",
    _OFFICE + "custom-properties": "{" + _BASE + "officeDocument/2006/custom-properties}Properties",
    _CORE: "{" + _BASE + "package/2006/metadata/core-properties}coreProperties",
}
_REL_TYPE = "application/vnd.openxmlformats-package.relationships+xml"
_MANIFEST = "[Content_Types].xml"
_MAX_XML_NODES = 200_000
_MAX_XML_DEPTH = 64
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?\Z")


def _check(ok: bool, code: str = "XLSX_MALFORMED") -> None:
    if not ok:
        raise ExtractionFailure(code)


def _path(name: str) -> str:
    if name != _MANIFEST:
        _check(bool(re.fullmatch(r"[A-Za-z0-9._/-]{1,255}", name)), "XLSX_UNSAFE_PACKAGE")
        _check(all(p not in {"", ".", ".."} for p in name.split("/")), "XLSX_UNSAFE_PACKAGE")
    return name


def _directory_offset(data: bytes) -> int:
    # Check the *physical* central-directory count before ZipFile builds its index.
    # This fixture profile needs neither ZIP64 nor multi-volume ZIP archives.
    end = data.rfind(b"PK\x05\x06", max(0, len(data) - 65_557))
    _check(end >= 0 and end + 22 <= len(data))
    _check(data[max(0, end - 20) : end - 16] != b"PK\x06\x07", "XLSX_UNSUPPORTED_PACKAGE")
    disk, start_disk, entries, count, size, offset, comment = struct.unpack_from(
        "<4H2IH", data, end + 4
    )
    _check(disk == start_disk == 0 and count == entries and end + 22 + comment == len(data))
    _check(0 < count <= MAX_ARCHIVE_MEMBERS, "ARCHIVE_MEMBER_LIMIT")
    _check(offset + size == end and data.startswith(b"PK\x03\x04"))
    cursor = offset
    for _ in range(count):
        _check(cursor + 46 <= end and data[cursor : cursor + 4] == b"PK\x01\x02")
        lengths = struct.unpack_from("<3H", data, cursor + 28)
        cursor += 46 + sum(lengths)
    _check(cursor == end)
    return int(offset)


def _member_bytes(data: bytes, entry: ZipInfo, end: int, limit: int) -> bytes:
    # ZipExtFile returns at most the directory's declared size. Bound the raw
    # DEFLATE output independently and require actual length, EOF and CRC.
    start = entry.header_offset
    _check(0 <= start <= end - 30)
    signature, _, flags, method, _, _, crc, packed, size, nlen, xlen = struct.unpack_from(
        "<4s5H3I2H", data, start
    )
    _check(signature == b"PK\x03\x04" and method == entry.compress_type)
    _check(flags == entry.flag_bits and not (flags & ~0x80E), "XLSX_UNSAFE_PACKAGE")
    _check(method in (ZIP_STORED, ZIP_DEFLATED), "XLSX_UNSUPPORTED_PACKAGE")
    name = data[start + 30 : start + 30 + nlen]
    _check(entry.orig_filename == entry.filename and name == entry.filename.encode("ascii"))
    pos = start + 30 + nlen + xlen
    content_end = pos + entry.compress_size
    _check(content_end <= end)
    expected = (entry.CRC, entry.compress_size, entry.file_size)
    if flags & 8:
        descriptor = struct.pack("<3I", *expected)
        _check(data[content_end:end] in (descriptor, b"PK\x07\x08" + descriptor))
    else:
        _check((crc, packed, size) == expected and content_end == end)
    allowed = min(
        limit, MAX_ARCHIVE_MEMBER_BYTES, entry.compress_size * MAX_ARCHIVE_EXPANSION_RATIO
    )
    _check(entry.file_size <= allowed, "ARCHIVE_EXPANSION_LIMIT")
    payload = data[pos:content_end]
    if method == ZIP_DEFLATED:
        inflater = zlib.decompressobj(-zlib.MAX_WBITS)
        result = inflater.decompress(payload, allowed + 1)
        _check(len(result) <= allowed, "ARCHIVE_EXPANSION_LIMIT")
        _check(inflater.eof and not inflater.unused_data and not inflater.unconsumed_tail)
    else:
        result = payload
    _check(len(result) <= allowed, "ARCHIVE_EXPANSION_LIMIT")
    _check(len(result) == entry.file_size and zlib.crc32(result) == entry.CRC)
    return result


@dataclass(slots=True)
class _XmlBudget:
    nodes: int = 0


class _Tree(ET.TreeBuilder):
    def __init__(self, budget: _XmlBudget) -> None:
        super().__init__()
        self.budget = budget
        self.depth = 0

    def start(self, tag: str, attrs: dict[str, str]) -> ET.Element:
        self.depth += 1
        self.budget.nodes += 1
        _check(self.depth <= _MAX_XML_DEPTH and self.budget.nodes <= _MAX_XML_NODES, "XML_LIMIT")
        return super().start(tag, attrs)

    def end(self, tag: str) -> ET.Element:
        self.depth -= 1
        return super().end(tag)

    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise ExtractionFailure("XLSX_DTD_FORBIDDEN")


def _parts(data: bytes) -> dict[str, ET.Element]:
    _check(type(data) is bytes)
    _check(len(data) <= MAX_INPUT_BYTES, "INPUT_LIMIT")
    directory = _directory_offset(data)
    with ZipFile(io.BytesIO(data), "r") as archive:
        entries = sorted(archive.infolist(), key=lambda entry: entry.header_offset)
    _check(bool(entries) and entries[0].header_offset == 0)
    _check(
        sum(e.file_size for e in entries) <= MAX_ARCHIVE_EXPANDED_BYTES, "ARCHIVE_EXPANSION_LIMIT"
    )
    results: dict[str, ET.Element] = {}
    seen: set[str] = set()
    budget = _XmlBudget()
    expanded = 0
    for i, entry in enumerate(entries):
        name = _path(entry.filename.removesuffix("/"))
        key = name.casefold()
        _check(key not in seen, "XLSX_DUPLICATE_PART")
        seen.add(key)
        _check(not (entry.flag_bits & 1), "XLSX_ENCRYPTED")
        end = entries[i + 1].header_offset if i + 1 < len(entries) else directory
        raw = _member_bytes(data, entry, end, MAX_ARCHIVE_EXPANDED_BYTES - expanded)
        expanded += len(raw)
        if entry.is_dir():
            _check(not raw)
            continue
        # Reject binaries, embedded objects/macros, external-link resources and
        # unknown parts; never extract to a path, even for legitimate OPC names.
        _check(key.endswith((".xml", ".rels")), "XLSX_UNSUPPORTED_PACKAGE")
        parser = ET.XMLParser(target=_Tree(budget))
        results[name] = ET.fromstring(raw, parser=parser)
    return results


def _content_types(parts: dict[str, ET.Element]) -> dict[str, str]:
    root = parts[_MANIFEST]
    _check(root.tag == _CT + "Types")
    defaults: dict[str, str] = {}
    overrides: dict[str, str] = {}
    for node in root:
        mime = node.get("ContentType", "")
        _check(mime in {*_TYPES.values(), _REL_TYPE, "application/xml"}, "XLSX_UNSUPPORTED_PACKAGE")
        if node.tag == _CT + "Default":
            ext = node.get("Extension", "").casefold()
            _check(bool(ext) and ext not in defaults)
            defaults[ext] = mime
        else:
            _check(node.tag == _CT + "Override")
            path = node.get("PartName", "")
            _check(path.startswith("/"))
            name = _path(path[1:])
            _check(name in parts and name not in overrides)
            overrides[name] = mime
    return {
        name: overrides.get(name, defaults.get(name.rsplit(".", 1)[-1].casefold(), ""))
        for name in parts
        if name != _MANIFEST
    }


def _rels(
    parts: dict[str, ET.Element], mimes: dict[str, str], parent: str, roles: set[str]
) -> tuple[str, dict[str, tuple[str, str]]]:
    directory, slash, base = parent.rpartition("/")
    prefix = directory + slash
    path = prefix + "_rels/" + base + ".rels"
    root = parts[path]
    _check(root.tag == _PKG + "Relationships" and mimes[path] == _REL_TYPE)
    result: dict[str, tuple[str, str]] = {}
    targets: set[str] = set()
    for item in root:
        rid, role = item.get("Id", ""), item.get("Type", "")
        target = item.get("Target", "")
        _check(item.tag == _PKG + "Relationship" and bool(rid) and rid not in result)
        _check(item.get("TargetMode") in (None, "Internal"), "XLSX_EXTERNAL_RELATIONSHIP")
        _check(role in roles, "XLSX_UNSUPPORTED_PACKAGE")
        name = _path(target[1:]) if target.startswith("/") else prefix + _path(target)
        _check(name not in targets and not name.casefold().endswith(".rels"))
        _check(mimes.get(name) == _TYPES[role] and parts[name].tag == _ROOT_TAGS[role])
        targets.add(name)
        result[rid] = (role, name)
    return path, result


def _only(node: ET.Element, tag: str) -> ET.Element:
    hits = node.findall(_MAIN + tag)
    _check(len(hits) == 1)
    return hits[0]


def _string(item: ET.Element) -> str:
    # Include real text/rich-text runs only, never phonetic annotations.
    runs = item.findall(_MAIN + "r")
    plain = item.findall(_MAIN + "t")
    _check(len(plain) <= 1 and not (plain and runs))
    _check(all(child.tag in {_MAIN + t for t in ("t", "r", "rPh", "phoneticPr")} for child in item))
    _check(all(child.tag in {_MAIN + "rPr", _MAIN + "t"} for run in runs for child in run))
    texts = plain or [_only(run, "t") for run in runs]
    _check(all(not len(t) for t in texts))
    value = "".join(t.text or "" for t in texts)
    _check(len(value) <= MAX_FIELD_CHARS, "FIELD_LIMIT")
    return value


def _shared(root: ET.Element) -> list[str]:
    _check(root.tag == _MAIN + "sst")
    _check(len(root) <= MAX_CELLS, "SHARED_STRING_LIMIT")
    result = []
    chars = 0
    for item in root:
        _check(item.tag == _MAIN + "si")
        value = _string(item)
        chars += len(value)
        _check(chars <= MAX_TOTAL_TEXT_CHARS, "TEXT_LIMIT")
        result.append(value)
    return result


def _cell(
    node: ET.Element,
    row_num: int,
    shared: list[str],
    warnings: set[str],
    uncertain_display: bool,
) -> RawCell:
    ref = node.get("r", "")
    found = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", ref)
    if found is None or int(found[2]) != row_num:
        raise ExtractionFailure("XLSX_INVALID_COORDINATE")
    col = 0
    for letter in found[1]:
        col = col * 26 + ord(letter) - ord("A") + 1
    _check(col <= MAX_COLUMNS, "COLUMN_LIMIT")
    _check(
        all(child.tag in {_MAIN + "f", _MAIN + "v", _MAIN + "is"} for child in node),
        "XLSX_UNSUPPORTED_CELL",
    )
    formulas, values, inline = (node.findall(_MAIN + t) for t in ("f", "v", "is"))
    _check(all(len(group) <= 1 for group in (formulas, values, inline)))
    _check(not any(len(e) for e in formulas + values))
    _check(not (inline and (formulas or values)))
    kind = node.get("t", "n")
    if formulas:
        warnings.add("XLSX_FORMULA_NOT_EVALUATED")
        return RawCell(col, ref, formulas[0].text, "FORMULA")
    value = values[0].text if values else None
    if kind == "inlineStr":
        _check(not values)
        return (
            RawCell(col, ref, _string(inline[0]), "TEXT")
            if inline
            else RawCell(col, ref, None, "EMPTY")
        )
    _check(not inline)
    if kind == "s":
        _check(bool(value and re.fullmatch(r"[0-9]{1,5}", value)))
        idx = int(value or "0")
        _check(idx < len(shared))
        return RawCell(col, ref, shared[idx])
    # "str" denotes a formula's string result. Without <f> its provenance
    # cannot be distinguished from an unverified cache; never map it as text.
    _check(kind != "str", "XLSX_UNVERIFIED_STRING_RESULT")
    _check(kind in {"n", "d", "e", "b"}, "XLSX_UNSUPPORTED_CELL")
    if value is None:
        return RawCell(col, ref, None, "EMPTY")
    _check(len(value) <= MAX_FIELD_CHARS, "FIELD_LIMIT")
    if kind == "n":
        _check(_NUMBER.fullmatch(value) is not None)
        # Style index 0 is not the General number-format ID. It may refer to a
        # custom or built-in percentage/date format. We never interpret styles,
        # so preserve raw numbers and require review for any styling context.
        if uncertain_display or node.get("s") is not None:
            warnings.add("XLSX_DISPLAY_FORMAT_NOT_APPLIED")
        return RawCell(col, ref, value, "NUMBER")
    if kind == "b":
        _check(value in {"0", "1"})
        return RawCell(col, ref, value, "BOOLEAN")
    if kind == "e":
        warnings.add("XLSX_ERROR_CELL")
        return RawCell(col, ref, value, "ERROR")
    # ISO date values are not text SKU/name/quantity candidates.
    return RawCell(col, ref, value, "DATE")


def _rows(
    root: ET.Element,
    sheet: str,
    shared: list[str],
    budget: RecordBudget,
    alerts: set[str],
    has_styles: bool,
) -> list[RawRecord]:
    _check(root.tag == _MAIN + "worksheet")
    data = _only(root, "sheetData")
    if root.find(_MAIN + "mergeCells") is not None:
        alerts.add("XLSX_MERGES_NOT_EXPANDED")
    # Even absent a cell's explicit s attribute, row/column defaults or
    # conditional formatting can affect its presentation. Do not select or
    # resolve number formats in this deliberately raw-only reader.
    uncertain_sheet_display = (
        has_styles
        or any(col.get("style") is not None for col in root.findall(f"{_MAIN}cols/{_MAIN}col"))
        or root.find(_MAIN + "conditionalFormatting") is not None
    )
    rows = []
    prior_row = 0
    for node in data:
        loc = node.get("r", "")
        _check(node.tag == _MAIN + "row" and re.fullmatch(r"[1-9][0-9]{0,6}", loc) is not None)
        row_num = int(loc)
        _check(prior_row < row_num <= 1_048_576, "XLSX_INVALID_COORDINATE")
        prior_row = row_num
        prior_column = 0
        cells = []
        warnings: set[str] = set()
        hidden = node.get("hidden", "0")
        _check(hidden in {"0", "1", "false", "true"})
        if hidden in {"1", "true"}:
            warnings.add("XLSX_HIDDEN_ROW_INCLUDED")
        uncertain_row_display = (
            uncertain_sheet_display
            or node.get("s") is not None
            or node.get("customFormat") not in (None, "0", "false")
        )
        for child in node:
            _check(child.tag == _MAIN + "c")
            cell = _cell(child, row_num, shared, warnings, uncertain_row_display)
            _check(cell.column > prior_column, "XLSX_INVALID_COORDINATE")
            prior_column = cell.column
            cells.append(cell)
        record = RawRecord(
            SourceCoordinate(row_num, row_num, sheet),
            tuple(cells),
            warnings=tuple(sorted(warnings)),
        )
        budget.add(record)
        rows.append(record)
    if not rows:
        alerts.add("XLSX_EMPTY_SHEET")
    return rows


def _parse(data: bytes) -> ParsedRecords:
    parts = _parts(data)
    mimes = _content_types(parts)
    root_path, root_rels = _rels(parts, mimes, "", _ROOT_ROLES)
    books = [target for role, target in root_rels.values() if role == _WORKBOOK]
    _check(len(books) == 1)
    workbook = parts[books[0]]
    _check(workbook.tag == _MAIN + "workbook")
    _check(workbook.find(_MAIN + "externalReferences") is None, "XLSX_UNSUPPORTED_PACKAGE")
    relpath, rels = _rels(parts, mimes, books[0], set(_TYPES) - _ROOT_ROLES)
    referenced = {target for _, target in (*root_rels.values(), *rels.values())}
    _check(set(parts) == referenced | {root_path, relpath, _MANIFEST}, "XLSX_UNSUPPORTED_PACKAGE")
    has_styles = any(role == _OFFICE + "styles" for role, _ in rels.values())
    tables = [path for role, path in rels.values() if role == _SST]
    _check(len(tables) <= 1)
    shared = _shared(parts[tables[0]]) if tables else []
    sheets = _only(workbook, "sheets")
    _check(0 < len(sheets) <= MAX_SHEETS, "SHEET_LIMIT")
    records: list[RawRecord] = []
    names: set[str] = set()
    sheet_names: list[str] = []
    ids: set[int] = set()
    consumed: set[str] = set()
    alerts: set[str] = set()
    budget = RecordBudget()
    for sheet in sheets:
        name, ident = sheet.get("name", ""), sheet.get("sheetId", "")
        _check(sheet.tag == _MAIN + "sheet" and 0 < len(name) <= 31)
        _check(not any(char in name for char in "[]:*?/\\") and name.casefold() not in names)
        _check(re.fullmatch(r"[1-9][0-9]{0,9}", ident) is not None)
        _check(int(ident) <= 4_294_967_295 and int(ident) not in ids)
        role, part = rels[sheet.get(_RID, "")]
        _check(role == _SHEET and part not in consumed)
        names.add(name.casefold())
        sheet_names.append(name)
        ids.add(int(ident))
        consumed.add(part)
        visibility = sheet.get("state", "visible")
        _check(visibility in {"visible", "hidden", "veryHidden"})
        if visibility != "visible":
            alerts.add("XLSX_HIDDEN_SHEET_INCLUDED")
        records.extend(_rows(parts[part], name, shared, budget, alerts, has_styles))
    _check(consumed == {target for role, target in rels.values() if role == _SHEET})
    return ParsedRecords(tuple(records), tuple(sorted(alerts)), sheet_names=tuple(sheet_names))


def parse_xlsx(data: bytes) -> ParsedRecords:
    """Return source records only; the original buffer is never changed."""
    try:
        return _parse(data)
    except ExtractionFailure:
        raise
    except (
        ValueError,
        LookupError,
        OverflowError,
        ET.ParseError,
        BadZipFile,
        zlib.error,
        struct.error,
        NotImplementedError,
        OSError,
    ):
        raise ExtractionFailure("XLSX_MALFORMED") from None
