"""XLSX-TEXT-1 dry evaluator: closed, byte-preserving OPC/XML grammar.

No general-purpose XML expansion, namespace normalization, repair or file I/O.
No output from this module is scanner evidence, admission or an access right.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TypedDict

SCHEMAS = "http://schemas.openxmlformats.org/"
CONTENT_NS = SCHEMAS + "package/2006/content-types"
REL_NS = SCHEMAS + "package/2006/relationships"
DOC_REL = SCHEMAS + "officeDocument/2006/relationships"
SHEET_NS = SCHEMAS + "spreadsheetml/2006/main"
SHEET_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."

CONTENT = "[Content_Types].xml"
ROOT_REL = "_rels/.rels"
BOOK = "xl/workbook.xml"
BOOK_REL = "xl/_rels/workbook.xml.rels"
SHARED = "xl/sharedStrings.xml"
REL_MIME = "application/vnd.openxmlformats-package.relationships+xml"


def sheet_path(index: int) -> str:
    return f"xl/worksheets/sheet{index}.xml"


_PARTS = {
    CONTENT: ("content-types", "application/xml"),
    ROOT_REL: ("root-relationships", REL_MIME),
    BOOK: ("workbook", SHEET_MIME + "sheet.main+xml"),
    BOOK_REL: ("workbook-relationships", REL_MIME),
    SHARED: ("shared-strings", SHEET_MIME + "sharedStrings+xml"),
    **{sheet_path(i): ("worksheet", SHEET_MIME + "worksheet+xml") for i in range(1, 9)},
}


class ProfileRefusal(ValueError):
    """Fixed diagnostic. Never include bytes, names or values from a source."""

    def __init__(self) -> None:
        super().__init__("XLSX_TEXT_1_REFUSED")


def require(ok: bool) -> None:
    if not ok:
        raise ProfileRefusal()


def part_kind(path: str) -> tuple[str, str]:
    kind = _PARTS.get(path)
    if kind is None:
        raise ProfileRefusal()
    return kind


class Cell(TypedDict):
    ref: str
    kind: str
    raw: str
    value: str


class Row(TypedDict):
    row: int
    cells: list[Cell]


class Sheet(TypedDict):
    name: str
    sheetId: int
    path: str
    rows: list[Row]


@dataclass(slots=True)
class Budget:
    visits: int = 0
    elements: int = 0
    attributes: int = 0
    rows: int = 0
    cells: int = 0
    literal: int = 0
    projected: int = 0

    def visit(self, n: int) -> None:
        self.visits += n
        require(self.visits <= 200_000)

    def element(self) -> None:
        self.elements += 1
        require(self.elements <= 50_000)
        # One start, one end and one semantic validation per XML node.
        self.visit(3)

    def attribute(self) -> None:
        self.attributes += 1
        require(self.attributes <= 100_000)

    def literal_text(self, value: str) -> None:
        self.literal += len(value)
        require(self.literal <= 2_097_152)


@dataclass(slots=True)
class _Node:
    name: str
    attrs: dict[str, str]
    children: list[_Node] = field(default_factory=list)
    text: str = ""


_DECL = b'<?xml version="1.0" encoding="UTF-8"?>'
_WS = re.compile(rb"[ \t\n]*")
_NAME = re.compile(rb"[A-Za-z_:][A-Za-z0-9._:-]*")
_BAD_XML = re.compile(rb"[^\x20-\x7e\t\n]|&")
_BAD_ATTR = re.compile(rb"[<>\t\n]")
_BAD_TEXT = re.compile(rb"[>\t\n]")
_XSTRING = re.compile(r"_[xX][0-9a-fA-F]{4}_")
_SHEET_NAME = re.compile(r"[A-Za-z0-9_ .-]{1,31}")
_REF = re.compile(r"([A-Z]|A[A-F])([1-9][0-9]{0,3})")
_NUMBER = re.compile(r"[+-]?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?")
_UINT = re.compile(r"(?:0|[1-9][0-9]{0,4})")


class _Xml:
    """Forward-only literal lexer. No C XML reader's attribute/text transformations."""

    def __init__(self, data: bytes, budget: Budget) -> None:
        require(bool(data) and _BAD_XML.search(data) is None)
        self.buf = data
        self.i = len(_DECL) if data.startswith(_DECL) else 0
        self.budget = budget
        self.declarations = 0
        self.stack: list[_Node] = []
        self.root: _Node | None = None

    def ws(self) -> None:
        m = _WS.match(self.buf, self.i)
        # _WS always matches, even at EOF.
        assert m is not None
        self.i = m.end()

    def name(self) -> str:
        m = _NAME.match(self.buf, self.i)
        if m is None or m.end() - self.i > 192:
            raise ProfileRefusal()
        self.i = m.end()
        return m.group().decode("ascii")

    def attr(self, attrs: dict[str, str]) -> None:
        require(len(attrs) < 8)
        self.budget.attribute()
        name = self.name()
        require(name not in attrs)
        self.ws()
        require(self.buf.startswith(b"=", self.i))
        self.i += 1
        self.ws()
        quote = self.buf[self.i : self.i + 1]
        require(quote in (b'"', b"'"))
        self.i += 1
        end = self.buf.find(quote, self.i)
        is_decl = name == "xmlns" or name.startswith("xmlns:")
        require(0 <= end - self.i <= (192 if is_decl else 255))
        require(_BAD_ATTR.search(self.buf, self.i, end) is None)
        if is_decl:
            self.declarations += 1
            require(self.declarations <= 4 and not self.stack)
        attrs[name] = self.buf[self.i : end].decode("ascii")
        self.i = end + 1

    def start(self) -> None:
        require(len(self.stack) < 32)
        self.budget.element()
        self.i += 1
        name = self.name()
        attrs: dict[str, str] = {}
        while True:
            prev = self.i
            self.ws()
            if self.buf.startswith(b"/>", self.i):
                self.i += 2
                closed = True
                break
            if self.buf.startswith(b">", self.i):
                self.i += 1
                closed = False
                break
            # A whitespace separator is mandatory before every attribute.
            require(self.i > prev)
            self.attr(attrs)
        node = _Node(name, attrs)
        if self.stack:
            parent = self.stack[-1]
            require(parent.name not in ("t", "v"))
            parent.children.append(node)
        else:
            require(self.root is None)
            self.root = node
        if not closed:
            self.stack.append(node)

    def end(self) -> None:
        self.i += 2
        name = self.name()
        self.ws()
        require(self.buf.startswith(b">", self.i))
        require(bool(self.stack) and self.stack[-1].name == name)
        self.stack.pop()
        self.i += 1

    def data(self) -> None:
        end = self.buf.find(b"<", self.i)
        if end == -1:
            end = len(self.buf)
        if self.stack and self.stack[-1].name in ("t", "v"):
            require(end - self.i <= 1_024 and _BAD_TEXT.search(self.buf, self.i, end) is None)
            self.stack[-1].text = self.buf[self.i : end].decode("ascii")
        else:
            require(_WS.fullmatch(self.buf, self.i, end) is not None)
        self.i = end

    def parse(self) -> _Node:
        while self.i < len(self.buf):
            if self.buf.startswith(b"</", self.i):
                self.end()
            elif self.buf.startswith(b"<", self.i):
                self.start()
            else:
                self.data()
        if self.root is None or self.stack:
            raise ProfileRefusal()
        return self.root


