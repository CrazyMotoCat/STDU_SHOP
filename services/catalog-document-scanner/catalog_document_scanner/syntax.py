"""Independent bounded physical PDF grammar; pikepdf is the second parser.

Do not use regular-expression scans of arbitrary PDF content for action detection.
This reader covers every top-level object span, dictionary key (decoded name),
and object-stream payload; no repair, alternate xref or hidden objects.
"""
from __future__ import annotations

import base64
import re
import zlib
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from .common import (
    Budget, MAX_DEPTH, MAX_OBJECTS, MAX_STREAM, invalid, unsupported,
    resource_limit, encrypted,
)

WS = b"\x00\t\n\x0c\r "
ASCII_TAIL = b" \t\r\n\x0b\x0c"
DELIMITERS = b"()<>[]{}/%"
NUM_RE = re.compile(rb"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)\Z")
INT_RE = re.compile(rb"[0-9]+\Z")
WORD_RE = re.compile(rb"[^\x00\t\n\x0c\r ()<>\[\]{}/%]+")
NEWLINE = re.compile(rb"[\r\n]")
HEX = frozenset(b"0123456789abcdefABCDEF")
NAME_RE = re.compile(rb"#[0-9A-Fa-f]{2}")
EOF_RE = re.compile(rb"(?:^|[\r\n])startxref[\r\n \t]+([0-9]{1,10})[\r\n \t]+%%EOF\Z")


class Name(str):
    pass


@dataclass(frozen=True)
class Ref:
    number: int
    generation: int

    @property
    def key(self):
        return self.number, self.generation


@dataclass
class Stream:
    attrs: dict[str, object]
    raw: bytes
    decoded: bytes | None = None
    jpeg: bool = False


