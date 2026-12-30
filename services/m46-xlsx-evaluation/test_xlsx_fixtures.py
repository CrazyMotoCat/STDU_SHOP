"""Known-answer fixture tests; Office and offline extraction are separate checks.

Neither an independent workbook open nor extraction nor byte equality is AV
evidence. No network, filesystem extraction, database, role or CLEAN authority.
"""

from __future__ import annotations

import hashlib
import io
import json
import struct
import unittest
import zipfile
import zlib
from decimal import Decimal

from xlsx_fixtures import (
    AV_CONTROL,
    AV_CONTROL_CELL,
    AV_CONTROL_MEMBER,
    RECIPES,
    SEALED_DIGESTS,
    build_fixture,
    expected_manifest,
    expected_parts,
)

# Attest the complete wire representation of the known source-side manifest:
# every offset/digest/context, sparse row, cell kind/raw token/resolved value.
_MANIFEST_SEALS = {
    "e2e07-store": "488aecfe1ac3cb8e639de51a90b8b9a5e3eeb8591b81f6b7f779411b5d221f2d",
    "e2e07-deflate": "0c50307c85c8cbf2c6cb4b568830790deda04bab79939ae78dc1b28db80c9af2",
    "av-control": "e0f8fcd6992406e8bf04533175fd9c3426b01a966c6c15e13d73e88c88f7eae2",
}
# Independent named E2E-07 case, not derived from returned extraction values.
_DATA = [
    (3, "Panel A", 6, "00017", "1.125", "pcs"),
    (6, "Panel B", 9, "00017", "2.25", "pcs"),
    (7, "Panel B", 13, "NOT-FOUND", "1", "pcs"),
    (8, "Panel B", 20, "AMB-1", "1", "pcs"),
]


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FixtureSeals(unittest.TestCase):
    def test_only_exact_closed_recipes_no_external_input(self):
        for unknown in ("", "AV-CONTROL", "something.xlsx", b"e2e07-store", None, True):
            with (
                self.subTest(case=type(unknown).__name__),
                self.assertRaisesRegex(ValueError, "^UNKNOWN_FIXTURE$"),
            ):
                build_fixture(unknown)

    def test_all_known_originals_spans_crc_and_unpacked_bytes(self):
        for key in RECIPES:
            with self.subTest(recipe=key):
                source = build_fixture(key)
                parts = expected_parts(key)
                manifest = expected_manifest(key)
                self.assertEqual(source, build_fixture(key))
                self.assertEqual((_digest(source), len(source)), SEALED_DIGESTS[key])
                encoded = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode(
                    "ascii"
                )
                self.assertEqual(_digest(encoded), _MANIFEST_SEALS[key])
                ids = [name for name, _ in parts]
                with zipfile.ZipFile(io.BytesIO(source)) as archive:
                    self.assertIsNone(archive.testzip())
                    self.assertEqual(archive.namelist(), ids)
                    self.assertEqual(archive.comment, b"")
                    cd = struct.unpack_from("<I", source, len(source) - 6)[0]
                    self.assertEqual(manifest["members"][0]["centralOffset"], cd)
                    self.assertEqual(len(manifest["members"]), len(parts))
                    local = 0
                    for i, ((path, decoded), m, info) in enumerate(
                        zip(parts, manifest["members"], archive.infolist(), strict=True)
                    ):
                        self.assertEqual((m["index"], m["path"], info.filename), (i, path, path))
                        self.assertEqual(info.header_offset, local)
                        self.assertEqual(m["localOffset"], local)
                        self.assertEqual(m["centralOffset"], cd)
                        self.assertEqual(source[local : local + 4], b"PK\x03\x04")
                        self.assertEqual(source[cd : cd + 4], b"PK\x01\x02")
                        name_bytes = path.encode("ascii")
                        self.assertEqual(source[cd + 46 : cd + 46 + len(name_bytes)], name_bytes)
                        self.assertEqual(source[local + 30 : m["dataOffset"]], name_bytes)
                        local = m["dataOffset"] + m["packedSize"]
                        raw = source[m["dataOffset"] : local]
                        self.assertEqual(_digest(raw), m["packedSha256"])
                        self.assertEqual(archive.read(info), decoded)
                        self.assertEqual(
                            (_digest(decoded), len(decoded)), (m["decodedSha256"], m["decodedSize"])
                        )
                        self.assertEqual(m["method"], info.compress_type)
                        self.assertEqual(info.CRC, zlib.crc32(decoded))
                        self.assertEqual(f"{info.CRC:08x}", m["crc32"])
                        self.assertEqual(info.flag_bits, 0)
                        self.assertEqual(
                            (
                                info.create_system,
                                info.create_version,
                                info.extract_version,
                                info.internal_attr,
                                info.external_attr,
                                info.extra,
                                info.comment,
                            ),
                            (0, 20, 20, 0, 0x20, b"", b""),
                        )
                        cd += 46 + len(name_bytes)
                    self.assertEqual(local, manifest["members"][0]["centralOffset"])
                    self.assertEqual(cd + 22, len(source))

    def test_sparse_projection_and_harmless_control_location(self):
        for key in RECIPES:
            with self.subTest(recipe=key):
                manifest = expected_manifest(key)
                sheets = manifest["sheets"]
                self.assertEqual([s["name"] for s in sheets], ["Panel A", "Panel B"])
                self.assertEqual(
                    [[r["row"] for r in s["rows"]] for s in sheets],
                    [[1, 4, 6], [2, 7, 9, 13, 20]],
                )
                all_cells = {
                    (s["name"], c["ref"]): c
                    for s in sheets
                    for row in s["rows"]
                    for c in row["cells"]
                }
                self.assertEqual(len(all_cells), 32)
                for _, sheet, row, sku, qty, unit in _DATA:
                    self.assertEqual(all_cells[sheet, f"B{row}"]["value"], sku)
                    self.assertEqual(all_cells[sheet, f"C{row}"]["value"], unit)
                    self.assertEqual(all_cells[sheet, f"D{row}"]["raw"], qty)
                expected_sku = ("inline", "00017") if key == "e2e07-store" else ("shared", "0")
                for sheet, ref in [("Panel A", "B6"), ("Panel B", "B9")]:
                    item = all_cells[sheet, ref]
                    self.assertEqual((item["kind"], item["raw"]), expected_sku)
                self.assertEqual(all_cells["Panel A", "A4"]["value"], "Section: Panel A")
                self.assertEqual(all_cells["Panel B", "A7"]["value"], "Section: Panel B")
                marker = AV_CONTROL.encode("ascii")
                locations = [
                    n for n, data in expected_parts(key) for _ in range(data.count(marker))
                ]
                self.assertEqual(locations, [AV_CONTROL_MEMBER] if key == "av-control" else [])
                if key == "av-control":
                    self.assertEqual(all_cells["Panel B", AV_CONTROL_CELL]["value"], AV_CONTROL)
                    m = manifest["members"][5]
                    self.assertEqual(
                        (m["path"], m["method"], m["decodedSize"]),
                        (AV_CONTROL_MEMBER, zipfile.ZIP_DEFLATED, 1164),
                    )
                    self.assertEqual(
                        m["decodedSha256"],
                        "2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342",
                    )