def _tag(n: _Node, name: str, attrs: dict[str, str], *, leaf: bool = False) -> None:
    require(n.name == name and n.attrs == attrs)
    if leaf:
        require(not n.children)


def _one(n: _Node) -> _Node:
    if len(n.children) != 1:
        raise ProfileRefusal()
    return n.children[0]


def _uint(text: str, lo: int, hi: int) -> int:
    require(_UINT.fullmatch(text) is not None)
    value = int(text)
    require(lo <= value <= hi)
    return value


def _text(node: _Node) -> str:
    text = node.text
    # t values must be literal, also under SpreadsheetML's ST_Xstring rules.
    require(_XSTRING.search(text) is None)
    preserve = text.startswith(" ") or text.endswith(" ")
    _tag(node, "t", {"xml:space": "preserve"} if preserve else {}, leaf=True)
    return text


def _book_sheets(book: _Node) -> list[Sheet]:
    _tag(book, "workbook", {"xmlns": SHEET_NS, "xmlns:r": DOC_REL})
    listing = _one(book)
    _tag(listing, "sheets", {})
    require(1 <= len(listing.children) <= 8)
    seen: set[str] = set()
    result: list[Sheet] = []
    for i, n in enumerate(listing.children, 1):
        name = n.attrs.get("name", "")
        require(
            _SHEET_NAME.fullmatch(name) is not None
            and name.strip(" ") == name
            and _XSTRING.search(name) is None
            and name.lower() not in seen
        )
        seen.add(name.lower())
        _tag(n, "sheet", {"name": name, "sheetId": str(i), "r:id": f"rId{i}"}, leaf=True)
        result.append(Sheet(name=name, sheetId=i, path=sheet_path(i), rows=[]))
    return result


def _content_types(root: _Node, expected: set[str]) -> None:
    _tag(root, "Types", {"xmlns": CONTENT_NS})
    found: set[str] = set()
    default = False
    for node in root.children:
        if node.name == "Default":
            require(not default)
            _tag(node, "Default", {"Extension": "rels", "ContentType": REL_MIME}, leaf=True)
            default = True
        else:
            full = node.attrs.get("PartName", "")
            path = full[1:]
            require(full.startswith("/") and path in expected and path not in found)
            _tag(node, "Override", {"PartName": full, "ContentType": part_kind(path)[1]}, leaf=True)
            found.add(path)
    require(default and found == expected)


