"""Exercise the isolated candidate entrypoint using generated in-memory fixtures."""

import json
import logging
from dataclasses import FrozenInstanceError, asdict
from hashlib import sha256
from io import BytesIO
from typing import cast
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from test_specification_pdf import make_synthetic_pdf
from test_specification_xlsx import synthetic_workbook, synthetic_workbook_styled_zero

from ingestion.specification_csv import CsvDelimiter, CsvEncoding
from ingestion.specification_extraction import (
    CONTRACT_VERSION,
    Candidate,
    DecimalSeparator,
    DocumentFormat,
    ExtractionResult,
    extract_specification,
)
from ingestion.specification_extraction_types import (
    MAX_CELLS,
    MAX_COLUMNS,
    MAX_FIELD_CHARS,
    MAX_INPUT_BYTES,
    MAX_RECORDS,
    MAX_RESULT_TEXT_CHARS,
    MAX_TOTAL_TEXT_CHARS,
)


def _mutate_frozen(value: object, name: str, replacement: object) -> None:
    setattr(value, name, replacement)


def data_rows(result: ExtractionResult) -> list[Candidate]:
    return [candidate for candidate in result.candidates if candidate.row_kind == "DATA"]


def test_csv_preserves_lexical_records_hierarchy_fraction_and_duplicates() -> None:
    source = (
        "name;sku;unit;quantity;notes\r\n"
        "Section: Cabinet\r\n"
        "Subsection: Controls\r\n"
        '"Relay; smart";00017;pcs;1,250;"first\r\nsecond ""quoted"""\r\n'
        '"Relay; smart";00017;pcs;1,250;"duplicate"\r\n'
        "\r\n"
        "Section: Wiring\r\n"
        "Cable;;m;0,125;raw\r\n"
    ).encode("utf-8-sig")
    result = extract_specification(source, "CSV", csv_delimiter=";", decimal_separator=",")
    assert result.contract_version == CONTRACT_VERSION
    assert result.original.sha256 == sha256(source).hexdigest()
    assert result.original.size_bytes == len(source)
    assert result.original.format == "CSV"
    assert result.csv_encoding == "UTF-8"
    assert result.csv_delimiter == ";"
    assert result.decimal_separator == ","
    assert result.status == "NEEDS_MANUAL_REVIEW"  # blank SKU remains for human matching
    rows = data_rows(result)
    assert [row.ordinal for row in rows] == [4, 5, 8]
    first, duplicate, last = rows
    assert first.coordinate.row_start == 4
    assert first.coordinate.row_end == 5
    assert first.original_text == (
        '"Relay; smart";00017;pcs;1,250;"first\r\nsecond ""quoted"""\r\n'
    )
    assert first.original_cells[4].value == 'first\r\nsecond "quoted"'
    assert first.parsed_fields.name == "Relay; smart"
    assert first.parsed_fields.sku == "00017"
    assert first.parsed_fields.quantity_decimal == "1.250"
    assert first.parsed_fields.unit == "pcs"
    assert first.parsed_fields.notes == 'first\r\nsecond "quoted"'
    assert [entry.label for entry in first.hierarchy] == ["Cabinet", "Controls"]
    assert first.hierarchy[1].coordinate.row_start == 3
    assert duplicate.coordinate.row_start == 6
    assert duplicate.parsed_fields.sku == "00017"
    assert duplicate.parsed_fields.quantity_decimal == "1.250"
    assert [entry.label for entry in last.hierarchy] == ["Wiring"]
    assert last.parsed_fields.sku is None
    assert "SKU_MISSING" in last.warnings
    assert last.parsed_fields.quantity_decimal == "0.125"
    assert result.candidates[5].row_kind == "EMPTY"
    assert result.candidates[5].original_text == "\r\n"
    assert result.original.sha256 == sha256(source).hexdigest()
    # Typed immutable source/candidate snapshots; decimal strings survive JSON.
    wire = json.loads(json.dumps(asdict(result), ensure_ascii=False))
    assert wire["candidates"][3]["parsed_fields"]["quantity_decimal"] == "1.250"
    assert wire["candidates"][3]["original_cells"][1]["value"] == "00017"
    with pytest.raises(FrozenInstanceError):
        _mutate_frozen(result, "status", "APPROVED")


