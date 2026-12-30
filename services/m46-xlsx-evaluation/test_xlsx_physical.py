"""Conformance of the primary model alone. All originals are generated in memory.

These tests do not invoke a scanner, read a user document, certify the
independent model or create any processing right.
"""

from __future__ import annotations

import hashlib
import io
import struct
import unittest
import zipfile
import zlib

from xlsx_fixtures import RECIPES, build_fixture, expected_manifest, expected_parts
from xlsx_grammar import Budget, ProfileRefusal, _Xml
from xlsx_physical import _decode, evaluate, evaluate_with_members

_SHEET = "xl/worksheets/sheet1.xml"
_WB = "xl/workbook.xml"
_REL = "xl/_rels/workbook.xml.rels"
_CT = "[Content_Types].xml"
_NS = b"http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def _parts(recipe: str = "e2e07-store") -> dict[str, bytes]:
    return dict(expected_parts(recipe))


def _zip(parts: dict[str, bytes], *, method: int = 0) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", allowZip64=False) as archive:
        for path, body in parts.items():
            info = zipfile.ZipInfo(path, date_time=(2024, 2, 29, 23, 59, 58))
            info.create_system = 0
            info.create_version = info.extract_version = 20
            info.external_attr = 0x20
            info.compress_type = method
            archive.writestr(info, body)
    return buf.getvalue()


def _worksheet(rows: bytes) -> bytes:
    return b'<worksheet xmlns="' + _NS + b'"><sheetData>' + rows + b"</sheetData></worksheet>"


def _with_rows(rows: bytes) -> bytes:
    parts = _parts()
    parts[_SHEET] = _worksheet(rows)
    return _zip(parts)


def _with_cell(nodes: bytes) -> bytes:
    return _with_rows(b'<row r="17">' + nodes + b"</row>")


def _inline(text: bytes, space: bytes = b"") -> bytes:
    return b'<c r="B17" t="inlineStr"><is><t' + space + b">" + text + b"</t></is></c>"