def _relationships(root: _Node, pairs: list[tuple[str, str]], budget: Budget) -> None:
    _tag(root, "Relationships", {"xmlns": REL_NS})
    require(len(root.children) == len(pairs))
    for i, (n, (role, target)) in enumerate(zip(root.children, pairs, strict=True), 1):
        budget.visit(1)
        _tag(
            n,
            "Relationship",
            {"Id": f"rId{i}", "Type": f"{DOC_REL}/{role}", "Target": target},
            leaf=True,
        )


def _shared(root: _Node, budget: Budget) -> tuple[list[str], int]:
    count = _uint(root.attrs.get("count", ""), 1, 32_768)
    total = len(root.children)
    require(1 <= total <= min(count, 32_768))
    _tag(root, "sst", {"xmlns": SHEET_NS, "count": str(count), "uniqueCount": str(total)})
    values = []
    seen: set[str] = set()
    for node in root.children:
        _tag(node, "si", {})
        value = _text(_one(node))
        require(value not in seen)
        budget.literal_text(value)
        seen.add(value)
        values.append(value)
    return values, count


def _cell(
    node: _Node,
    row: int,
    prev_col: int,
    strings: list[str],
    uses: list[int],
    b: Budget,
) -> tuple[int, Cell]:
    b.cells += 1
    require(b.cells <= 32_768)
    b.visit(1)
    ref = node.attrs.get("r", "")
    match = _REF.fullmatch(ref)
    if match is None:
        raise ProfileRefusal()
    letters, digits = match.groups()
    col = ord(letters[-1]) - 64 + (26 if len(letters) == 2 else 0)
    require(prev_col < col <= 32 and digits == str(row))
    typ = node.attrs.get("t")
    attrs = {"r": ref} if typ is None else {"r": ref, "t": typ}
    _tag(node, "c", attrs)
    if not node.children:
        require(typ is None)
        kind, raw, value = "empty", "", ""
    elif typ == "inlineStr":
        inline = _one(node)
        _tag(inline, "is", {})
        value = _text(_one(inline))
        kind, raw = "inline", value
        b.literal_text(value)
    else:
        child = _one(node)
        _tag(child, "v", {}, leaf=True)
        raw = child.text
        if typ == "s":
            index = _uint(raw, 0, len(strings) - 1)
            value = strings[index]
            uses[index] += 1
            kind = "shared"
            b.visit(1)
        else:
            require(typ in (None, "n") and len(raw) <= 20 and _NUMBER.fullmatch(raw) is not None)
            kind, value = "number", raw
            b.literal_text(value)
    b.projected += len(value)
    require(b.projected <= 2_097_152)
    return col, Cell(ref=ref, kind=kind, raw=raw, value=value)


def _worksheet(sheet: Sheet, node: _Node, values: list[str], uses: list[int], b: Budget) -> None:
    _tag(node, "worksheet", {"xmlns": SHEET_NS})
    data = _one(node)
    _tag(data, "sheetData", {})
    prev_row = 0
    for r in data.children:
        b.rows += 1
        require(b.rows <= 2_048)
        row = _uint(r.attrs.get("r", ""), prev_row + 1, 2_048)
        _tag(r, "row", {"r": str(row)})
        prev_row = row
        require(len(r.children) <= 32)
        cells: list[Cell] = []
        prev_col = 0
        for c in r.children:
            prev_col, cell = _cell(c, row, prev_col, values, uses, b)
            cells.append(cell)
        sheet["rows"].append(Row(row=row, cells=cells))


def project(parts: dict[str, bytes], budget: Budget) -> list[Sheet]:
    """Consume the exact closed graph, independent of physical part order."""
    core = {CONTENT, ROOT_REL, BOOK, BOOK_REL}
    require(core <= parts.keys())

    def parse(path: str) -> _Node:
        return _Xml(parts[path], budget).parse()

    sheets = _book_sheets(parse(BOOK))
    sheet_parts = [s["path"] for s in sheets]
    has_shared = SHARED in parts
    expected = {BOOK, *sheet_parts}
    if has_shared:
        expected.add(SHARED)
    require(parts.keys() == core | expected)
    _content_types(parse(CONTENT), expected)
    _relationships(parse(ROOT_REL), [("officeDocument", BOOK)], budget)
    pairs = [("worksheet", p.removeprefix("xl/")) for p in sheet_parts]
    if has_shared:
        pairs.append(("sharedStrings", "sharedStrings.xml"))
    _relationships(parse(BOOK_REL), pairs, budget)
    values, count = _shared(parse(SHARED), budget) if has_shared else ([], 0)
    uses = [0] * len(values)
    for sheet in sheets:
        _worksheet(sheet, parse(sheet["path"]), values, uses, budget)
    require(sum(uses) == count and all(uses))
    return sheets
