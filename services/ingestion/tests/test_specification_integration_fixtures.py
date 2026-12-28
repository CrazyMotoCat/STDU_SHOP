"""Cross-language fixture witnesses from deterministic generated R1-011 bytes."""

import json
from dataclasses import asdict
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_STORED, ZipFile, ZipInfo

from test_specification_pdf import _IMAGE, make_synthetic_pdf

from ingestion.specification_extraction import (
    DocumentFormat,
    ExtractionResult,
    extract_specification,
)

FIXTURE = (
    Path(__file__).resolve().parents[3]
    / "apps/api/test/fixtures/r1-010-013-synthetic-integration.json"
)
_HEADER = ("name", "sku", "unit", "quantity", "notes")
_FIRST = ("Relay", "00017", "pcs", "1.125", "fit")
_SECOND = ("Relay", "00017", "pcs", "2.25", "fit")
_UNKNOWN = ("Unknown", "NOT-FOUND", "pcs", "1", "manual check")
_AMBIGUOUS = ("Ambiguous", "AMB-1", "pcs", "1", "manual check")
_BASE = "http://schemas.openxmlformats.org/"
_BOOK = _BASE + "spreadsheetml/2006/main"
_DOC_REL = _BASE + "officeDocument/2006/relationships"
_PKG_REL = _BASE + "package/2006/relationships"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."


def _csv() -> bytes:
    # Preserve the physical line span of the unmatched item's quoted note.
    return (
        b"name,sku,unit,quantity,notes\r\n"
        b"Section: Panel A\r\n"
        b"Relay,00017,pcs,1.125,fit\r\n"
        b"name,sku,unit,quantity,notes\r\n"
        b"Section: Panel B\r\n"
        b"Relay,00017,pcs,2.25,fit\r\n"
        b'Unknown,NOT-FOUND,pcs,1,"manual\r\ncheck"\r\n'
        b"Ambiguous,AMB-1,pcs,1,manual check\r\n"
    )


def _worksheet(rows: tuple[tuple[int, tuple[str, ...]], ...]) -> bytes:
    xml = [f'<worksheet xmlns="{_BOOK}"><sheetData>']
    for number, values in rows:
        xml.append(f'<row r="{number}">')
        for col, value in zip("ABCDE", values, strict=False):
            coordinate = f"{col}{number}"
            if col == "D" and values != _HEADER:
                xml.append(f'<c r="{coordinate}"><v>{escape(value)}</v></c>')
            else:
                xml.append(f'<c r="{coordinate}" t="inlineStr"><is><t>{escape(value)}</t></is></c>')
        xml.append("</row>")
    xml.append("</sheetData></worksheet>")
    return "".join(xml).encode()


def _xlsx() -> bytes:
    # Minimal styleless XML-only workbook; no timestamps from the host, no
    # filesystem or compressor-dependent output, no cached formula values.
    overrides = "".join(
        f'<Override PartName="/{part}" ContentType="{_MIME}{kind}+xml"/>'
        for part, kind in (
            ("xl/workbook.xml", "sheet.main"),
            ("xl/worksheets/input.xml", "worksheet"),
            ("xl/worksheets/other.xml", "worksheet"),
        )
    )
    files = {
        "[Content_Types].xml": (
            f'<Types xmlns="{_BASE}package/2006/content-types">'
            '<Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            + overrides
            + "</Types>"
        ).encode(),
        "_rels/.rels": (
            f'<Relationships xmlns="{_PKG_REL}">'
            f'<Relationship Id="book" Type="{_DOC_REL}/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>"
        ).encode(),
        "xl/workbook.xml": (
            f'<workbook xmlns="{_BOOK}" xmlns:r="{_DOC_REL}"><sheets>'
            '<sheet name="Panel A" sheetId="1" r:id="first"/>'
            '<sheet name="Panel B" sheetId="2" r:id="second"/>'
            "</sheets></workbook>"
        ).encode(),
        "xl/_rels/workbook.xml.rels": (
            f'<Relationships xmlns="{_PKG_REL}">'
            f'<Relationship Id="first" Type="{_DOC_REL}/worksheet" Target="worksheets/input.xml"/>'
            f'<Relationship Id="second" Type="{_DOC_REL}/worksheet" Target="worksheets/other.xml"/>'
            "</Relationships>"
        ).encode(),
        "xl/worksheets/input.xml": _worksheet(
            ((1, _HEADER), (4, ("Section: Panel A",)), (6, _FIRST))
        ),
        "xl/worksheets/other.xml": _worksheet(
            (
                (2, _HEADER),
                (7, ("Section: Panel B",)),
                (9, _SECOND),
                (13, _UNKNOWN),
                (20, _AMBIGUOUS),
            )
        ),
    }
    out = BytesIO()
    with ZipFile(out, "w", ZIP_STORED) as archive:
        for path, data in files.items():
            info = ZipInfo(path, date_time=(2020, 1, 1, 0, 0, 0))
            info.create_system = 0
            info.external_attr = 0x20
            archive.writestr(info, data, compress_type=ZIP_STORED)
    return out.getvalue()