class PhysicalConformance(unittest.TestCase):
    def denied(self, source: bytes) -> None:
        before = hashlib.sha256(source).digest()
        with self.assertRaises(ProfileRefusal) as exc:
            evaluate_with_members(source)
        self.assertEqual(exc.exception.args, ("XLSX_TEXT_1_REFUSED",))
        self.assertEqual(before, hashlib.sha256(source).digest())

    def test_exact_complete_observations(self) -> None:
        for recipe in RECIPES:
            with self.subTest(recipe=recipe):
                source = build_fixture(recipe)
                observed, decoded = evaluate_with_members(source)
                self.assertEqual(observed, expected_manifest(recipe))
                self.assertEqual(decoded, tuple(body for _, body in expected_parts(recipe)))
                for m, body in zip(observed["members"], decoded, strict=True):
                    self.assertEqual(m["decodedSha256"], hashlib.sha256(body).hexdigest())
                    start, size = m["dataOffset"], m["packedSize"]
                    self.assertEqual(
                        m["packedSha256"], hashlib.sha256(source[start : start + size]).hexdigest()
                    )
                self.assertEqual(observed["sheets"][0]["rows"][2]["cells"][1]["value"], "00017")

    def test_physical_order_is_not_workbook_order(self) -> None:
        parts = dict(reversed(list(_parts().items())))
        observed, decoded = evaluate_with_members(_zip(parts, method=8))
        self.assertEqual(list(parts), [m["path"] for m in observed["members"]])
        self.assertEqual(tuple(parts.values()), decoded)
        self.assertEqual([s["name"] for s in observed["sheets"]], ["Panel A", "Panel B"])

    def test_complete_source_and_directory(self) -> None:
        src = build_fixture("e2e07-store")
        for sample in (b"", src[:21], src[:-1], src + b"\0", b" " + src):
            self.denied(sample)
        # EOCD fields: disk, directory disk, entry count on disk, total count,
        # directory length, directory offset, nonzero archive comment length.
        for offset, fmt, value in (
            (4, "H", 1),
            (6, "H", 1),
            (8, "H", 5),
            (10, "H", 33),
            (12, "I", 1),
            (16, "I", 0),
            (20, "H", 1),
        ):
            with self.subTest(offset=offset):
                x = bytearray(src)
                struct.pack_into("<" + fmt, x, len(x) - 22 + offset, value)
                self.denied(bytes(x))
        self.denied(src + b"x" * (1_048_577 - len(src)))

    def test_duplicate_local_and_central_metadata(self) -> None:
        src = build_fixture("e2e07-store")
        first = evaluate(src)["members"][0]
        central = first["centralOffset"]
        for displacement, fmt, value in (
            (4, "H", 3 << 8 | 20),
            (6, "H", 45),
            (8, "H", 8),
            (10, "H", 12),
            (12, "H", 31),
            (14, "H", 0),
            (16, "I", 0),
            (20, "I", 1),
            (24, "I", 1),
            (28, "H", 129),
            (30, "H", 1),
            (32, "H", 1),
            (34, "H", 1),
            (36, "H", 1),
            (38, "I", 0),
            (42, "I", 1),
        ):
            with self.subTest(central=displacement):
                x = bytearray(src)
                struct.pack_into("<" + fmt, x, central + displacement, value)
                self.denied(bytes(x))
        for displacement, fmt, value in (
            (4, "H", 45),
            (6, "H", 1),
            (8, "H", 8),
            (10, "H", 1),
            (12, "H", 0),
            (14, "I", 0),
            (18, "I", 1),
            (22, "I", 1),
            (26, "H", 1),
            (28, "H", 1),
        ):
            with self.subTest(local=displacement):
                x = bytearray(src)
                struct.pack_into("<" + fmt, x, displacement, value)
                self.denied(bytes(x))

    def test_actual_payload_and_dos_calendar(self) -> None:
        src = _zip(_parts())
        first = evaluate(src)["members"][0]
        corrupt = bytearray(src)
        corrupt[first["dataOffset"]] ^= 1
        self.denied(bytes(corrupt))
        central = first["centralOffset"]
        # Change the date/time in *both* matching headers, so agreement alone
        # cannot pass an invalid calendar or clock (2025 is not a leap year).
        for lo, cd, value in (
            (12, 14, (45 << 9) | (2 << 5) | 29),
            (12, 14, (44 << 9) | (4 << 5) | 31),
            (12, 14, 0),
            (10, 12, 24 << 11),
            (10, 12, 60 << 5),
            (10, 12, 30),
        ):
            x = bytearray(src)
            struct.pack_into("<H", x, lo, value)
            struct.pack_into("<H", x, central + cd, value)
            self.denied(bytes(x))
        for offset in (30, central + 46):
            x = bytearray(src)
            x[offset] = 0xFF
            self.denied(bytes(x))

    def test_complete_one_bounded_raw_deflate_stream(self) -> None:
        raw = bytes(range(251)) * 4
        expected_crc = zlib.crc32(raw)
        for level in (0, 1, 6, 9):
            c = zlib.compressobj(level=level, wbits=-15)
            packed = c.compress(raw[:251]) + c.flush(zlib.Z_SYNC_FLUSH)
            packed += c.compress(raw[251:]) + c.flush()
            self.assertEqual(_decode(8, packed, len(raw), expected_crc), raw)
            for data, size, crc in (
                (packed + b"\0", len(raw), expected_crc),
                (packed + packed, len(raw), expected_crc),
                (packed[:-1], len(raw), expected_crc),
                (packed, len(raw) - 1, expected_crc),
                (packed, len(raw) + 1, expected_crc),
                (packed, len(raw), expected_crc ^ 1),
            ):
                with self.assertRaises(ProfileRefusal):
                    _decode(8, data, size, crc)

    def test_no_unknown_graph_parts_or_mime_mismatch(self) -> None:
        parts = _parts()
        for path in (
            "xl/theme/theme1.xml",
            "xl/styles.xml",
            "xl/worksheets/sheet9.xml",
            "xl/../sheet1.xml",
        ):
            self.denied(_zip(parts | {path: b"<unused/>"}))
        for path in (_CT, "xl/worksheets/sheet1.xml", "_rels/.rels", "xl/workbook.xml"):
            self.denied(_zip({k: v for k, v in parts.items() if k != path}))
        for path, old, new in (
            (_CT, b".worksheet+xml", b".sharedStrings+xml"),
            (_CT, b'"rels"', b'"ReLs"'),
            (_REL, b"Target=", b'TargetMode="External" Target='),
            (_REL, b"worksheets/sheet1.xml", b"../worksheets/sheet1.xml"),
            (_REL, b"rId2", b"rId1"),
            (_WB, b"Panel B", b"pANeL a"),
            (_WB, b"Panel A", b" Panel A"),
            (_WB, b"Panel A", b"A_x0042_"),
            (_WB, b'name="Panel B"', b'state="hidden" name="Panel B"'),
        ):
            with self.subTest(path=path, old=old):
                self.assertIn(old, parts[path])
                self.denied(_zip(parts | {path: parts[path].replace(old, new)}))

    def test_strict_sheet_shapes_and_rows(self) -> None:
        src = _with_rows(
            b'<row r="1"/><row r="17"><c r="A17"/><c r="C17" t="n"><v>-0.00000</v></c>'
            b'<c r="AF17" t="inlineStr"><is><t xml:space="preserve"> 0017 </t></is></c>'
            b'</row><row r="2048"/>'
        )
        rows = evaluate(src)["sheets"][0]["rows"]
        self.assertEqual([r["row"] for r in rows], [1, 17, 2048])
        self.assertEqual(
            rows[1]["cells"],
            [
                {"ref": "A17", "kind": "empty", "raw": "", "value": ""},
                {"ref": "C17", "kind": "number", "raw": "-0.00000", "value": "-0.00000"},
                {"ref": "AF17", "kind": "inline", "raw": " 0017 ", "value": " 0017 "},
            ],
        )
        for row in (
            b'<row r="0"/>',
            b'<row r="01"/>',
            b'<row r="2049"/>',
            b'<row r="2"/><row r="1"/>',
            b'<row r="2"/><row r="2"/>',
            b'<row r="1" hidden="1"/>',
        ):
            self.denied(_with_rows(row))
        for cell in (
            b'<c r="AG17"/>',
            b'<c r="a17"/>',
            b'<c r="C017"/>',
            b'<c r="C16"/>',
            b'<c r="A17"/><c r="A17"/>',
            b'<c r="B17"/><c r="A17"/>',
            b'<c r="A17" t="n"/>',
            b'<c r="A17" s="1"/>',
            b'<c r="A17"><f>1</f><v>1</v></c>',
            b'<c r="A17"><v>1</v><v>2</v></c>',
            b'<c r="A17"><v>2</v>bad</c>',
        ):
            self.denied(_with_cell(cell))

    def test_numbers_are_exact_lexical_strings(self) -> None:
        for raw in (b"0", b"+0", b"-0.000000", b"+123456789012.345678"):
            r = evaluate(_with_cell(b'<c r="B17"><v>' + raw + b"</v></c>"))
            self.assertEqual(r["sheets"][0]["rows"][0]["cells"][0]["value"], raw.decode())
        for raw in (
            b"",
            b"01",
            b"0.",
            b".5",
            b"1E4",
            b"NaN",
            b" 1",
            b"1 ",
            b"1.1234567",
            b"1234567890123",
        ):
            self.denied(_with_cell(b'<c r="B17"><v>' + raw + b"</v></c>"))

    def test_xml_lexical_and_literal_limits(self) -> None:
        for data in (b"", b"hello", b"X" * 1024, b" A "):
            space = b' xml:space="preserve"' if data.startswith(b" ") else b""
            obs = evaluate(_with_cell(_inline(data, space)))
            self.assertEqual(obs["sheets"][0]["rows"][0]["cells"][0]["value"], data.decode())
        for data in (
            b"X" * 1025,
            b"x\t",
            b"x\r",
            b"x\n",
            b" x",
            b"out>",
            b"a&amp;b",
            b"&#x41;",
            b"x_x0041_y",
            b"_XFFFF_",
            b"\x7f",
            b"\x00",
            b"\xc3\xa9",
        ):
            self.denied(_with_cell(_inline(data)))
        self.denied(_with_cell(_inline(b"unadorned", b' xml:space="preserve"')))
        parts = _parts()
        workbook = parts[_WB]
        for xml in (
            b"\xef\xbb\xbf" + workbook,
            b"<?other?>" + workbook,
            b"<!--unused-->" + workbook,
            workbook + b"extra",
            b"<!DOCTYPE test>" + workbook,
            workbook + workbook,
            workbook.replace(b'name="Panel A"', b'name="Panel\tA"'),
            workbook.replace(b'name="Panel A"', b'name="Panel A" name="Panel A"'),
            workbook.replace(b"<sheets>", b'<sheets xmlns="http://example.invalid/">'),
            workbook.replace(b"<sheets>", b'<sheets xml:lang="en">'),
            workbook.replace(b"Panel A", b"A\nB"),
        ):
            self.denied(_zip(parts | {_WB: xml}))
        # Whitespace and quotes separating syntax are not literal values.
        xml = (
            b'<?xml version="1.0" encoding="UTF-8"?>\n'
            + workbook.replace(b'name="Panel A"', b"name = 'Panel A'")
            + b"\t"
        )
        self.assertEqual(evaluate(_zip(parts | {_WB: xml}))["sheets"][0]["name"], "Panel A")

    def test_closed_shared_string_graph(self) -> None:
        parts = _parts("e2e07-deflate")
        name = "xl/sharedStrings.xml"
        for path, old, replacement in (
            (name, b'count="6"', b'count="7"'),
            (name, b'uniqueCount="2"', b'uniqueCount="3"'),
            (name, b"<t>pcs</t>", b"<t>00017</t>"),
            (name, b"<t>pcs</t>", b"<r><t>pcs</t></r>"),
            (_SHEET, b"<v>0</v>", b"<v>00</v>"),
            (_SHEET, b"<v>0</v>", b"<v>2</v>"),
        ):
            self.assertIn(old, parts[path])
            self.denied(_zip(parts | {path: parts[path].replace(old, replacement)}))
        # Keep all counts coherent except the unreferenced item itself.
        extra = (
            parts[name]
            .replace(b"</sst>", b"<si><t>unused</t></si></sst>")
            .replace(b'uniqueCount="2"', b'uniqueCount="3"')
        )
        self.denied(_zip(parts | {name: extra}))

    def test_size_limits_before_decoding(self) -> None:
        self.denied(b"x" * 1_048_577)
        parts = _parts()
        base = _zip(parts)
        padding = 1_048_576 - len(base)
        exact = _zip(parts | {_SHEET: parts[_SHEET] + b" " * padding})
        self.assertEqual(len(exact), 1_048_576)
        self.assertEqual(evaluate(exact)["originalSize"], len(exact))
        self.denied(_zip(parts | {_SHEET: parts[_SHEET] + b" " * (padding + 1)}))
        # Both repeated-space cases stay tiny on disk; these test rejection
        # from metadata, without materializing unbounded decompressed bytes.
        self.denied(_zip(parts | {_SHEET: parts[_SHEET] + b" " * 65_536}, method=8))
        self.denied(_zip(parts | {_SHEET: b" " * 1_048_577}, method=8))

    def test_fixed_lexer_limits_distinct_from_closed_shape(self) -> None:
        # Valid grammar has a much smaller depth and fewer attrs per element.
        # Probe the scanner budget itself without treating <a> as a workbook.
        _Xml(b"<a>" * 32 + b"</a>" * 32, Budget()).parse()
        with self.assertRaises(ProfileRefusal):
            _Xml(b"<a>" * 33 + b"</a>" * 33, Budget()).parse()
        attrs = b"".join(f' a{i}="x"'.encode() for i in range(8))
        _Xml(b"<z" + attrs + b"/>", Budget()).parse()
        with self.assertRaises(ProfileRefusal):
            _Xml(b"<z" + attrs + b' b="y"/>', Budget()).parse()
        _Xml(b"<" + b"x" * 192 + b"/>", Budget()).parse()
        with self.assertRaises(ProfileRefusal):
            _Xml(b"<" + b"x" * 193 + b"/>", Budget()).parse()
        _Xml(b'<a v="' + b"x" * 255 + b'"/>', Budget()).parse()
        with self.assertRaises(ProfileRefusal):
            _Xml(b'<a v="' + b"x" * 256 + b'"/>', Budget()).parse()

    def test_cumulative_budget_thresholds(self) -> None:
        b = Budget(visits=199_999)
        b.visit(1)
        with self.assertRaises(ProfileRefusal):
            b.visit(1)
        b = Budget(elements=49_999)
        b.element()
        with self.assertRaises(ProfileRefusal):
            b.element()
        b = Budget(attributes=99_999)
        b.attribute()
        with self.assertRaises(ProfileRefusal):
            b.attribute()
        b = Budget(literal=2_097_151)
        b.literal_text("X")
        with self.assertRaises(ProfileRefusal):
            b.literal_text("Y")


if __name__ == "__main__":
    unittest.main()