@pytest.mark.parametrize("encoding,codec", [("WINDOWS-1251", "cp1251"), ("UTF-16-BOM", "utf-16")])
def test_csv_explicit_encoding(encoding: CsvEncoding, codec: str) -> None:
    source = "Наименование;Артикул;Ед. изм.;Количество;Примечание\r\nМодуль;А001;шт;0,5;тест\r\n"
    result = extract_specification(
        source.encode(codec), "CSV", csv_encoding=encoding, csv_delimiter=";", decimal_separator=","
    )
    assert result.status == "CANDIDATES_ONLY"
    row = data_rows(result)[0]
    assert row.parsed_fields.name == "Модуль"
    assert row.parsed_fields.sku == "А001"
    assert row.parsed_fields.quantity_decimal == "0.5"
    assert row.original_text == "Модуль;А001;шт;0,5;тест\r\n"


def test_csv_does_not_infer_header_ambiguous_values_or_cross_section_data() -> None:
    source = (
        b"unrecognized,probably 2\n"
        b"Subsection: Unbound\n"
        b"name,sku,quantity,qty,unit\n"
        b"pump,42,1,2,m\n"
        b"name,sku,quantity,unit\n"
        b"Pump,=A1,1.2.3,m\n"
        b"Pump,001,2,m,extra\n"
    )
    result = extract_specification(source, "CSV")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates[0].warnings == ("NO_EXPLICIT_HEADER",)
    assert result.candidates[0].parsed_fields.name is None
    assert "SUBSECTION_WITHOUT_SECTION" in result.candidates[1].warnings
    assert "AMBIGUOUS_HEADER" in result.candidates[2].warnings
    assert result.candidates[3].row_kind == "UNCLASSIFIED"
    row = result.candidates[5]
    assert row.original_cells[1].value == "=A1"
    assert row.parsed_fields.sku is None
    assert row.parsed_fields.quantity_decimal is None
    assert "FORMULA_LIKE_LITERAL" in row.warnings
    assert "QUANTITY_NOT_EXACT_DECIMAL" in row.warnings
    assert row.mapping_confidence == "PARTIAL"
    assert "UNMAPPED_SOURCE_CELLS" in result.candidates[6].warnings
    assert result.candidates[6].original_cells[-1].value == "extra"


@pytest.mark.parametrize("quantity", ["1,000", "1 000", "1e999", "NaN", "Infinity", "2/3", "=4+2"])
def test_quantity_requires_exact_selected_decimal_grammar(quantity: str) -> None:
    result = extract_specification(
        f'name,sku,unit,quantity\npump,A1,m,"{quantity}"\n'.encode(), "CSV"
    )
    row = data_rows(result)[0]
    assert row.parsed_fields.quantity_decimal is None
    assert row.original_cells[-1].value == quantity
    assert result.status == "NEEDS_MANUAL_REVIEW"


@pytest.mark.parametrize(
    "data,warning",
    [
        (b"", "EMPTY_INPUT"),
        (b"name,sku\n\xff,0\n", "CSV_ENCODING_INVALID"),
        (b"name,sku\n\0,0\n", "CSV_ENCODING_INVALID"),
        (b'"unclosed', "CSV_INVALID_QUOTING"),
        (b'name,sku\nR"elay,A1\n', "CSV_INVALID_QUOTING"),
        (b'name,sku\n"Relay"trailing,A1\n', "CSV_INVALID_QUOTING"),
        (b"x," * MAX_COLUMNS + b"x", "COLUMN_LIMIT"),
        (b"x" * (MAX_FIELD_CHARS + 1), "FIELD_LIMIT"),
        (b"x\n" * (MAX_RECORDS + 1), "RECORD_LIMIT"),
        (b"x" * (MAX_INPUT_BYTES + 1), "INPUT_LIMIT"),
    ],
)
def test_rejected_csv_returns_no_partial_candidates_and_stable_warning(
    data: bytes, warning: str
) -> None:
    result = extract_specification(data, "CSV")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates == ()
    assert result.warnings == (warning,)
    assert result.original.size_bytes == len(data)
    assert result.original.sha256 == (
        sha256(data).hexdigest() if len(data) <= MAX_INPUT_BYTES else None
    )