class Lexer:
    def __init__(self, data: bytes, budget: Budget, pos: int = 0, end: int | None = None, *, physical: bool = False):
        self.data = data
        self.budget = budget
        self.pos = pos
        self.end = len(data) if end is None else end
        self.physical = physical

    def skip(self, *, gap: bool = False):
        d = self.data
        while self.pos < self.end:
            c = d[self.pos]
            if c in WS:
                self.pos += 1
            elif c == 37:  # comment
                start = self.pos
                match = NEWLINE.search(d, self.pos, self.end)
                self.pos = match.start() if match else self.end
                # A physical boundary must not terminate a comment or hide
                # an indexed object inside it. The PDF header is handled separately.
                if (gap and match is None) or (match is None and self.end < len(d) and d[self.end] not in b"\r\n"):
                    invalid()
                if (gap or self.physical) and (d.startswith(b"%PDF-", start) or d.startswith(b"%%EOF", start)):
                    unsupported()
            else:
                break

    def done(self):
        self.skip()
        return self.pos == self.end

    def peek(self, value: bytes):
        self.skip()
        if not self.data.startswith(value, self.pos, self.end):
            return False
        end = self.pos + len(value)
        return end == self.end or self.data[end] in WS + DELIMITERS

    def word(self) -> bytes:
        self.skip()
        self.budget.visit()
        m = WORD_RE.match(self.data, self.pos, self.end)
        if not m:
            invalid()
        self.pos = m.end()
        if self.pos==self.end<len(self.data) and self.data[self.pos] not in WS+DELIMITERS:
            invalid()
        if len(m.group()) > 256:
            resource_limit()
        return m.group()

    def expect(self, value: bytes):
        if self.word() != value:
            invalid()

    def unsigned(self) -> int:
        b = self.word()
        if not INT_RE.fullmatch(b) or len(b) > 10:
            invalid()
        return int(b)

    def name(self) -> Name:
        d = self.data
        assert d[self.pos] == 47
        self.pos += 1
        m = WORD_RE.match(d, self.pos, self.end)
        if not m:
            unsupported()
        raw = m.group()
        self.pos = m.end()
        if self.pos==self.end<len(self.data) and self.data[self.pos] not in WS+DELIMITERS:
            invalid()
        if len(raw) > 3 * 128:
            unsupported()
        if b"#" in raw:
            if b"#" in NAME_RE.sub(b"", raw):
                invalid()
            raw = NAME_RE.sub(lambda x: bytes([int(x.group()[1:], 16)]), raw)
        if not raw or len(raw) > 128 or any(c < 33 or c > 126 for c in raw):
            unsupported()
        return Name(raw.decode("ascii"))

    def string(self) -> bytes:
        d = self.data
        self.pos += 1
        depth = 1
        result = bytearray()
        while self.pos < self.end:
            c = d[self.pos]
            self.pos += 1
            if c == 92:
                if self.pos >= self.end:
                    invalid()
                c = d[self.pos]
                self.pos += 1
                if c in b"nrtbf":
                    result.append({110: 10, 114: 13, 116: 9, 98: 8, 102: 12}[c])
                elif c in b"\r\n":
                    if c == 13 and self.pos < self.end and d[self.pos] == 10:
                        self.pos += 1
                elif 48 <= c <= 55:
                    start = self.pos - 1
                    for _ in range(2):
                        if self.pos < self.end and 48 <= d[self.pos] <= 55:
                            self.pos += 1
                        else:
                            break
                    result.append(int(d[start:self.pos], 8) & 255)
                else:
                    result.append(c)
            elif c == 40:
                depth += 1
                if depth > MAX_DEPTH:
                    resource_limit()
                result.append(c)
            elif c == 41:
                depth -= 1
                if depth == 0:
                    return bytes(result)
                result.append(c)
            elif c == 13:
                if self.pos < self.end and d[self.pos] == 10:
                    self.pos += 1
                result.append(10)
            else:
                result.append(c)
            if len(result) > 1024 * 1024:
                resource_limit()
        invalid()

    def hex_string(self) -> bytes:
        start = self.pos + 1
        end = self.data.find(b">", start, self.end)
        if end == -1:
            invalid()
        if end - start > 3 * 1024 * 1024:
            resource_limit()
        digits = bytes(c for c in self.data[start:end] if c not in WS)
        if any(c not in HEX for c in digits):
            invalid()
        self.pos = end + 1
        if len(digits) % 2:
            digits += b"0"
        if len(digits) > 2 * 1024 * 1024:
            resource_limit()
        return bytes.fromhex(digits.decode("ascii"))

    def value(self, depth: int = 0, *, references: bool = True, operators: bool = False):
        self.skip()
        if self.pos >= self.end:
            invalid()
        self.budget.visit()
        if depth > MAX_DEPTH:
            resource_limit()
        d, p = self.data, self.pos
        c = d[p]
        if c == 47:
            return self.name()
        if c == 40:
            return self.string()
        if c == 60 and d.startswith(b"<<", p, self.end):
            self.pos += 2
            result = {}
            while True:
                self.skip()
                if d.startswith(b">>", self.pos, self.end):
                    self.pos += 2
                    return result
                if self.pos >= self.end or d[self.pos] != 47:
                    invalid()
                key = str(self.name())
                if key in result:
                    invalid()
                result[key] = self.value(depth + 1, references=references)
        if c == 60:
            return self.hex_string()
        if c == 91:
            self.pos += 1
            result = []
            while True:
                self.skip()
                if self.pos < self.end and d[self.pos] == 93:
                    self.pos += 1
                    return result
                result.append(self.value(depth + 1, references=references))
        word = self.word()
        if word == b"true":
            return True
        if word == b"false":
            return False
        if word == b"null":
            return None
        if NUM_RE.fullmatch(word):
            if len(word) > 48:
                resource_limit()
            try:
                num = Decimal(word.decode("ascii")) if b"." in word else int(word)
            except (InvalidOperation, ValueError):
                invalid()
            if abs(num) > 10**12:
                unsupported()
            if references and type(num) is int and 0 < num <= MAX_OBJECTS:
                old = self.pos
                self.skip()
                m = WORD_RE.match(d, self.pos, self.end)
                if m and INT_RE.fullmatch(m.group()) and len(m.group()) <= 5:
                    self.pos = m.end()
                    if self.peek(b"R"):
                        self.expect(b"R")
                        gen = int(m.group())
                        if gen > 65534:
                            invalid()
                        return Ref(num, gen)
                self.pos = old
            return num
        if operators:
            # Distinct from PDF strings, names and numeric operands.
            return Word(word.decode("ascii", "strict"))
        invalid()


