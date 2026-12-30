"""Independent streaming Expat/OPC graph observer for the synthetic XLSX pilot.

Each part has an explicit vocabulary, child sequence and allowed attributes.
The state machine never walks a normalized SpreadsheetML library projection.
All XML, including package control parts, is consumed. The caller still has
to compare the other model's observations and scan the exact original/parts.
"""

from __future__ import annotations

import pyexpat
import re
from dataclasses import dataclass, field

URI = "http://schemas.openxmlformats.org/"
CT_NS = URI + "package/2006/content-types"
REL_NS = URI + "package/2006/relationships"
DOC_NS = URI + "officeDocument/2006/relationships"
SHEET_NS = URI + "spreadsheetml/2006/main"
XML_NS = "http://www.w3.org/XML/1998/namespace"
CT = "[Content_Types].xml"
ROOT = "_rels/.rels"
BOOK = "xl/workbook.xml"
REL = "xl/_rels/workbook.xml.rels"
STRINGS = "xl/sharedStrings.xml"
REL_MIME = "application/vnd.openxmlformats-package.relationships+xml"
MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
SHEET_PATH = re.compile(r"xl/worksheets/sheet[1-8]\.xml")
STATIC = {
    CT: ("content-types", "application/xml"),
    ROOT: ("root-relationships", REL_MIME),
    BOOK: ("workbook", MIME + "sheet.main+xml"),
    REL: ("workbook-relationships", REL_MIME),
    STRINGS: ("shared-strings", MIME + "sharedStrings+xml"),
}
MAX_TEXT = 2 * (1 << 20)
ASCII = bytes(range(32, 127)) + b"\t\n"
DECL = b'<?xml version="1.0" encoding="UTF-8"?>'
# Expat normalizes literal TAB/LF to space in attributes. Verify the raw
# spelling before trusting even an otherwise perfectly matching attribute.
QUOTED = re.compile(rb"""(?:"([^"]*)"|'([^']*)')""")
ATTR_TRANSFORM = re.compile(rb"[\t\n<>]")
ST_ESCAPE = re.compile(r"_[xX][0-9a-fA-F]{4}_")
REF = re.compile(r"([A-Z]{1,2})([1-9][0-9]{0,3})")
NUMBER = re.compile(r"[+-]?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?")
COUNT = re.compile(r"0|[1-9][0-9]{0,4}")
SHEET_NAME = re.compile(r"[A-Za-z0-9_. -]{1,31}")
NS_SEP = "|"


def need(ok: bool) -> None:
    if not ok:
        raise ValueError("XLSX_NOT_VERIFIED")


def classify(name: str) -> tuple[str, str]:
    if SHEET_PATH.fullmatch(name):
        return "worksheet", MIME + "worksheet+xml"
    need(name in STATIC)
    return STATIC[name]


def count_token(value: str, minimum: int, maximum: int) -> int:
    need(COUNT.fullmatch(value) is not None)
    integer = int(value)
    need(minimum <= integer <= maximum)
    return integer


@dataclass(slots=True)
class Budget:
    visits: int
    elements: int = 0
    attrs: int = 0
    edges: int = 0
    rows: int = 0
    cells: int = 0
    literal: int = 0
    projected: int = 0

    def visit(self, n: int) -> None:
        self.visits += n
        need(self.visits <= 200_000)

    def xml(self, depth: int, attrs: int) -> None:
        self.visit(3)  # start/end and one semantic visit
        self.elements += 1
        self.attrs += attrs
        need(depth <= 32 and self.elements <= 50_000)
        need(attrs <= 8 and self.attrs <= 100_000)

    def add_literal(self, value: str) -> None:
        self.literal += len(value)
        need(self.literal <= MAX_TEXT)


@dataclass(slots=True)
class Node:
    name: str
    attrs: dict[str, str]
    children: int = 0
    # Character data is captured only for a t/v leaf and immediately bounded.
    chars: list[str] = field(default_factory=list)
    length: int = 0