class IndependentOffice(unittest.TestCase):
    def test_three_sealed_workbooks_in_independent_reader(self):
        # Format interoperability only. This import is never in the worker.
        import openpyxl

        self.assertEqual(openpyxl.__version__, "3.1.5")
        for key in RECIPES:
            with self.subTest(recipe=key):
                source = build_fixture(key)
                book = openpyxl.load_workbook(
                    io.BytesIO(source), read_only=True, data_only=False, keep_links=False
                )
                try:
                    self.assertEqual(book.sheetnames, ["Panel A", "Panel B"])
                    self.assertEqual(book["Panel A"]["A4"].value, "Section: Panel A")
                    self.assertEqual(book["Panel B"]["A7"].value, "Section: Panel B")
                    self.assertIsNone(book["Panel A"]["B5"].value)
                    self.assertIsNone(book["Panel B"]["D8"].value)
                    for _, sheet, row, sku, qty, unit in _DATA:
                        self.assertEqual(book[sheet][f"B{row}"].value, sku)
                        self.assertEqual(book[sheet][f"C{row}"].value, unit)
                        self.assertEqual(Decimal(str(book[sheet][f"D{row}"].value)), Decimal(qty))
                    note = book["Panel B"][AV_CONTROL_CELL]
                    self.assertEqual(note.data_type, "s")
                    self.assertEqual(
                        note.value, AV_CONTROL if key == "av-control" else "manual check"
                    )
                finally:
                    book.close()
                self.assertEqual(_digest(source), SEALED_DIGESTS[key][0])


class OfflineExtraction(unittest.TestCase):
    def test_named_case_witness_in_existing_offline_staged_extractor(self):
        # The existing extractor has a broader grammar and cannot authorize a file.
        from ingestion.specification_extraction import extract_specification

        for key in RECIPES:
            with self.subTest(recipe=key):
                source = build_fixture(key)
                result = extract_specification(source, "XLSX")
                self.assertEqual(
                    (result.original.sha256, result.original.size_bytes), SEALED_DIGESTS[key]
                )
                self.assertEqual(result.status, "CANDIDATES_ONLY")
                self.assertEqual(result.warnings, ())
                self.assertEqual(len(result.candidates), 8)
                self.assertEqual(
                    [c.row_kind for c in result.candidates],
                    ["HEADER", "SECTION", "DATA", "HEADER", "SECTION", "DATA", "DATA", "DATA"],
                )
                rows = [r for r in result.candidates if r.row_kind == "DATA"]
                self.assertEqual(
                    [
                        (
                            r.ordinal,
                            r.coordinate.sheet,
                            r.coordinate.row_start,
                            r.parsed_fields.sku,
                            r.parsed_fields.quantity_decimal,
                            r.parsed_fields.unit,
                        )
                        for r in rows
                    ],
                    _DATA,
                )
                self.assertEqual(
                    [r.hierarchy[0].label for r in rows], ["Panel A", *["Panel B"] * 3]
                )
                self.assertEqual(
                    Decimal(rows[0].parsed_fields.quantity_decimal)
                    + Decimal(rows[1].parsed_fields.quantity_decimal),
                    Decimal("3.375"),
                )
                self.assertEqual(
                    rows[-1].parsed_fields.notes,
                    AV_CONTROL if key == "av-control" else "manual check",
                )
                self.assertEqual(source, build_fixture(key))


if __name__ == "__main__":
    unittest.main(verbosity=2)