class Word(str):
    pass


def dict_keys(d, required, allowed):
    if not isinstance(d, dict) or not set(required).issubset(d) or not set(d).issubset(allowed):
        unsupported()


def integer(v, lo=0, hi=MAX_OBJECTS):
    if type(v) is not int or not lo <= v <= hi:
        invalid()
    return v


def _bounded_flate(raw: bytes, limit: int) -> bytes:
    try:
        decoder = zlib.decompressobj()
        out = decoder.decompress(raw, limit + 1)
        if len(out) > limit or decoder.unconsumed_tail:
            resource_limit()
        if not decoder.eof or decoder.unused_data:
            invalid()
        return out
    except zlib.error:
        invalid()


def _ascii85(raw: bytes, limit: int) -> bytes:
    compact = bytes(c for c in raw if c not in WS)
    if not compact.endswith(b"~>") or compact.startswith(b"<~"):
        invalid()
    content = compact[:-2]
    if any(not (33 <= c <= 117 or c == 122) for c in content):
        invalid()
    zeros = content.count(b"z")
    groups, trailing = divmod(len(content)-zeros,5)
    if trailing==1:
        invalid()
    if zeros*4+groups*4+max(0,trailing-1)>limit:
        resource_limit()
    try:
        return base64.a85decode(compact, adobe=True, foldspaces=False, ignorechars=b"")
    except (ValueError, OverflowError):
        invalid()


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c


def _predict(data: bytes, params: dict) -> bytes:
    dict_keys(params, (), {"Predictor", "Columns", "Colors", "BitsPerComponent"})
    predictor = integer(params.get("Predictor", 1), 1, 15)
    cols = integer(params.get("Columns", 1), 1, 25_000_000)
    colors = integer(params.get("Colors", 1), 1, 4)
    bpc = integer(params.get("BitsPerComponent", 8), 1, 16)
    if bpc not in (1, 2, 4, 8, 16):
        unsupported()
    if predictor == 1:
        return data
    row_size = (cols * colors * bpc + 7) // 8
    stride = (colors * bpc + 7) // 8
    if row_size > MAX_STREAM:
        resource_limit()
    if predictor == 2:
        if bpc not in (8, 16) or len(data) % row_size:
            unsupported()
        out = bytearray(data)
        for start in range(0, len(out), row_size):
            if bpc == 8:
                for i in range(start + colors, start + row_size):
                    out[i] = (out[i] + out[i - colors]) & 255
            else:
                for i in range(start + stride, start + row_size, 2):
                    a = (out[i] << 8) | out[i + 1]
                    b = (out[i - stride] << 8) | out[i - stride + 1]
                    value = (a + b) & 65535
                    out[i], out[i + 1] = value >> 8, value & 255
        return bytes(out)
    if predictor not in range(10, 16) or len(data) % (row_size + 1):
        invalid()
    out = bytearray()
    last = bytearray(row_size)
    for start in range(0, len(data), row_size + 1):
        kind = data[start]
        if kind > 4 or (predictor != 15 and kind != predictor - 10):
            invalid()
        row = bytearray(data[start + 1:start + 1 + row_size])
        if kind:
            for i, value in enumerate(row):
                left = row[i - stride] if i >= stride else 0
                above = last[i]
                upper_left = last[i - stride] if i >= stride else 0
                val = left if kind == 1 else above if kind == 2 else (left + above) // 2 if kind == 3 else _paeth(left, above, upper_left)
                row[i] = (value + val) & 255
        out.extend(row)
        last = row
    return bytes(out)


