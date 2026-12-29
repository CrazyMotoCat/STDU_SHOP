"""Closed PDF-TEXT-1 physical, object and text grammar; call only in the sandbox."""

from __future__ import annotations

import io
import re
import zlib
from dataclasses import dataclass
from decimal import Decimal

import pikepdf

MIB = 1024 * 1024
MAX_STREAM = 256 * 1024
MAX_TOTAL = 2 * MIB
HEADER = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
SPACE = re.compile(rb"[ \t\n]*")
NAME = re.compile(rb"/[A-Za-z][A-Za-z0-9-]{0,31}")
NUM = re.compile(rb"-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,3})?")
REF = re.compile(rb"([1-9][0-9]{0,2})[ \n\t]+0[ \n\t]+R")
XOFF = re.compile(rb"([0-9]{10}) 00000 n \n")
FONT = re.compile(r"F[1-9][0-9]?\Z")
OPER = re.compile(rb"(?:BT|ET|Tf|Td|Tj|TL|Tm|T\*)")
DELIM = b" \t\n/[]<>()"
PINS = ("10.19.0", "12.4.4")


class Rejected(ValueError):
    """Finite private denial; do not report source strings."""


def need(condition: bool) -> None:
    if not condition:
        raise Rejected("PROFILE_REFUSED")


@dataclass(frozen=True)
class Name:
    value: str


@dataclass(frozen=True)
class Ref:
    number: int


@dataclass
class Budget:
    visits: int = 0
    tokens: int = 0
    ops: int = 0
    shows: int = 0
    text: int = 0
    decoded: int = 0

    def visit(self) -> None:
        self.visits += 1
        need(self.visits <= 100_000)


@dataclass(frozen=True)
class Member:
    number: int
    page: int
    start: int
    raw: bytes
    decoded: bytes


@dataclass(frozen=True)
class Stream:
    attrs: dict
    start: int
    raw: bytes


class Reader:
    def __init__(self, data: bytes, pos: int, end: int, budget: Budget):
        self.data, self.pos, self.end, self.budget = data, pos, end, budget

    def space(self) -> None:
        self.pos = SPACE.match(self.data, self.pos, self.end).end()

    def take(self, by: bytes) -> bool:
        if self.data.startswith(by, self.pos, self.end):
            self.pos += len(by)
            return True
        return False

    def token(self, expression):
        m = expression.match(self.data, self.pos, self.end)
        if m is None:
            return None
        need(m.end() == self.end or self.data[m.end()] in DELIM)
        self.pos = m.end()
        return m

    def name(self) -> Name:
        m = self.token(NAME)
        need(m is not None)
        return Name(m[0][1:].decode("ascii"))

    def number(self):
        m = self.token(NUM)
        need(m is not None and len(m[0]) <= 12)
        value = Decimal(m[0].decode("ascii")) if b"." in m[0] else int(m[0])
        need(abs(value) <= MIB)
        return value

    def value(self, depth: int = 0):
        self.space()
        self.budget.visit()
        need(depth <= 16 and self.pos < self.end)
        if self.take(b"<<"):
            need(depth < 16)
            out = {}
            self.space()
            while not self.take(b">>"):
                need(len(out) < 64)
                self.budget.visit()
                key = self.name().value
                need(key not in out)
                out[key] = self.value(depth + 1)
                self.space()
            return out
        if self.take(b"["):
            need(depth < 16)
            values = []
            self.space()
            while not self.take(b"]"):
                need(len(values) < 64)
                values.append(self.value(depth + 1))
                self.space()
            return values
        if self.data[self.pos] == 47:
            return self.name()
        m = self.token(REF)
        if m is not None:
            n = int(m[1])
            need(n <= 256)
            return Ref(n)
        return self.number()


def _inflate(raw: bytes, compressed: bool, budget: Budget) -> bytes:
    cap = min(MAX_STREAM, MAX_TOTAL - budget.decoded, len(raw) * 20)
    need(cap > 0)
    if not compressed:
        need(len(raw) <= cap)
        out = raw
    else:
        z = zlib.decompressobj(zlib.MAX_WBITS)
        try:
            out = z.decompress(raw, cap + 1)
        except zlib.error:
            raise Rejected("PROFILE_REFUSED") from None
        need(len(out) <= cap and z.eof and not z.unused_data and not z.unconsumed_tail)
    need(bool(out))
    budget.decoded += len(out)
    return out