def test_invalid_options_never_echo_arbitrary_values() -> None:
    data = b"name,sku\nrelay,A1\n"
    unknown = extract_specification(data, cast(DocumentFormat, "unknown"))
    assert unknown.warnings == ("FORMAT_UNSUPPORTED",)
    assert unknown.original.format == "UNSUPPORTED"
    enc = extract_specification(data, "CSV", csv_encoding=cast(CsvEncoding, "unknown"))
    assert enc.warnings == ("CSV_ENCODING_UNSUPPORTED",)
    assert enc.csv_encoding is None
    dialect = extract_specification(data, "CSV", csv_delimiter=cast(CsvDelimiter, "|"))
    assert dialect.warnings == ("CSV_DIALECT_UNSUPPORTED",)
    assert dialect.csv_delimiter is None
    dec = extract_specification(data, "CSV", decimal_separator=cast(DecimalSeparator, "unknown"))
    assert dec.warnings == ("DECIMAL_SEPARATOR_UNSUPPORTED",)
    assert dec.decimal_separator is None


def test_bytes_only_and_utf16_bom() -> None:
    with pytest.raises(TypeError, match="immutable bytes"):
        extract_specification(cast(bytes, bytearray(b"name,sku")), "CSV")
    result = extract_specification(b"name,sku", "CSV", csv_encoding="UTF-16-BOM")
    assert result.warnings == ("CSV_ENCODING_INVALID",)


def test_entrypoint_xlsx_preserves_real_sheet_rows_duplicates_and_hierarchy() -> None:
    source = synthetic_workbook()
    result = extract_specification(source, "XLSX")
    assert result.original.sha256 == sha256(source).hexdigest()
    assert result.original.size_bytes == len(source)
    assert result.sheet_names == ("First", "Модули")
    assert result.page_count is None
    assert result.csv_encoding is None
    rows = data_rows(result)
    assert [(row.coordinate.sheet, row.coordinate.row_start) for row in rows] == [
        ("First", 6),
        ("First", 8),
        ("Модули", 42),
    ]
    for row in rows[:2]:
        assert row.parsed_fields.name == "Cable"
        assert row.parsed_fields.sku == "0017"
        assert row.parsed_fields.quantity_decimal == "1.250"
        assert row.parsed_fields.unit == "m"
        assert [h.label for h in row.hierarchy] == ["Panel A", "Feeders"]
        assert row.hierarchy[-1].coordinate.row_start == 3
        assert row.original_cells[2].coordinate == f"C{row.coordinate.row_start}"
        assert row.original_text is None  # actual cell text, not fabricated CSV
    assert rows[-1].hierarchy == ()  # no section bleed to the next sheet
    assert rows[-1].parsed_fields.name == "Реле"
    assert rows[-1].parsed_fields.sku is None
    assert rows[-1].parsed_fields.quantity_decimal is None
    assert rows[-1].original_cells[-1].value == " Точно как в источнике "
    assert rows[-1].original_cells[-1].coordinate == "E42"
    assert result.status == "NEEDS_MANUAL_REVIEW"


def _mutate_generated_xlsx(path: str, original: bytes, updated: bytes) -> bytes:
    out = BytesIO()
    with (
        ZipFile(BytesIO(synthetic_workbook())) as source,
        ZipFile(out, "w", ZIP_DEFLATED) as dest,
    ):
        for member in source.namelist():
            value = source.read(member)
            if member == path:
                assert value.count(original) == 1
                value = value.replace(original, updated)
            dest.writestr(member, value)
    return out.getvalue()