def decode_stream(stream: Stream, budget: Budget) -> bytes:
    if stream.decoded is not None:
        return stream.decoded
    d = stream.attrs
    filters = d.get("Filter", [])
    if isinstance(filters, Name):
        filters = [filters]
    if not isinstance(filters, list) or len(filters) > 3 or any(not isinstance(f, Name) for f in filters):
        unsupported()
    if "Filter" in d and not filters:
        invalid()
    parms = d.get("DecodeParms")
    if parms is None:
        parms = [None] * len(filters)
    elif isinstance(parms, dict) and len(filters) == 1:
        parms = [parms]
    elif not isinstance(parms, list) or len(parms) != len(filters):
        unsupported()
    data = stream.raw
    for i, (f, param) in enumerate(zip(filters, parms, strict=True)):
        if f == "FlateDecode":
            data = _bounded_flate(data,min(MAX_STREAM,128*1024*1024-budget.decoded))
            if param is not None:
                if not isinstance(param, dict):
                    unsupported()
                data = _predict(data, param)
        elif f == "ASCII85Decode":
            if param not in (None, {}):
                unsupported()
            data = _ascii85(data,min(MAX_STREAM,128*1024*1024-budget.decoded))
        elif f == "DCTDecode":
            if i != len(filters) - 1 or param not in (None, {}):
                unsupported()
            stream.jpeg = True
        else:
            unsupported()
        if len(data) > MAX_STREAM:
            resource_limit()
        if i < len(filters) - 1:
            budget.stream(len(data))
    budget.stream(len(data))
    stream.decoded = data
    return data


@dataclass(frozen=True)
class XrefEntry:
    kind: int
    field2: int
    field3: int


@dataclass
class Physical:
    version: str
    xref: dict[int, XrefEntry]
    objects: dict[tuple[int, int], object]
    trailer: dict[str, object]
    structural: set[tuple[int, int]]
    budget: Budget

    def lookup(self, ref: Ref):
        if ref.key not in self.objects:
            invalid()
        return self.objects[ref.key]


def _parse_indirect(data, offset, end, budget, *, resolve_length=None):
    lx = Lexer(data, budget, offset, end, physical=True)
    if data[offset] not in b"0123456789":
        invalid()
    number, gen = lx.unsigned(), lx.unsigned()
    integer(number, 1, MAX_OBJECTS)
    integer(gen, 0, 65534)
    lx.expect(b"obj")
    value = lx.value()
    if lx.peek(b"stream"):
        if not isinstance(value, dict) or "Length" not in value:
            invalid()
        lx.expect(b"stream")
        if data.startswith(b"\r\n", lx.pos, end):
            lx.pos += 2
        elif data.startswith(b"\n", lx.pos, end):
            lx.pos += 1
        else:
            invalid()
        length = value["Length"]
        if isinstance(length, Ref):
            if not resolve_length:
                unsupported()
            length = resolve_length(length)
        integer(length, 0, MAX_STREAM)
        last = lx.pos + length
        if last > end:
            invalid()
        raw = data[lx.pos:last]
        lx.pos = last
        # The stream's declared byte extent must lead to the endstream token,
        # not a comment or another hidden object.
        if data.startswith(b"\r\n", lx.pos, end):
            lx.pos += 2
        elif lx.pos < end and data[lx.pos] in b"\r\n":
            lx.pos += 1
        # Some conforming writers include the final EOL in Length.
        elif not raw.endswith((b"\r", b"\n")):
            invalid()
        if not data.startswith(b"endstream", lx.pos, end):
            invalid()
        lx.expect(b"endstream")
        value = Stream(value, raw)
    lx.expect(b"endobj")
    return (number, gen), value, lx.pos


def _trailer(d):
    if "Encrypt" in d:
        encrypted()
    if "Prev" in d or "XRefStm" in d or "Linearized" in d:
        unsupported()
    if not isinstance(d.get("Root"), Ref):
        invalid()
    return integer(d.get("Size"), 2, MAX_OBJECTS + 1)