def _physical(data: bytes, budget: Budget):
    need(type(data) is bytes and 0 < len(data) <= MIB and data.startswith(HEADER))
    tail = re.search(rb"\nstartxref\n([1-9][0-9]{0,6})\n%%EOF\n\Z", data[-64:])
    need(tail is not None)
    xref = int(tail[1])
    need(len(HEADER) < xref < len(data))
    x = Reader(data, xref, len(data), budget)
    need(x.take(b"xref\n0 "))
    m = re.compile(rb"([1-9][0-9]{0,2})\n").match(data, x.pos)
    need(m is not None)
    size = int(m[1])
    need(2 <= size <= 257)
    x.pos = m.end()
    need(x.take(b"0000000000 65535 f \n"))
    offsets = []
    for _ in range(size - 1):
        budget.visit()
        m = XOFF.match(data, x.pos)
        need(m is not None)
        off = int(m[1])
        need(len(HEADER) <= off < xref and (not offsets or offsets[-1] < off))
        x.pos = m.end()
        offsets.append(off)
    need(offsets[0] == len(HEADER) and x.take(b"trailer\n"))
    trailer = x.value()
    need(type(trailer) is dict and set(trailer) == {"Size", "Root"})
    need(
        type(trailer["Size"]) is int
        and trailer["Size"] == size
        and type(trailer["Root"]) is Ref
    )
    need(x.take(f"\nstartxref\n{xref}\n%%EOF\n".encode()) and x.pos == len(data))
    objs = {}
    stream_count = 0
    for idx, (start, end) in enumerate(
        zip(offsets, offsets[1:] + [xref], strict=True), 1
    ):
        budget.visit()
        r = Reader(data, start, end, budget)
        need(r.take(f"{idx} 0 obj\n".encode()))
        value = r.value()
        need(type(value) is dict)
        if r.take(b"\nstream\n"):
            stream_count += 1
            need(stream_count <= 32)
            need(set(value) in ({"Length"}, {"Length", "Filter"}))
            need(type(value["Length"]) is int and 0 < value["Length"] <= MAX_STREAM)
            need("Filter" not in value or value["Filter"] == Name("FlateDecode"))
            n = value["Length"]
            need(r.pos + n <= end)
            raw = data[r.pos : r.pos + n]
            value = Stream(value, r.pos, raw)
            r.pos += n
            need(r.take(b"\nendstream"))
        need(r.take(b"\nendobj\n") and r.pos == end)
        objs[idx] = value
    return trailer, offsets, objs


def _content(data: bytes, fonts: dict, budget: Budget) -> None:
    reader = Reader(data, 0, len(data), budget)
    args = []
    in_text = False
    font = None
    local_ops = local_tokens = local_shows = 0
    while True:
        reader.space()
        if reader.pos == reader.end:
            break
        budget.visit()
        budget.tokens += 1
        local_tokens += 1
        need(local_tokens <= 16384 and budget.tokens <= 100_000)
        if reader.take(b"("):
            end = data.find(b")", reader.pos, min(reader.pos + 1025, reader.end))
            need(end > reader.pos)
            value = data[reader.pos : end]
            need(all(32 <= c <= 126 and c not in b"()\\" for c in value))
            reader.pos = end + 1
            args.append(value)
        elif data[reader.pos] == 47:
            args.append(reader.name())
        elif data[reader.pos] in b"-0123456789":
            value = reader.number()
            need(abs(value) <= 10000)
            args.append(value)
        else:
            m = reader.token(OPER)
            need(m is not None)
            op = m[0]
            local_ops += 1
            budget.ops += 1
            need(local_ops <= 4096 and budget.ops <= 32768)
            if op == b"BT":
                need(not in_text and not args)
                in_text, font = True, None
            else:
                need(in_text)
                if op == b"ET":
                    need(not args)
                    in_text, font = False, None
                elif op == b"Tf":
                    need(
                        len(args) == 2
                        and type(args[0]) is Name
                        and args[0].value in fonts
                    )
                    need(type(args[1]) in (int, Decimal) and args[1] > 0)
                    font = args[0]
                elif op == b"Tj":
                    need(font is not None and len(args) == 1 and type(args[0]) is bytes)
                    local_shows += 1
                    budget.shows += 1
                    budget.text += len(args[0])
                    need(budget.shows <= 2048 and budget.text <= MAX_TOTAL)
                else:
                    need(len(args) == {b"Td": 2, b"TL": 1, b"Tm": 6, b"T*": 0}[op])
                    need(all(type(v) in (int, Decimal) for v in args))
            args.clear()
        need(len(args) <= 6)
    need(not in_text and not args and local_shows > 0)