def _pdf() -> bytes:
    # The existing synthetic Type1-font fixture builder writes all objects and
    # xref offsets directly, never renders, downloads or reads a document file.
    return make_synthetic_pdf(
        ("|".join(_HEADER), "Section: Panel A", "|".join(_FIRST)),
        (
            "|".join(_HEADER),
            "Section: Panel B",
            "|".join(_SECOND),
            "|".join(_UNKNOWN),
            "|".join(_AMBIGUOUS),
        ),
    )


def synthetic_inputs() -> dict[str, tuple[bytes, DocumentFormat]]:
    csv, xlsx, pdf = _csv(), _xlsx(), _pdf()
    return {
        "csv": (csv, "CSV"),
        "xlsx": (xlsx, "XLSX"),
        "pdf": (pdf, "PDF"),
        "invalid_xlsx": (xlsx[:-16], "XLSX"),
        # No guessing: the selected UTF-8 dialect cannot decode this input.
        "unknown_encoding_csv": (_csv() + b"\xe9", "CSV"),
        "scan_only_pdf": (make_synthetic_pdf(_IMAGE, _IMAGE), "PDF"),
        "malformed_pdf": (pdf[:-20], "PDF"),
    }


def integration_results() -> dict[str, ExtractionResult]:
    return {
        name: extract_specification(data, document_format)
        for name, (data, document_format) in synthetic_inputs().items()
    }


def fixture_payload() -> str:
    return (
        json.dumps(
            {name: asdict(result) for name, result in integration_results().items()},
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )


def test_generated_integration_fixture_is_exact_reader_projection() -> None:
    inputs = synthetic_inputs()
    assert synthetic_inputs() == inputs
    expected = integration_results()
    for name, (data, document_format) in inputs.items():
        before = memoryview(data).tobytes()
        expected_digest = sha256(before).hexdigest()
        expected_size = len(before)
        actual = extract_specification(data, document_format)
        assert data == before
        assert actual.original.sha256 == expected_digest
        assert actual.original.size_bytes == expected_size
        assert actual.original.format == document_format
        assert actual == expected[name]
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == json.loads(fixture_payload())


def test_positive_and_negative_witnesses_are_substantive_and_distinct() -> None:
    results = integration_results()
    for name in ("csv", "xlsx", "pdf"):
        result = results[name]
        assert result.status == "CANDIDATES_ONLY"
        assert not result.warnings
        data = [row for row in result.candidates if row.row_kind == "DATA"]
        assert [
            (r.ordinal, r.parsed_fields.sku, r.parsed_fields.unit, r.parsed_fields.quantity_decimal)
            for r in data
        ] == [
            (3, "00017", "pcs", "1.125"),
            (6, "00017", "pcs", "2.25"),
            (7, "NOT-FOUND", "pcs", "1"),
            (8, "AMB-1", "pcs", "1"),
        ]
        assert all(not row.warnings for row in result.candidates)
        assert data[0].parsed_fields.notes == data[1].parsed_fields.notes == "fit"
        assert data[0].hierarchy[0].label == "Panel A"
        assert data[1].hierarchy[0].label == "Panel B"

    csv_unknown = results["csv"].candidates[6]
    assert (csv_unknown.coordinate.row_start, csv_unknown.coordinate.row_end) == (7, 8)
    assert csv_unknown.parsed_fields.notes == "manual\r\ncheck"
    assert results["xlsx"].sheet_names == ("Panel A", "Panel B")
    assert [r.coordinate.row_start for r in results["xlsx"].candidates] == [
        1,
        4,
        6,
        2,
        7,
        9,
        13,
        20,
    ]
    assert results["pdf"].page_count == 2
    assert [r.coordinate.page for r in results["pdf"].candidates] == [1, 1, 1, 2, 2, 2, 2, 2]
    for name, warning in (
        ("invalid_xlsx", "XLSX_MALFORMED"),
        ("unknown_encoding_csv", "CSV_ENCODING_INVALID"),
        ("scan_only_pdf", "PDF_NO_EXTRACTABLE_TEXT"),
        ("malformed_pdf", "PDF_INVALID"),
    ):
        result = results[name]
        assert result.status == "NEEDS_MANUAL_REVIEW"
        assert not result.candidates
        assert warning in result.warnings