class Book:
    def __init__(self, names: set[str]):
        self.count = len([n for n in names if SHEET_PATH.fullmatch(n)])
        need(1 <= self.count <= 8)
        self.paths = [f"xl/worksheets/sheet{i}.xml" for i in range(1, self.count + 1)]
        self.has_strings = STRINGS in names
        expected = {CT, ROOT, BOOK, REL, *self.paths}
        if self.has_strings:
            expected.add(STRINGS)
        need(expected == names)
        self.budget = Budget(2 * len(names))
        self.sheet_names: list[str] = []
        self.table: list[str] = []
        self.unique: set[str] = set()
        self.references: set[int] = set()
        self.reference_count = 0
        self.expected_count = 0
        self.sheets: list[dict] = []

    def types(self) -> dict[str, str]:
        names = [BOOK, *self.paths, *([STRINGS] if self.has_strings else [])]
        return {"/" + name: classify(name)[1] for name in names}

    def edges(self, part: str) -> list[dict[str, str]]:
        if part == ROOT:
            targets = [("officeDocument", BOOK)]
        else:
            targets = [("worksheet", p.removeprefix("xl/")) for p in self.paths]
            if self.has_strings:
                targets.append(("sharedStrings", "sharedStrings.xml"))
        return [
            {"Id": f"rId{i}", "Target": target, "Type": f"{DOC_NS}/{role}"}
            for i, (role, target) in enumerate(targets, 1)
        ]