def _graph(trailer, objs, budget):
    seen = set()

    def at(ref, keys, kind):
        budget.visit()
        need(type(ref) is Ref and ref.number in objs and ref.number not in seen)
        seen.add(ref.number)
        value = objs[ref.number]
        need(type(value) is dict and set(value) == keys and value["Type"] == Name(kind))
        return value

    root = at(trailer["Root"], {"Type", "Pages"}, "Catalog")
    pages_ref = root["Pages"]
    pages = at(pages_ref, {"Type", "Kids", "Count"}, "Pages")
    children = pages["Kids"]
    need(type(children) is list and type(pages["Count"]) is int)
    need(1 <= len(children) == pages["Count"] <= 16)
    font_ids = set()
    members = []
    for ordinal, child in enumerate(children, 1):
        page = at(
            child, {"Type", "Parent", "MediaBox", "Resources", "Contents"}, "Page"
        )
        need(page["Parent"] == pages_ref)
        box = page["MediaBox"]
        need(type(box) is list and len(box) == 4)
        need(all(type(x) in (Decimal, int) and abs(x) <= 10000 for x in box))
        need(box[0] < box[2] and box[1] < box[3])
        resources = page["Resources"]
        need(type(resources) is dict and set(resources) == {"Font"})
        fonts = resources["Font"]
        need(type(fonts) is dict and 1 <= len(fonts) <= 8)
        for alias, ref in fonts.items():
            budget.visit()
            need(FONT.fullmatch(alias) and type(ref) is Ref)
            if ref.number not in font_ids:
                font = at(ref, {"Type", "Subtype", "BaseFont"}, "Font")
                need(font["Subtype"] == Name("Type1"))
                need(
                    font["BaseFont"]
                    in (Name("Helvetica"), Name("Courier"), Name("Times-Roman"))
                )
                font_ids.add(ref.number)
        streams = page["Contents"]
        if type(streams) is Ref:
            streams = [streams]
        need(type(streams) is list and 1 <= len(streams) <= 2)
        for ref in streams:
            budget.visit()
            need(type(ref) is Ref and ref.number in objs and ref.number not in seen)
            s = objs[ref.number]
            need(type(s) is Stream)
            seen.add(ref.number)
            decoded = _inflate(s.raw, "Filter" in s.attrs, budget)
            _content(decoded, fonts, budget)
            members.append(Member(ref.number, ordinal, s.start, s.raw, decoded))
    need(seen == set(objs))
    return children, sorted(members, key=lambda x: x.number)


def _compare(q, v, budget, depth=0):
    budget.visit()
    need(depth <= 16)
    if type(v) is Ref:
        need(
            isinstance(q, pikepdf.Object)
            and q.is_indirect
            and q.objgen == (v.number, 0)
        )
    elif isinstance(q, pikepdf.Object) and q.is_indirect:
        raise Rejected("PROFILE_REFUSED")
    elif type(v) is Name:
        need(isinstance(q, pikepdf.Name) and str(q) == "/" + v.value)
    elif type(v) in (int, Decimal):
        need(type(q) in (int, Decimal) and q == v)
    elif type(v) is list:
        need(isinstance(q, pikepdf.Array) and len(q) == len(v))
        for a, b in zip(q, v, strict=True):
            _compare(a, b, budget, depth + 1)
    else:
        _dictionary(q, v, budget, depth)


def _dictionary(q, v, budget, depth=0):
    budget.visit()
    need(isinstance(q, pikepdf.Dictionary) and type(v) is dict)
    need(set(q.keys()) == {"/" + k for k in v})
    for k, item in v.items():
        _compare(q["/" + k], item, budget, depth + 1)


def inspect(data: bytes) -> tuple[int, list[Member]]:
    """Internal sandbox child entry; never call on arbitrary bytes outside it."""
    need((pikepdf.__version__, pikepdf.__libqpdf_version__) == PINS)
    budget = Budget()
    trailer, offsets, objects = _physical(data, budget)
    pages, members = _graph(trailer, objects, budget)
    by_id = {m.number: m for m in members}
    with pikepdf.Pdf.open(io.BytesIO(data), attempt_recovery=False) as doc:
        need(doc.pdf_version == "1.4" and not doc.is_encrypted)
        _dictionary(doc.trailer, trailer, budget)
        xref = doc.get_xref_table()
        need(set(xref) == {(i, 0) for i in objects})
        need([p.obj.objgen for p in doc.pages] == [(p.number, 0) for p in pages])
        for i, v in objects.items():
            entry = xref[i, 0]
            need(entry.type == 1 and entry.offset == offsets[i - 1])
            q = doc.get_object((i, 0))
            need(q.objgen == (i, 0))
            if isinstance(v, Stream):
                need(isinstance(q, pikepdf.Stream))
                _dictionary(q.stream_dict, v.attrs, budget)
                need(q.read_raw_bytes() == v.raw and q.read_bytes() == by_id[i].decoded)
            else:
                _dictionary(q, v, budget)
        need(not doc.get_warnings())
    return len(pages), members