def test_entrypoint_xlsx_formula_cache_never_becomes_parsed_quantity() -> None:
    data = _mutate_generated_xlsx(
        "xl/worksheets/input.xml",
        b'<c r="C6"><v>1.250</v></c>',
        b'<c r="C6"><f>2+3</f><v>5</v></c>',
    )
    result = extract_specification(data, "XLSX")
    row = data_rows(result)[0]
    assert row.original_cells[2].kind == "FORMULA"
    assert row.original_cells[2].value == "2+3"
    assert row.parsed_fields.quantity_decimal is None
    assert "XLSX_FORMULA_NOT_EVALUATED" in row.warnings
    assert "NON_LITERAL_FIELD" in row.warnings
    assert result.status == "NEEDS_MANUAL_REVIEW"


def test_entrypoint_xlsx_external_relationship_denies_before_any_candidates() -> None:
    data = _mutate_generated_xlsx(
        "xl/_rels/workbook.xml.rels",
        b'Target="worksheets/input.xml"',
        b'Target="https://example.invalid/sheet.xml" TargetMode="External"',
    )
    result = extract_specification(data, "XLSX")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates == ()
    assert result.warnings == ("XLSX_EXTERNAL_RELATIONSHIP",)
    assert result.original.sha256 == sha256(data).hexdigest()


def test_entrypoint_pdf_text_pages_logical_coordinates_and_duplicate_rows() -> None:
    header = "name|sku|unit|quantity|notes"
    repeated = "Valve|X-1|ea|0.25|note"
    data = make_synthetic_pdf(
        ("Section: Piping", "Subsection: Valve", header, repeated, repeated),
        ("Section: Wiring", header, "Cable|X-2|m|.5|note"),
        compressed=True,
    )
    result = extract_specification(data, "PDF")
    assert result.original.sha256 == sha256(data).hexdigest()
    assert result.original.size_bytes == len(data)
    assert result.sheet_names == ()
    assert result.page_count == 2
    assert result.status == "CANDIDATES_ONLY"
    rows = data_rows(result)
    assert [(row.coordinate.page, row.coordinate.row_start) for row in rows] == [
        (1, 4),
        (1, 5),
        (2, 3),
    ]
    assert rows[0].original_text == repeated
    assert rows[0].original_cells[-1].coordinate == "P1:L4:C5"
    assert rows[0].parsed_fields.quantity_decimal == "0.25"
    assert rows[1].parsed_fields.sku == "X-1"
    assert rows[1].parsed_fields.quantity_decimal == "0.25"
    assert [entry.label for entry in rows[0].hierarchy] == ["Piping", "Valve"]
    assert [entry.label for entry in rows[-1].hierarchy] == ["Wiring"]
    assert rows[-1].parsed_fields.quantity_decimal == "0.5"


def test_entrypoint_pdf_does_not_infer_page_header_layout_or_ocr() -> None:
    data = make_synthetic_pdf(
        ("name|sku|unit|quantity", "Valve|A1|ea|2"),
        ("Cable B2 3 m", "Valve|A1|ea|2"),
        (),
    )
    result = extract_specification(data, "PDF")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.page_count == 3
    assert "PDF_PAGE_WITHOUT_TEXT:3" in result.warnings
    assert len(data_rows(result)) == 1
    later = [row for row in result.candidates if row.coordinate.page == 2]
    assert all(row.parsed_fields.quantity_decimal is None for row in later)
    assert all(row.row_kind == "UNCLASSIFIED" for row in later)
    assert later[0].original_text == "Cable B2 3 m"
    assert later[1].original_text == "Valve|A1|ea|2"
    no_text = extract_specification(make_synthetic_pdf(()), "PDF")
    assert no_text.status == "NEEDS_MANUAL_REVIEW"
    assert no_text.page_count == 1
    assert no_text.candidates == ()
    assert "PDF_NO_EXTRACTABLE_TEXT" in no_text.warnings