def _classic(data, at, stop, budget):
    lx = Lexer(data, budget, at, stop, physical=True)
    lx.expect(b"xref")
    entries = {}
    while not lx.peek(b"trailer"):
        first, count = lx.unsigned(), lx.unsigned()
        if count <= 0 or first + count > MAX_OBJECTS + 1:
            resource_limit()
        for num in range(first, first + count):
            offset, gen, flag = lx.word(), lx.word(), lx.word()
            if len(offset) != 10 or len(gen) != 5 or not INT_RE.fullmatch(offset) or not INT_RE.fullmatch(gen) or flag not in (b"n", b"f") or num in entries:
                invalid()
            entries[num] = XrefEntry(1 if flag == b"n" else 0, int(offset), int(gen))
    lx.expect(b"trailer")
    t = lx.value()
    if not isinstance(t, dict):
        invalid()
    size = _trailer(t)
    dict_keys(t, {"Root", "Size"}, {"Root", "Size", "Info", "ID"} )
    lx.skip(gap=True)
    if lx.pos != stop or set(entries) != set(range(size)):
        invalid()
    return entries, t, None


def _xref_stream(data, at, stop, budget):
    key, stream, end = _parse_indirect(data, at, stop, budget)
    if not isinstance(stream, Stream) or stream.attrs.get("Type") != Name("XRef") or key[1]:
        invalid()
    d = stream.attrs
    size = _trailer(d)
    dict_keys(d, {"Type", "W", "Size", "Root", "Length"}, {"Type", "W", "Size", "Root", "Info", "ID", "Length", "Filter", "DecodeParms", "Index"})
    w, index = d["W"], d.get("Index", [0, size])
    if not isinstance(w, list) or len(w) != 3 or not isinstance(index, list) or len(index) % 2 or not index:
        invalid()
    widths = [integer(v, 0, 8) for v in w]
    stride = sum(widths)
    if stride <= 0:
        invalid()
    numbers = []
    for i in range(0, len(index), 2):
        first, count = integer(index[i], 0, size - 1), integer(index[i + 1], 1, size)
        if first + count > size:
            invalid()
        numbers.extend(range(first, first + count))
        if len(numbers) > MAX_OBJECTS + 1:
            resource_limit()
    if numbers != list(range(size)):
        invalid()
    decoded = decode_stream(stream, budget)
    if stream.jpeg or len(decoded) != len(numbers) * stride:
        invalid()
    entries = {}
    pos = 0
    for num in numbers:
        values = []
        for width in widths:
            values.append(int.from_bytes(decoded[pos:pos + width], "big"))
            pos += width
        if widths[0] == 0:
            values[0] = 1
        entry = XrefEntry(*values)
        if entry.kind not in (0, 1, 2):
            unsupported()
        entries[num] = entry
    lx = Lexer(data, budget, end, stop)
    lx.skip(gap=True)
    if lx.pos != stop or entries.get(key[0]) != XrefEntry(1, at, key[1]):
        invalid()
    return entries, d, (key, stream, end)


