"""Self-contained synthetic conformance of the independent model (no scanner or grant)."""

from __future__ import annotations

import binascii
import hashlib
import io
import struct
import unittest
import zipfile
import zlib

import xlsx_second

# Independent fixture literals; no model symbols/constants are used as oracles.
P = "http://schemas.openxmlformats.org/package/2006/"
D = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
M = "application/vnd.openxmlformats-officedocument.spreadsheetml."
RM = "application/vnd.openxmlformats-package.relationships+xml"
C = "[Content_Types].xml"
R = "_rels/.rels"
W = "xl/workbook.xml"
T = "xl/_rels/workbook.xml.rels"
S1 = "xl/worksheets/sheet1.xml"
SS = "xl/sharedStrings.xml"


def data_parts() -> dict[str, bytes]:
    return {
        # Nonstandard physical order, valid because it matches the central directory.
        S1: (
            f'<worksheet xmlns="{S}"><sheetData>\n<row r="2">'
            '<c r="A2" t="s"><v>0</v></c>'
            '<c r="D2"><v>+1.00</v></c><c r="AF2">\t\n</c></row>'
            '<row r="2048"><c r="B2048" t="inlineStr"><is>'
            '<t xml:space="preserve"> pcs </t></is></c>'
            '<c r="D2048" t="inlineStr"><is><t/></is></c>'
            '<c r="E2048" t="n"><v>-999999999999.999999</v></c></row>'
            "</sheetData></worksheet>"
        ).encode(),
        C: (
            f'<Types xmlns="{P}content-types">'
            f'<Override PartName="/{W}" ContentType="{M}sheet.main+xml"/>'
            f'<Default Extension="rels" ContentType="{RM}"/>'
            f'<Override PartName="/{S1}" ContentType="{M}worksheet+xml"/>'
            f'<Override PartName="/{SS}" ContentType="{M}sharedStrings+xml"/></Types>'
        ).encode(),
        SS: (f'<sst xmlns="{S}" count="1" uniqueCount="1"><si><t>00017</t></si></sst>').encode(),
        R: (
            f'<Relationships xmlns="{P}relationships"><Relationship Id="rId1" '
            f'Type="{D}/officeDocument" Target="xl/workbook.xml"/></Relationships>'
        ).encode(),
        T: (
            f'<Relationships xmlns="{P}relationships">'
            f'<Relationship Id="rId1" Type="{D}/worksheet" Target="worksheets/sheet1.xml"/>'
            f'<Relationship Id="rId2" Type="{D}/sharedStrings" Target="sharedStrings.xml"/>'
            "</Relationships>"
        ).encode(),
        W: (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            f"<workbook xmlns='{S}' xmlns:r='{D}'><sheets>"
            "<sheet name='Panel A' sheetId='1' r:id='rId1'/></sheets></workbook>\n"
        ).encode(),
    }


def package(parts: dict[str, bytes], method: int = 0) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", allowZip64=False) as archive:
        for name, value in parts.items():
            info = zipfile.ZipInfo(name, (2000, 2, 29, 23, 59, 58))
            info.create_system, info.create_version, info.extract_version = 0, 20, 20
            info.external_attr = 0x20
            info.compress_type = method
            archive.writestr(info, value)
    return buf.getvalue()


def deflated(extra: bytes, omit_last: bool = False) -> bytes:
    # Construct an otherwise fully consistent archive (sizes, offsets and CRCs)
    # so refusal of a raw DEFLATE suffix/truncation isn't a directory mismatch.
    out = bytearray()
    headers = bytearray()
    parts = data_parts()
    for i, (name, value) in enumerate(parts.items()):
        comp = zlib.compressobj(level=1, wbits=-15)
        packed = comp.compress(value) + comp.flush()
        if i == 0:
            packed = (packed[:-1] if omit_last else packed) + extra
        crc = binascii.crc32(value) & 0xFFFFFFFF
        n = name.encode()
        sizes = (crc, len(packed), len(value))
        local = len(out)
        out += struct.pack("<4s5H3I2H", b"PK\x03\x04", 20, 0, 8, 0, 33, *sizes, len(n), 0)
        out += n + packed
        headers += struct.pack(
            "<4s6H3I5H2I",
            b"PK\x01\x02",
            20,
            20,
            0,
            8,
            0,
            33,
            *sizes,
            len(n),
            0,
            0,
            0,
            0,
            0x20,
            local,
        )
        headers += n
    cd = len(out)
    out += headers
    out += struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, len(parts), len(parts), len(headers), cd, 0)
    return bytes(out)