@pytest.mark.parametrize("format", ["XLSX", "PDF"])
def test_entrypoint_corrupt_document_denies_without_partial_output(format: DocumentFormat) -> None:
    data = b"not a container"
    result = extract_specification(data, format)
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates == ()
    assert result.original.sha256 == sha256(data).hexdigest()
    assert result.warnings[0] in ("XLSX_MALFORMED", "PDF_INVALID")


def test_csv_aggregate_cells_and_text_budget_not_just_per_record_limits() -> None:
    data = (b"x," * (MAX_COLUMNS - 1) + b"x\n") * (MAX_CELLS // MAX_COLUMNS + 1)
    result = extract_specification(data, "CSV")
    assert result.candidates == ()
    assert result.warnings == ("RECORD_LIMIT",)
    data = (b"x" * MAX_FIELD_CHARS + b"\n") * (MAX_TOTAL_TEXT_CHARS // (2 * MAX_FIELD_CHARS) + 1)
    result = extract_specification(data, "CSV")
    assert result.candidates == ()
    assert result.warnings == ("TEXT_LIMIT",)


def test_repeated_hierarchy_projection_has_separate_aggregate_budget() -> None:
    label = b"A" * (MAX_FIELD_CHARS - len(b"Section: "))
    source = b"name,sku,unit,quantity\nSection: " + label + b"\n"
    source += b"Pump,A1,m,1\n" * (MAX_RESULT_TEXT_CHARS // len(label) + 1)
    result = extract_specification(source, "CSV")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates == ()
    assert result.warnings == ("CANDIDATE_OUTPUT_LIMIT",)


@pytest.mark.parametrize("explicit_style", [True, False])
def test_entrypoint_xlsx_zero_percent_style_is_not_a_decimal_quantity(explicit_style: bool) -> None:
    data = synthetic_workbook_styled_zero(explicit_style=explicit_style)
    result = extract_specification(data, "XLSX")
    row = data_rows(result)[0]
    assert row.original_cells[2].value == "0.125"
    assert row.original_cells[2].kind == "NUMBER"
    assert row.parsed_fields.quantity_decimal is None
    assert "XLSX_DISPLAY_FORMAT_NOT_APPLIED" in row.warnings
    assert "QUANTITY_DISPLAY_FORMAT_UNRESOLVED" in row.warnings
    assert result.status == "NEEDS_MANUAL_REVIEW"


def test_entrypoint_pdf_unknown_font_does_not_fallback_or_log_source(
    caplog: pytest.LogCaptureFixture,
) -> None:
    data = make_synthetic_pdf(("name|sku|unit|quantity", "Valve|A1|ea|2"))
    assert data.count(b"WinAnsiEncoding") == 1
    corrupted = data.replace(b"WinAnsiEncoding", b"SYNTHSECRET1234")
    assert len(corrupted) == len(data)
    old_factory = logging.getLogRecordFactory()
    caplog.set_level(logging.DEBUG, logger="pypdf")
    result = extract_specification(corrupted, "PDF")
    assert result.status == "NEEDS_MANUAL_REVIEW"
    assert result.candidates == ()
    assert result.warnings[0] in ("PDF_UNSUPPORTED_FEATURE", "PDF_INVALID")
    assert "SYNTHSECRET1234" not in caplog.text
    assert logging.getLogRecordFactory() is old_factory


def test_two_repeated_long_hierarchy_labels_do_not_amplify_small_source() -> None:
    # The source fits the raw text budget but the same two section labels
    # would otherwise recur in each of 1000 staged rows (~16 MiB of text).
    data = b"name,sku,unit,quantity\nSection: " + b"A" * 8000
    data += b"\nSubsection: " + b"B" * 8000 + b"\n"
    data += b"Pump,A1,m,1\n" * 1000
    assert len(data) < 32 * 1024
    result = extract_specification(data, "CSV")
    assert result.warnings == ("CANDIDATE_OUTPUT_LIMIT",)
    assert result.candidates == ()
    assert result.original.sha256 == sha256(data).hexdigest()
