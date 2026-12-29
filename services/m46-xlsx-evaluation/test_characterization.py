"""Research on fixed, generated XLSX specimens; no file eligibility decision.

Run explicitly. There is no input argument, application import of this package,
database access or scanner invocation. Only the test framework calls the
existing offline ingestion extractor and observes its source records.
"""

from __future__ import annotations

import hashlib
import io
import unittest
import zipfile

from ingestion import specification_xlsx as extractor
from ingestion.specification_extraction_types import ExtractionFailure

_NS = "http://schemas.openxmlformats.org/"
_BOOK = _NS + "spreadsheetml/2006/main"
_DOC_REL = _NS + "officeDocument/2006/relationships"
_PKG_REL = _NS + "package/2006/relationships"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
_CT = "[Content_Types].xml"
_WR = "xl/_rels/workbook.xml.rels"
_WB = "xl/workbook.xml"
_SS = "xl/sharedStrings.xml"
# Standard non-executable harmless antivirus test marker, in-memory only.
_AV_CONTROL = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"


def sha(data: bytes):
    return hashlib.sha256(data).hexdigest()


def synthetic_parts(count=2, *, marker=False, formula=False):
    """Fixed generated plain worksheet members, never external inputs."""
    sheet_paths = [f"xl/worksheets/sheet{i}.xml" for i in range(1, count + 1)]
    parts = {
        _CT: (
            f'<Types xmlns="{_NS}package/2006/content-types">'
            '<Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            + "".join(
                f'<Override PartName="/{part}" ContentType="{_MIME}{kind}+xml"/>'
                for part, kind in [
                    (_WB, "sheet.main"),
                    *[(path, "worksheet") for path in sheet_paths],
                    (_SS, "sharedStrings"),
                ]
            )
            + "</Types>"
        ).encode("ascii"),
        "_rels/.rels": (
            f'<Relationships xmlns="{_PKG_REL}">'
            f'<Relationship Id="rId1" Type="{_DOC_REL}/officeDocument" '
            'Target="xl/workbook.xml"/></Relationships>'
        ).encode("ascii"),
        _WB: (
            f'<workbook xmlns="{_BOOK}" xmlns:r="{_DOC_REL}"><sheets>'
            + "".join(
                f'<sheet name="Panel {i}" sheetId="{i}" r:id="rId{i}"/>'
                for i in range(1, count + 1)
            )
            + "</sheets></workbook>"
        ).encode("ascii"),
        _WR: (
            f'<Relationships xmlns="{_PKG_REL}">'
            + "".join(
                f'<Relationship Id="rId{i}" Type="{_DOC_REL}/worksheet" '
                f'Target="worksheets/sheet{i}.xml"/>'
                for i in range(1, count + 1)
            )
            + f'<Relationship Id="rId{count + 1}" Type="{_DOC_REL}/sharedStrings" '
            'Target="sharedStrings.xml"/></Relationships>'
        ).encode("ascii"),
        _SS: (
            f'<sst xmlns="{_BOOK}" count="{count * 2}" uniqueCount="1"><si><t>0017</t></si></sst>'
        ).encode("ascii"),
    }
    for i, path in enumerate(sheet_paths, 1):
        extra = (
            b'<c r="D4" t="inlineStr"><is><t>' + _AV_CONTROL + b"</t></is></c>"
            if marker and i == count
            else b""
        )
        formula_cell = (
            b'<c r="E4"><f>1+2</f><v>999</v></c>' if formula and i == 1 else b""
        )
        parts[path] = (
            f'<worksheet xmlns="{_BOOK}"><sheetData>'.encode("ascii")
            + b'<row r="1"><c r="A1" t="inlineStr"><is><t>SKU</t></is></c>'
            b'<c r="B1" t="inlineStr"><is><t>Quantity</t></is></c>'
            b'<c r="C1" t="inlineStr"><is><t>Unit</t></is></c></row>'
            b'<row r="3"><c r="A3" t="s"><v>0</v></c>'
            b'<c r="B3"><v>1.250</v></c>'
            b'<c r="C3" t="inlineStr"><is><t>pcs</t></is></c></row>'
            b'<row r="4"><c r="A4" t="s"><v>0</v></c>'
            b'<c r="B4"><v>2.25</v></c>'
            b'<c r="C4" t="inlineStr"><is><t>pcs</t></is></c>'
            + extra
            + formula_cell
            + b"</row></sheetData></worksheet>"
        )
    return parts