class Part:
    def __init__(self, book: Book, name: str, data: bytes, sheet_id: int = 0):
        self.book = book
        self.name = name
        self.data = data.removeprefix(DECL)
        # Allows only literal ASCII; no XML interpretation or hidden metadata.
        need(not self.data.translate(None, ASCII))
        need(not any(token in self.data for token in (b"&", b"<!", b"<?")))
        self.ns, self.root = {
            CT: (CT_NS, "Types"),
            ROOT: (REL_NS, "Relationships"),
            REL: (REL_NS, "Relationships"),
            BOOK: (SHEET_NS, "workbook"),
            STRINGS: (SHEET_NS, "sst"),
        }.get(name, (SHEET_NS, "worksheet"))
        self.stack: list[Node] = []
        self.pending_ns: dict[str | None, str] = {}
        self.ns_count = 0
        self.saw_root = False
        self.default_count = 0
        self.types_left = book.types() if name == CT else {}
        self.expected_edges = book.edges(name) if name in {ROOT, REL} else []
        self.edge_count = 0
        self.expected_unique = 0
        self.sheet_id = sheet_id
        self.rows: list[dict] = []
        self.last_col = 0
        self.cellvalue: tuple[str, str, str] | None = None

    def read(self) -> None:
        self.parser = pyexpat.ParserCreate(namespace_separator=NS_SEP)
        self.parser.namespace_prefixes = True
        self.parser.StartNamespaceDeclHandler = self.new_ns
        self.parser.StartElementHandler = self.start
        self.parser.EndElementHandler = self.end
        self.parser.CharacterDataHandler = self.text
        try:
            self.parser.Parse(self.data, True)
        finally:
            # Release references to callbacks and untrusted input promptly.
            self.parser.StartNamespaceDeclHandler = None
            self.parser.StartElementHandler = None
            self.parser.EndElementHandler = None
            self.parser.CharacterDataHandler = None
        need(self.saw_root and not self.stack and not self.pending_ns)
        if self.name == CT:
            need(self.default_count == 1 and not self.types_left)
        elif self.name in {ROOT, REL}:
            need(self.edge_count == len(self.expected_edges))
        elif self.name == BOOK:
            need(len(self.book.sheet_names) == self.book.count)
        elif self.name == STRINGS:
            need(len(self.book.table) == self.expected_unique)
        else:
            self.book.sheets.append(
                {
                    "name": self.book.sheet_names[self.sheet_id - 1],
                    "path": self.name,
                    "sheetId": self.sheet_id,
                    "rows": self.rows,
                }
            )

    def new_ns(self, prefix: str | None, ns: str | None) -> None:
        self.ns_count += 1
        need(self.ns_count <= 4 and not self.stack and not self.saw_root)
        need(ns is not None and 0 < len(ns) <= 192)
        need(prefix in (None, "r") and prefix not in self.pending_ns)
        self.pending_ns[prefix] = ns

    def start(self, expanded: str, rawattrs: dict[str, str]) -> None:
        namespace, sep, name = expanded.partition(NS_SEP)
        # No prefixed element; exact default namespace for the part.
        need(bool(sep) and namespace == self.ns and NS_SEP not in name and len(name) <= 192)
        self.book.budget.xml(len(self.stack) + 1, len(rawattrs) + len(self.pending_ns))
        if not self.saw_root:
            expected = {None: self.ns}
            if self.name == BOOK:
                expected["r"] = DOC_NS
            need(name == self.root and self.pending_ns == expected)
            self.saw_root = True
        else:
            need(bool(self.stack) and not self.pending_ns)
        self.pending_ns.clear()

        start = self.parser.CurrentByteIndex
        end = self.data.find(b">", start + 1)
        need(0 <= start < end and self.data[start : start + 1] == b"<")
        tag_raw = self.data[start + 1 : end]
        for quoted in QUOTED.finditer(tag_raw):
            attr = quoted[1] if quoted[1] is not None else quoted[2]
            need(len(attr) <= 255 and not ATTR_TRANSFORM.search(attr))

        attrs = {}
        for key, value in rawattrs.items():
            if key == DOC_NS + "|id|r":
                key = "r:id"
            elif key == XML_NS + "|space|xml":
                key = "xml:space"
            else:
                need(NS_SEP not in key)
            need(key not in attrs and 0 < len(key) <= 192 and len(value) <= 255)
            attrs[key] = value

        parent = self.stack[-1] if self.stack else None
        if parent is not None:
            parent.children += 1
        node = Node(name, attrs)
        self.on_open(node, parent)
        self.stack.append(node)

    def text(self, value: str) -> None:
        if self.stack and self.stack[-1].name in {"t", "v"}:
            node = self.stack[-1]
            node.length += len(value)
            need(node.length <= 1_024 and not any(c in value for c in ("<", ">", "&", "\t", "\n")))
            node.chars.append(value)
        else:
            need(not value.strip(" \t\n"))

    def end(self, expanded: str) -> None:
        node = self.stack.pop()
        need(expanded == self.ns + NS_SEP + node.name)
        parent = self.stack[-1] if self.stack else None
        if node.name in {"workbook", "worksheet", "si", "is"}:
            need(node.children == 1)
        if node.name == "t":
            literal = "".join(node.chars)
            preserve = literal.startswith(" ") or literal.endswith(" ")
            need(node.attrs == ({"xml:space": "preserve"} if preserve else {}))
            need(not ST_ESCAPE.search(literal))
            self.book.budget.add_literal(literal)
            if self.name == STRINGS:
                need(
                    literal not in self.book.unique and len(self.book.table) < self.expected_unique
                )
                self.book.unique.add(literal)
                self.book.table.append(literal)
            else:
                self.cellvalue = ("inline", literal, literal)
        elif node.name == "v":
            need(parent is not None)
            raw = "".join(node.chars)
            if parent.attrs.get("t") == "s":
                idx = count_token(raw, 0, len(self.book.table) - 1)
                self.book.budget.visit(1)
                self.book.reference_count += 1
                self.book.references.add(idx)
                self.cellvalue = ("shared", raw, self.book.table[idx])
            else:
                need(len(raw) <= 20 and NUMBER.fullmatch(raw) is not None)
                self.book.budget.add_literal(raw)
                self.cellvalue = ("number", raw, raw)
        elif node.name == "c":
            if self.cellvalue is None:
                need(node.children == 0 and set(node.attrs) == {"r"})
                self.cellvalue = ("empty", "", "")
            else:
                need(node.children == 1)
            kind, raw, value = self.cellvalue
            self.book.budget.projected += len(value)
            need(self.book.budget.projected <= MAX_TEXT)
            self.rows[-1]["cells"].append(
                {"ref": node.attrs["r"], "kind": kind, "raw": raw, "value": value}
            )
            self.cellvalue = None

    def on_open(self, node: Node, parent: Node | None) -> None:
        tag, attrs = node.name, node.attrs
        if parent is None:
            if self.name == STRINGS:
                need(set(attrs) == {"count", "uniqueCount"})
                self.book.expected_count = count_token(attrs["count"], 1, 32_768)
                self.expected_unique = count_token(
                    attrs["uniqueCount"], 1, self.book.expected_count
                )
            else:
                need(not attrs)
            return
        prev = parent.name
        if self.name == CT:
            need(prev == "Types")
            if tag == "Default":
                need(attrs == {"Extension": "rels", "ContentType": REL_MIME})
                self.default_count += 1
                need(self.default_count == 1)
            else:
                need(tag == "Override" and set(attrs) == {"PartName", "ContentType"})
                key = attrs["PartName"]
                need(key in self.types_left and attrs["ContentType"] == self.types_left.pop(key))
            return
        if self.name in {ROOT, REL}:
            need(prev == "Relationships" and tag == "Relationship")
            need(self.edge_count < len(self.expected_edges))
            need(attrs == self.expected_edges[self.edge_count])
            self.edge_count += 1
            self.book.budget.visit(1)
            self.book.budget.edges += 1
            need(self.book.budget.edges <= 10)
            return
        if self.name == BOOK:
            if prev == "workbook":
                need(tag == "sheets" and not attrs and parent.children == 1)
            else:
                need(
                    prev == "sheets"
                    and tag == "sheet"
                    and set(attrs) == {"name", "sheetId", "r:id"}
                )
                i = len(self.book.sheet_names) + 1
                need(
                    i <= self.book.count
                    and attrs["sheetId"] == str(i)
                    and attrs["r:id"] == f"rId{i}"
                )
                title = attrs["name"]
                need(SHEET_NAME.fullmatch(title) is not None and title.strip() == title)
                need(
                    not ST_ESCAPE.search(title)
                    and title.lower() not in {n.lower() for n in self.book.sheet_names}
                )
                self.book.sheet_names.append(title)
            return
        if self.name == STRINGS:
            if prev == "sst":
                need(tag == "si" and not attrs and parent.children <= self.expected_unique)
            else:
                need(prev == "si" and tag == "t" and parent.children == 1)
            return

        if prev == "worksheet":
            need(tag == "sheetData" and not attrs and parent.children == 1)
        elif prev == "sheetData":
            need(tag == "row" and set(attrs) == {"r"})
            row = count_token(attrs["r"], 1, 2_048)
            need(not self.rows or row > self.rows[-1]["row"])
            self.book.budget.rows += 1
            need(self.book.budget.rows <= 2_048)
            self.rows.append({"row": row, "cells": []})
            self.last_col = 0
        elif prev == "row":
            need(tag == "c" and set(attrs) in ({"r"}, {"r", "t"}))
            need(attrs.get("t") in (None, "n", "s", "inlineStr"))
            coord = REF.fullmatch(attrs["r"])
            need(coord is not None and coord[2] == parent.attrs["r"])
            col = 0
            for char in coord[1]:
                col = 26 * col + ord(char) - ord("A") + 1
            need(self.last_col < col <= 32 and parent.children <= 32 and self.cellvalue is None)
            self.last_col = col
            self.book.budget.cells += 1
            self.book.budget.visit(1)
            need(self.book.budget.cells <= 32_768)
        elif prev == "c":
            need(not attrs and parent.children == 1)
            if parent.attrs.get("t") == "inlineStr":
                need(tag == "is")
            else:
                need(tag == "v")
        else:
            need(prev == "is" and tag == "t" and parent.children == 1)


def project(entries: list[dict], parts: tuple[bytes, ...]) -> list[dict]:
    by_name = dict(zip((entry["path"] for entry in entries), parts, strict=True))
    book = Book(set(by_name))
    # Resolve by closed semantic role, not physical order. The raw member
    # inventory remains in physical order even if worksheets precede workbook.
    for name in (CT, ROOT, BOOK, REL):
        Part(book, name, by_name[name]).read()
    if book.has_strings:
        Part(book, STRINGS, by_name[STRINGS]).read()
    for i, name in enumerate(book.paths, 1):
        Part(book, name, by_name[name], i).read()
    need(book.reference_count == book.expected_count)
    need(len(book.references) == len(book.table))
    return book.sheets