class IndependentObservation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        xlsx_second.preload_decoder()

    def denied(self, original: bytes) -> None:
        digest = hashlib.sha256(original).hexdigest()
        with self.assertRaisesRegex(ValueError, "^XLSX_NOT_VERIFIED$"):
            xlsx_second.evaluate_with_members(original)
        self.assertEqual(digest, hashlib.sha256(original).hexdigest())

    def test_orders_spans_and_complete_decoded_bytes(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            with self.subTest(method=method):
                parts = data_parts()
                original = package(parts, method)
                manifest, decoded = xlsx_second.evaluate_with_members(original)
                self.assertEqual(
                    set(manifest), {"originalSha256", "originalSize", "members", "sheets"}
                )
                self.assertEqual(manifest["originalSha256"], hashlib.sha256(original).hexdigest())
                self.assertEqual(manifest["originalSize"], len(original))
                self.assertEqual(decoded, tuple(parts.values()))
                entries = manifest["members"]
                self.assertEqual([x["path"] for x in entries], list(parts))
                self.assertEqual(
                    [x["role"] for x in entries],
                    [
                        "worksheet",
                        "content-types",
                        "shared-strings",
                        "root-relationships",
                        "workbook-relationships",
                        "workbook",
                    ],
                )
                self.assertEqual(
                    [x["mime"] for x in entries],
                    [
                        M + "worksheet+xml",
                        "application/xml",
                        M + "sharedStrings+xml",
                        RM,
                        RM,
                        M + "sheet.main+xml",
                    ],
                )
                local, central = 0, entries[0]["centralOffset"]
                for i, entry in enumerate(entries):
                    self.assertEqual(entry["index"], i)
                    self.assertEqual(entry["method"], method)
                    self.assertEqual(entry["localOffset"], local)
                    self.assertEqual(entry["centralOffset"], central)
                    offset = local + 30 + len(entry["path"])
                    self.assertEqual(entry["dataOffset"], offset)
                    local = offset + entry["packedSize"]
                    central += 46 + len(entry["path"])
                    self.assertEqual(
                        hashlib.sha256(original[offset:local]).hexdigest(), entry["packedSha256"]
                    )
                    self.assertEqual(hashlib.sha256(decoded[i]).hexdigest(), entry["decodedSha256"])
                    self.assertEqual(len(decoded[i]), entry["decodedSize"])
                    self.assertEqual(
                        entry["crc32"], f"{binascii.crc32(decoded[i]) & 0xFFFFFFFF:08x}"
                    )
                self.assertEqual(local, entries[0]["centralOffset"])
                self.assertEqual(central + 22, len(original))

    def test_exact_coordinates_empty_cells_and_lexical_values(self):
        manifest = xlsx_second.evaluate(package(data_parts(), 8))
        (sheet,) = manifest["sheets"]
        self.assertEqual((sheet["name"], sheet["sheetId"], sheet["path"]), ("Panel A", 1, S1))
        self.assertEqual([r["row"] for r in sheet["rows"]], [2, 2048])
        self.assertEqual(
            [
                tuple(c[k] for k in ("ref", "kind", "raw", "value"))
                for r in sheet["rows"]
                for c in r["cells"]
            ],
            [
                ("A2", "shared", "0", "00017"),
                ("D2", "number", "+1.00", "+1.00"),
                ("AF2", "empty", "", ""),
                ("B2048", "inline", " pcs ", " pcs "),
                ("D2048", "inline", "", ""),
                ("E2048", "number", "-999999999999.999999", "-999999999999.999999"),
            ],
        )

    def test_complete_compressed_spans_only(self):
        self.assertEqual(
            xlsx_second.evaluate_with_members(deflated(b""))[1], tuple(data_parts().values())
        )
        for suffix, cut in ((b"\x00", False), (b"\x03\x00", False), (b"", True)):
            with self.subTest(suffix=suffix, cut=cut):
                self.denied(deflated(suffix, cut))

    def test_physical_accounting(self):
        original = package(data_parts())
        cd = struct.unpack_from("<I", original, len(original) - 6)[0]
        self.denied(original + b"\0")
        self.denied(original[:-1])
        self.denied(b"prefix" + original)
        self.denied(b"")
        self.denied(b"0" * ((1 << 20) + 1))
        for at, mutation in (
            (4, b"\x15"),
            (6, b"\x08"),
            (8, b"\x63"),
            (14, bytes([original[14] ^ 1])),
            (28, b"\x01"),
            (30, b"X"),
            (cd + 5, b"\x03"),
            (cd + 34, b"\x01"),
            (cd + 36, b"\x01"),
            (cd + 38, b"\x10"),
            (cd + 42, b"\x01"),
            (len(original) - 16, b"\x01"),
            (len(original) - 2, b"\x01"),
        ):
            with self.subTest(at=at):
                patched = bytearray(original)
                patched[at : at + len(mutation)] = mutation
                self.denied(bytes(patched))
        # Invalid DOS date even when both local and central bytes agree.
        patched = bytearray(original)
        for at in (12, cd + 14):
            struct.pack_into("<H", patched, at, (20 << 9) | (2 << 5) | 30)
        self.denied(bytes(patched))
        # Corrupt STORE content without altering either length or physical span.
        patched = bytearray(original)
        patched[30 + len(S1) + 2] ^= 1
        self.denied(bytes(patched))

    def test_namespace_lexical_and_graph_refusals(self):
        cases = [
            (W, b"Panel A", b"Panel\tA"),
            (W, b"Panel A", b"Panel\nA"),
            (W, b"Panel A", b"Panel_x0041_"),
            (W, b"Panel A", b"Panel &amp; A"),
            (W, b"<?xml", b" \n<?xml"),
            (W, b"<?xml", b"\xef\xbb\xbf<?xml"),
            (W, b"xmlns:r=", b"xmlns:x="),
            (W, b"r:id=", b"xmlns:r='wrong' r:id="),
            (W, b"sheetId='1'", b"sheetId='1' state='visible'"),
            (W, b"r:id='rId1'", b"r:id='rId1' r:id='rId1'"),
            (W, b"<sheets>", b"<sheets><!--metadata-->"),
            (W, b"<sheets>", b"<sheets>text"),
            (W, b"<sheets>", b"<sheets><?other?>"),
            (W, b"</sheets>", b"<extra/></sheets>"),
            (C, b'Extension="rels"', b'Extension="xml"'),
            (C, b"/xl/workbook.xml", b"/xl/Workbook.xml"),
            (C, b"sharedStrings+xml", b"worksheet+xml"),
            (C, b"</Types>", b"<Default/></Types>"),
            (R, b'Target="xl/workbook.xml"', b'Target="/xl/workbook.xml"'),
            (T, b'Target="sharedStrings.xml"', b'Target="sharedStrings.xml" TargetMode="Internal"'),
            (T, b'Id="rId2"', b'Id="rId1"'),
            (T, b"worksheets/sheet1.xml", b"worksheets/other.xml"),
        ]
        for name, old, new in cases:
            with self.subTest(name=name, old=old, new=new):
                parts = data_parts()
                self.assertIn(old, parts[name])
                parts[name] = parts[name].replace(old, new, 1)
                self.denied(package(parts, 8))
        for absent in (C, R, W, T, S1, SS):
            parts = data_parts()
            del parts[absent]
            self.denied(package(parts))
        for name in ("xl/other.xml", "xl/worksheets/sheet3.xml", "XL/workbook.xml", "xl/"):
            parts = data_parts()
            parts[name] = b"<unknown/>"
            self.denied(package(parts))

    def test_cells_sst_and_nontransformed_literals(self):
        cases = [
            (S1, b"AF2", b"AG2"),
            (S1, b"AF2", b"D2"),
            (S1, b"AF2", b"AF02"),
            (S1, b"AF2", b"AF3"),
            (S1, b'2048"', b'2049"'),
            (S1, b'r="2"', b'r="02"'),
            (S1, b"<v>0</v>", b"<v>00</v>"),
            (S1, b"<v>0</v>", b"<v>1</v>"),
            (S1, b'c r="A2" t="s"', b'c r="A2" t="b"'),
            (S1, b"+1.00", b"1e0"),
            (S1, b"+1.00", b"01.0"),
            (S1, b"+1.00", b"1.1234567"),
            (S1, b"+1.00", b"9999999999999"),
            (S1, b"+1.00", b"-Infinity"),
            (S1, b"<v>+1.00</v>", b"<f>1</f><v>1</v>"),
            (S1, b"<v>+1.00</v>", b"<v>1</v><v>2</v>"),
            (S1, b"<v>+1.00</v>", b"<v/>"),
            (S1, b"<v>+1.00</v>", b"<v> 1</v>"),
            (S1, b'<c r="AF2">', b'<c r="AF2" t="n">'),
            (S1, b"<t/>", b'<t xml:space="preserve"/>'),
            (S1, b" pcs ", b"pcs"),
            (S1, b" pcs ", b"\tpcs "),
            (S1, b" pcs ", b" p>cs "),
            (S1, b" pcs ", b" _x003C_ "),
            (S1, b'xml:space="preserve"', b'xml:space="default"'),
            (S1, b"<t/>", b"<t>" + b"A" * 1025 + b"</t>"),
            (SS, b'count="1"', b'count="2"'),
            (SS, b'uniqueCount="1"', b'uniqueCount="2"'),
            (SS, b"00017", b"00&#48;17"),
            (SS, b"00017", b"0\r017"),
            (SS, b"00017", b"_x0031_"),
            (SS, b"00017", b"<![CDATA[00017]]>"),
        ]
        for name, old, new in cases:
            with self.subTest(name=name, old=old, new=new):
                parts = data_parts()
                self.assertIn(old, parts[name])
                parts[name] = parts[name].replace(old, new, 1)
                self.denied(package(parts, 8))
        # No unused or duplicate shared items, even with apparently valid counts.
        for value in (b"00017", b"unreferenced"):
            parts = data_parts()
            parts[SS] = (
                parts[SS]
                .replace(b'count="1"', b'count="2"')
                .replace(b'uniqueCount="1"', b'uniqueCount="2"')
                .replace(b"</sst>", b"<si><t>" + value + b"</t></si></sst>")
            )
            self.denied(package(parts))

    def test_no_shared_table_and_blank_sheet_are_explicit(self):
        parts = data_parts()
        template = f'<worksheet xmlns="{S}"><sheetData><row r="1"/></sheetData></worksheet>'
        parts[S1] = template.encode()
        del parts[SS]
        parts[C] = parts[C].replace(
            f'<Override PartName="/{SS}" ContentType="{M}sharedStrings+xml"/>'.encode(), b""
        )
        relation = f'<Relationship Id="rId2" Type="{D}/sharedStrings" Target="sharedStrings.xml"/>'
        parts[T] = parts[T].replace(relation.encode(), b"")
        self.assertEqual(
            xlsx_second.evaluate(package(parts))["sheets"][0]["rows"], [{"row": 1, "cells": []}]
        )
        parts[S1] = parts[S1].replace(b'<row r="1"/>', b"")
        self.assertEqual(xlsx_second.evaluate(package(parts))["sheets"][0]["rows"], [])
        parts[S1] = parts[S1].replace(b"<sheetData>", b"<sheetData>\r")
        self.denied(package(parts))


if __name__ == "__main__":
    unittest.main()