def parse_physical(data: bytes) -> Physical:
    budget = Budget()
    if not re.match(rb"%PDF-1\.[3-7](?:\r\n|\r|\n)", data):
        invalid()
    version = data[5:8].decode("ascii")
    header_end = 10 if data.startswith(b"\r\n", 8) else 9
    trimmed = data.rstrip(ASCII_TAIL)
    tail_start = max(header_end, len(trimmed) - 128)
    match = EOF_RE.search(trimmed, tail_start)
    if not match:
        invalid()
    # match begins with EOL before startxref; include earlier whitespace only.
    startxref_token = match.start() + (1 if trimmed[match.start()] in b"\n\r" else 0)
    xref_at = int(match.group(1))
    if not header_end <= xref_at < startxref_token:
        invalid()
    if data.startswith(b"xref", xref_at):
        entries, trailer, xr = _classic(data, xref_at, startxref_token, budget)
        physical_end = xref_at
    else:
        if version < "1.5":
            unsupported()
        entries, trailer, xr = _xref_stream(data, xref_at, startxref_token, budget)
        physical_end = startxref_token
    # In a strictly single-revision document no historical free-list chain
    # should exist. Qpdf's XRef stream may encode the object0 generation as
    # zero when /W[2] is too narrow; classical xref requires exact 65535.
    zero=entries.get(0)
    if zero is None or zero.kind!=0 or zero.field2!=0:
        invalid()
    if xr:
        widths=trailer["W"]
        expected_gen=65535 if widths[2]>=2 else 0
        if zero.field3 not in (expected_gen,):
            invalid()
    elif zero.field3!=65535:
        invalid()
    if any(n!=0 and e.kind==0 for n,e in entries.items()):
        unsupported()
    objects: dict[tuple[int, int], object] = {}
    structural: set[tuple[int, int]] = set()
    length_refs: set[tuple[int, int]] = set()
    physical_entries = []
    for num, e in entries.items():
        budget.visit()
        if e.kind == 1:
            if num == 0 or not header_end <= e.field2 <= xref_at or not 0 <= e.field3 <= 65534:
                invalid()
            physical_entries.append((e.field2, (num, e.field3)))
        elif e.kind == 2:
            if not xr or num == 0 or not 1 <= e.field2 <= MAX_OBJECTS or not 0 <= e.field3 < MAX_OBJECTS:
                invalid()
        elif e.kind != 0:
            invalid()
    physical_entries.sort()
    if len(physical_entries) > MAX_OBJECTS or len({o for o, _ in physical_entries}) != len(physical_entries):
        invalid()
    limits = {key: (off, physical_entries[i + 1][0] if i + 1 < len(physical_entries) else physical_end)
              for i, (off, key) in enumerate(physical_entries)}

    def resolve_length(ref):
        if ref.key not in limits:
            unsupported()
        if ref.key in objects:
            return integer(objects[ref.key], 0, MAX_STREAM)
        a, b = limits[ref.key]
        key, val, _ = _parse_indirect(data, a, b, budget)
        if key != ref.key:
            invalid()
        return integer(val, 0, MAX_STREAM)

    gap = header_end
    for off, key in physical_entries:
        lx = Lexer(data, budget, gap, off)
        lx.skip(gap=True)
        if lx.pos != off:
            invalid()
        bound = limits[key][1]
        if xr and key == xr[0]:
            parsed_key, value, end = xr
            structural.add(key)
        else:
            parsed_key, value, end = _parse_indirect(data, off, bound, budget, resolve_length=resolve_length)
        if parsed_key != key or key in objects or end > bound:
            invalid()
        if isinstance(value, Stream) and isinstance(value.attrs.get("Length"), Ref):
            length_refs.add(value.attrs["Length"].key)
        objects[key] = value
        gap = end
    lx = Lexer(data, budget, gap, physical_end)
    lx.skip(gap=True)
    if lx.pos != physical_end:
        invalid()

    for key, value in list(objects.items()):
        if not isinstance(value, Stream) or value.attrs.get("Type") != Name("ObjStm"):
            continue
        if not xr or key[1]:
            unsupported()
        d = value.attrs
        dict_keys(d, {"Type", "Length", "N", "First"}, {"Type", "Length", "Filter", "DecodeParms", "N", "First"})
        n = integer(d["N"], 1, MAX_OBJECTS)
        decoded = decode_stream(value, budget)
        first = integer(d["First"], 1, len(decoded))
        if value.jpeg:
            invalid()
        head = Lexer(decoded, budget, 0, first)
        pairs = [(head.unsigned(), head.unsigned()) for _ in range(n)]
        if not head.done() or len({number for number, _ in pairs}) != n or pairs[0][1] != 0:
            invalid()
        offsets = [offset for _, offset in pairs]
        if offsets != sorted(set(offsets)) or offsets[-1] >= len(decoded) - first:
            invalid()
        for i, (number, offset) in enumerate(pairs):
            objkey = (number, 0)
            if number <= 0 or entries.get(number) != XrefEntry(2, key[0], i) or objkey in objects:
                invalid()
            end = first + offsets[i + 1] if i + 1 < len(offsets) else len(decoded)
            lex = Lexer(decoded, budget, first + offset, end)
            objects[objkey] = lex.value()
            if not lex.done():
                invalid()
        structural.add(key)

    expected = {(n, e.field3 if e.kind == 1 else 0) for n, e in entries.items() if e.kind in (1, 2)}
    if expected != set(objects) or len(objects) > MAX_OBJECTS:
        invalid()
    for key in length_refs:
        integer(objects.get(key), 0, MAX_STREAM)
    structural.update(length_refs)
    return Physical(version, entries, objects, trailer, structural, budget)