def generated_zip(parts):
    """Reproducible fixture writer; not a validator or writable storage path."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", allowZip64=False) as package:
        for index, (name, data) in enumerate(parts.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 0
            info.create_version = 20
            info.extract_version = 20
            info.external_attr = 0x20
            info.compress_type = (
                zipfile.ZIP_DEFLATED
                if name.startswith("xl/worksheets/") or index % 2
                else zipfile.ZIP_STORED
            )
            package.writestr(info, data, compresslevel=6)
    return buffer.getvalue()


class ExistingExtractorCharacterization(unittest.TestCase):
    def test_two_sheets_source_rows_cell_types_and_original(self):
        parts = synthetic_parts()
        source = generated_zip(parts)
        digest = sha(source)
        records = extractor.parse_xlsx(source)
        self.assertEqual(records.sheet_names, ("Panel 1", "Panel 2"))
        self.assertEqual(
            [(r.coordinate.sheet, r.coordinate.row_start) for r in records.records],
            [(f"Panel {i}", r) for i in (1, 2) for r in (1, 3, 4)],
        )
        self.assertEqual(
            [(c.coordinate, c.value, c.kind) for c in records.records[1].cells],
            [("A3", "0017", "TEXT"), ("B3", "1.250", "NUMBER"), ("C3", "pcs", "TEXT")],
        )
        self.assertEqual(records.warnings, ())
        self.assertEqual(sha(source), digest)

    def test_known_original_all_member_bytes_exact(self):
        # The existing private decoder and stdlib ZIP each read the known
        # generated fixture. This is not a general manifest verifier, and
        # these two paths alone do not prove independent admission.
        parts = synthetic_parts()
        source = generated_zip(parts)
        directory = extractor._directory_offset(source)
        with zipfile.ZipFile(io.BytesIO(source)) as independent:
            self.assertIsNone(independent.testzip())
            entries = sorted(
                independent.infolist(), key=lambda entry: entry.header_offset
            )
            self.assertEqual([entry.filename for entry in entries], list(parts))
            self.assertEqual(
                {entry.compress_type for entry in entries},
                {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED},
            )
            remaining = 16 * 1024 * 1024  # existing offline extraction envelope
            actual = []
            for index, entry in enumerate(entries):
                end = (
                    entries[index + 1].header_offset
                    if index + 1 < len(entries)
                    else directory
                )
                exact = extractor._member_bytes(source, entry, end, remaining)
                self.assertEqual(exact, independent.read(entry))
                self.assertEqual(exact, parts[entry.filename])
                actual.append((entry.filename, len(exact), sha(exact)))
                remaining -= len(exact)
            self.assertEqual(
                actual, [(name, len(data), sha(data)) for name, data in parts.items()]
            )

    def test_harmless_control_is_exact_accessible_worksheet_text(self):
        # Format/representation observation only, no claim of AV recognition.
        parts = synthetic_parts(marker=True)
        source = generated_zip(parts)
        target = "xl/worksheets/sheet2.xml"
        with zipfile.ZipFile(io.BytesIO(source)) as package:
            self.assertIsNone(package.testzip())
            self.assertEqual(
                package.getinfo(target).compress_type, zipfile.ZIP_DEFLATED
            )
            self.assertEqual(package.read(target), parts[target])
            self.assertEqual(parts[target].count(_AV_CONTROL), 1)
        result = extractor.parse_xlsx(source)
        cell = result.records[-1].cells[-1]
        self.assertEqual((cell.coordinate, cell.kind), ("D4", "TEXT"))
        self.assertEqual(cell.value.encode("ascii"), _AV_CONTROL)

    def test_existing_rejects_bad_archive_and_unreferenced_part(self):
        parts = synthetic_parts()
        source = generated_zip(parts)
        orphan = dict(parts)
        orphan["xl/unlisted.xml"] = b"<unused/>"
        for candidate in (source[:-10], source + b"suffix", generated_zip(orphan)):
            with (
                self.subTest(digest=sha(candidate)),
                self.assertRaises(ExtractionFailure),
            ):
                extractor.parse_xlsx(candidate)

    def test_existing_broader_extraction_is_not_pilot_admission(self):
        larger = extractor.parse_xlsx(generated_zip(synthetic_parts(9)))
        self.assertEqual(len(larger.sheet_names), 9)
        formula = extractor.parse_xlsx(generated_zip(synthetic_parts(formula=True)))
        row = formula.records[2]
        self.assertEqual((row.cells[-1].kind, row.cells[-1].value), ("FORMULA", "1+2"))
        self.assertIn("XLSX_FORMULA_NOT_EVALUATED", row.warnings)


class IndependentCompatibility(unittest.TestCase):
    def test_openpyxl_reads_fixed_plain_and_harmless_control_workbooks(self):
        # Research-only installed OpenPyXL, not a future pinned verifier.
        # It reads only fixed generated files, never user-supplied bytes.
        import openpyxl

        self.assertEqual(openpyxl.__version__, "3.1.5")
        for marker in (False, True):
            with self.subTest(harmless_control=marker):
                source = generated_zip(synthetic_parts(marker=marker))
                book = openpyxl.load_workbook(
                    io.BytesIO(source),
                    read_only=True,
                    data_only=False,
                    keep_links=False,
                )
                try:
                    self.assertEqual(book.sheetnames, ["Panel 1", "Panel 2"])
                    self.assertEqual(book["Panel 1"]["A3"].value, "0017")
                    self.assertEqual(book["Panel 1"]["B3"].value, 1.25)
                    self.assertEqual(book["Panel 2"]["C4"].value, "pcs")
                    if marker:
                        self.assertEqual(
                            book["Panel 2"]["D4"].value.encode("ascii"), _AV_CONTROL
                        )
                finally:
                    book.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
