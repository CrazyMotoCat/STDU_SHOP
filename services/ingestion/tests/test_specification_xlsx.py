"""Synthetic, in-memory workbook cases for the isolated specification reader."""

import io
import struct
import zipfile
from xml.sax.saxutils import escape

import pytest

from ingestion import specification_extraction_types as contract
from ingestion import specification_xlsx as xlsx
from ingestion.specification_extraction_types import ExtractionFailure

_BASE = "http://schemas.openxmlformats.org/"
_BOOK = _BASE + "spreadsheetml/2006/main"
_DOC_REL = _BASE + "officeDocument/2006/relationships"
_PKG_REL = _BASE + "package/2006/relationships"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
_CT = "[Content_Types].xml"
_WR = "xl/_rels/workbook.xml.rels"
_S1 = "xl/worksheets/input.xml"
_S2 = "xl/worksheets/other.xml"
_SS = "xl/sharedStrings.xml"
_WB = "xl/workbook.xml"


def _zip(parts: dict[str, bytes], *, compressed: bool = True) -> bytes:
    out = io.BytesIO()
    method = zipfile.ZIP_DEFLATED if compressed else zipfile.ZIP_STORED
    with zipfile.ZipFile(out, "w", method) as package:
        for path, content in parts.items():
            package.writestr(path, content)
    return out.getvalue()


def _text(ref: str, value: str) -> str:
    return f'<c r="{ref}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'


def _sheet(content: str, *, suffix: str = "") -> bytes:
    return (
        f'<worksheet xmlns="{_BOOK}"><sheetData>{content}</sheetData>{suffix}</worksheet>'
    ).encode()


def _row(num: int, *cells: str) -> str:
    return f'<row r="{num}">' + "".join(cells) + "</row>"


def _parts() -> dict[str, bytes]:
    headers = ["Name", "SKU", "Quantity", "Unit", "Notes"]
    header = _row(1, *[_text(f"{col}1", val) for col, val in zip("ABCDE", headers, strict=True)])

    def item(num: int) -> str:
        return _row(
            num,
            f'<c r="A{num}" t="s"><v>0</v></c>',
            _text(f"B{num}", "0017"),
            f'<c r="C{num}"><v>1.250</v></c>',
            _text(f"D{num}", "m"),
        )

    types = {
        "xl/workbook.xml": "sheet.main",
        _S1: "worksheet",
        _S2: "worksheet",
        _SS: "sharedStrings",
    }
    overrides = "".join(
        f'<Override PartName="/{path}" ContentType="{_MIME}{t}+xml"/>' for path, t in types.items()
    )
    return {
        _CT: (
            f'<Types xmlns="{_BASE}package/2006/content-types">'
            '<Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>' + overrides + "</Types>"
        ).encode(),
        "_rels/.rels": (
            f'<Relationships xmlns="{_PKG_REL}">'
            f'<Relationship Id="book" Type="{_DOC_REL}/officeDocument" '
            'Target="xl/workbook.xml"/></Relationships>'
        ).encode(),
        _WB: (
            f'<workbook xmlns="{_BOOK}" xmlns:r="{_DOC_REL}"><sheets>'
            '<sheet name="First" sheetId="3" r:id="input"/>'
            '<sheet name="Модули" sheetId="8" r:id="other"/></sheets></workbook>'
        ).encode(),
        _WR: (
            f'<Relationships xmlns="{_PKG_REL}">'
            f'<Relationship Id="other" Type="{_DOC_REL}/worksheet" '
            'Target="/xl/worksheets/other.xml"/>'
            f'<Relationship Id="input" Type="{_DOC_REL}/worksheet" Target="worksheets/input.xml"/>'
            f'<Relationship Id="strings" Type="{_DOC_REL}/sharedStrings" '
            'Target="sharedStrings.xml"/>'
            "</Relationships>"
        ).encode(),
        _SS: (
            f'<sst xmlns="{_BOOK}"><si><r><t>Cab</t></r><r><t>le</t></r>'
            '<rPh sb="0" eb="1"><t>phonetic, not cell text</t></rPh></si></sst>'
        ).encode(),
        _S1: _sheet(
            header
            + _row(2, _text("A2", "SECTION"), _text("B2", "Panel A"))
            + _row(3, _text("A3", "SUBSECTION"), _text("B3", "Feeders"))
            + item(6)
            + item(8)
        ),
        _S2: _sheet(
            header + _row(42, _text("A42", "Реле"), _text("E42", " Точно как в источнике "))
        ),
    }


def synthetic_workbook() -> bytes:
    """Generated two-sheet XLSX with headings, repeats, lexical values and sparse rows."""
    return _zip(_parts())


def test_workbook_order_coordinates_and_duplicate_rows() -> None:
    data = synthetic_workbook()
    result = xlsx.parse_xlsx(data)
    assert result.warnings == ()
    assert result.sheet_names == ("First", "Модули")
    assert [
        (r.coordinate.sheet, r.coordinate.row_start, r.coordinate.row_end) for r in result.records
    ] == [("First", i, i) for i in [1, 2, 3, 6, 8]] + [("Модули", 1, 1), ("Модули", 42, 42)]
    for i, index in [(6, 3), (8, 4)]:
        assert [(c.column, c.coordinate, c.value, c.kind) for c in result.records[index].cells] == [
            (1, f"A{i}", "Cable", "TEXT"),
            (2, f"B{i}", "0017", "TEXT"),
            (3, f"C{i}", "1.250", "NUMBER"),
            (4, f"D{i}", "m", "TEXT"),
        ]
    assert [(c.column, c.value) for c in result.records[-1].cells] == [
        (1, "Реле"),
        (5, " Точно как в источнике "),
    ]
    assert xlsx.parse_xlsx(_zip(_parts(), compressed=False)) == result


def test_formula_cache_is_not_a_value_and_blanks_do_not_shift_coordinates() -> None:
    parts = _parts()
    parts[_S1] = _sheet(
        _row(
            100,
            '<c r="A100"><f>1+2</f><v>999</v></c>',
            '<c r="C100"/>',
            '<c r="AA100" s="2"><v>7.90</v></c>',
            '<c r="AB100" t="b"><v>1</v></c>',
            '<c r="AC100" t="e"><v>#N/A</v></c>',
            '<c r="AD100"><f t="shared" si="0"/></c>',
            '<c r="AE100" t="d"><v>2026-03-01</v></c>',
        )
        + '<row r="102" hidden="1"/>',
        suffix='<mergeCells count="1"><mergeCell ref="A101:B101"/></mergeCells>',
    )
    parts[_S2] = _sheet("")
    parts[_WB] = parts[_WB].replace(b'sheetId="8"', b'state="hidden" sheetId="8"')
    result = xlsx.parse_xlsx(_zip(parts))
    assert result.sheet_names == ("First", "Модули")  # Empty hidden sheet is still in source order.
    assert [r.coordinate.row_start for r in result.records] == [100, 102]
    assert result.records[1].cells == ()
    assert result.records[1].warnings == ("XLSX_HIDDEN_ROW_INCLUDED",)
    assert [(c.column, c.kind, c.value) for c in result.records[0].cells] == [
        (1, "FORMULA", "1+2"),
        (3, "EMPTY", None),
        (27, "NUMBER", "7.90"),
        (28, "BOOLEAN", "1"),
        (29, "ERROR", "#N/A"),
        (30, "FORMULA", None),
        (31, "DATE", "2026-03-01"),
    ]
    assert result.records[0].warnings == (
        "XLSX_DISPLAY_FORMAT_NOT_APPLIED",
        "XLSX_ERROR_CELL",
        "XLSX_FORMULA_NOT_EVALUATED",
    )
    assert result.warnings == (
        "XLSX_EMPTY_SHEET",
        "XLSX_HIDDEN_SHEET_INCLUDED",
        "XLSX_MERGES_NOT_EXPANDED",
    )


@pytest.mark.parametrize(
    ("name", "before", "after"),
    [
        (_CT, b"sheet.main+xml", b"macroEnabled.main+xml"),
        (_CT, b"/xl/worksheets/input.xml", b"/unknown.xml"),
        (_CT, b"spreadsheetml.worksheet+xml", b"spreadsheetml.sharedStrings+xml"),
        (_WR, b'Id="other"', b'Id="input"'),
        (_WR, b'Target="worksheets/input.xml"', b'Target="../input.xml"'),
        (_WR, b'Target="worksheets/input.xml"', b'Target="missing.xml"'),
        (_WR, b'Target="worksheets/input.xml"', b'TargetMode="External" Target="about:blank"'),
        (_WB, b'r:id="input"', b'r:id="strings"'),
        (_WB, b'r:id="other"', b'r:id="input"'),
        (_WB, b'sheetId="8"', b'sheetId="3"'),
        (_S1, b'r="A6"', b'r="A7"'),
        (_S1, b'r="8"', b'r="6"'),
        (_S1, b'r="A6"', b'r="XFD6"'),
        (_S1, b'r="B6"', b'r="A6"'),
        (_S1, b'r="A8"', b'r="a8"'),
        (_S1, b"<v>0</v>", b"<v>1</v>"),
        (_S1, b"<v>1.250</v>", b"<v>unknown</v>"),
        (_S1, b'<c r="C6">', b'<c r="C6" t="str">'),
        (_S1, b"<v>1.250</v>", b"<unsupportedCellDatum/>"),
        (_SS, b"</sst>", b"</truncated>"),
    ],
)
def test_invalid_metadata_or_coordinates_fail_as_a_whole(
    name: str, before: bytes, after: bytes
) -> None:
    parts = _parts()
    assert before in parts[name]
    parts[name] = parts[name].replace(before, after)
    with pytest.raises(ExtractionFailure):
        xlsx.parse_xlsx(_zip(parts))


@pytest.mark.parametrize("encoding", ["utf-8", "utf-16"])
def test_dtd_is_rejected_by_xml_parser_across_encodings(encoding: str) -> None:
    parts = _parts()
    parts[_SS] = ("<!DOCTYPE sst>" + parts[_SS].decode()).encode(encoding)
    with pytest.raises(ExtractionFailure, match="XLSX_DTD_FORBIDDEN"):
        xlsx.parse_xlsx(_zip(parts))


@pytest.mark.parametrize(
    "name",
    [
        "../wrong.xml",
        "xl/VBAProject.bin",
        "xl/unlisted.xml",
        "xl/../sharedStrings.xml",
        "XL/SHAREDSTRINGS.XML",
    ],
)
def test_unverified_or_ambiguous_parts_are_rejected(name: str) -> None:
    parts = _parts()
    parts[name] = b"<unused/>"
    with pytest.raises(ExtractionFailure):
        xlsx.parse_xlsx(_zip(parts))


@pytest.mark.parametrize(
    ("limit", "value"),
    [
        ("MAX_INPUT_BYTES", 512),
        ("MAX_ARCHIVE_MEMBERS", 3),
        ("MAX_ARCHIVE_MEMBER_BYTES", 128),
        ("MAX_ARCHIVE_EXPANDED_BYTES", 512),
        ("MAX_ARCHIVE_EXPANSION_RATIO", 1),
        ("MAX_SHEETS", 1),
        ("_MAX_XML_DEPTH", 2),
        ("_MAX_XML_NODES", 5),
        ("MAX_FIELD_CHARS", 1),
    ],
)
def test_budgets_are_enforced_on_small_ordinary_fixtures(
    monkeypatch: pytest.MonkeyPatch, limit: str, value: int
) -> None:
    monkeypatch.setattr(xlsx, limit, value)
    with pytest.raises(ExtractionFailure):
        xlsx.parse_xlsx(synthetic_workbook())


def test_encrypted_flag_missing_entries_and_incomplete_archive() -> None:
    ordinary = synthetic_workbook()
    flagged = bytearray(ordinary)
    cd = struct.unpack_from("<I", flagged, len(flagged) - 6)[0]
    # Synthetic unsupported-format flag; no encryption or secret data involved.
    flagged[cd + 8] |= 1
    with pytest.raises(ExtractionFailure, match="XLSX_ENCRYPTED"):
        xlsx.parse_xlsx(bytes(flagged))
    parts = _parts()
    del parts[_SS]
    for invalid in [b"", b"not an xlsx", ordinary[:-10], _zip(parts)]:
        with pytest.raises(ExtractionFailure):
            xlsx.parse_xlsx(invalid)


@pytest.mark.parametrize(
    ("name", "limit"),
    [
        ("MAX_RECORDS", 4),
        ("MAX_CELLS", 10),
        ("MAX_TOTAL_TEXT_CHARS", 20),
    ],
)
def test_shared_record_budget_applies_across_workbook(
    monkeypatch: pytest.MonkeyPatch, name: str, limit: int
) -> None:
    monkeypatch.setattr(contract, name, limit)
    with pytest.raises(ExtractionFailure):
        xlsx.parse_xlsx(synthetic_workbook())


def test_stream_writer_data_descriptors() -> None:
    # Standard non-seekable ZIP output places CRC and sizes after each member.
    class Sink(io.BytesIO):
        def seek(self, offset: int, whence: int = 0, /) -> int:
            raise io.UnsupportedOperation("sequential synthetic writer")

    out = Sink()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as package:
        for path, content in _parts().items():
            package.writestr(path, content)
    assert xlsx.parse_xlsx(out.getvalue()) == xlsx.parse_xlsx(synthetic_workbook())


def synthetic_workbook_styled_zero(*, explicit_style: bool = True) -> bytes:
    """Synthetic workbook with percentage-formatted quantity at style index zero."""
    parts = _parts()
    # The first cell style is explicitly a standard percentage format, not a
    # promise that any of its stored numeric values are display quantities.
    parts["xl/styles.xml"] = (
        f'<styleSheet xmlns="{_BOOK}">'
        '<cellXfs count="1"><xf numFmtId="9" applyNumberFormat="1"/></cellXfs>'
        "</styleSheet>"
    ).encode()
    parts[_WR] = parts[_WR].replace(
        b"</Relationships>",
        (
            f'<Relationship Id="styles" Type="{_DOC_REL}/styles" Target="styles.xml"/>'
            "</Relationships>"
        ).encode(),
    )
    parts[_CT] = parts[_CT].replace(
        b"</Types>",
        (f'<Override PartName="/xl/styles.xml" ContentType="{_MIME}styles+xml"/></Types>').encode(),
    )
    parts[_S1] = parts[_S1].replace(b"<v>1.250</v>", b"<v>0.125</v>")
    if explicit_style:
        parts[_S1] = parts[_S1].replace(b'r="C6"', b'r="C6" s="0"')
    return _zip(parts)


@pytest.mark.parametrize("explicit_style", [False, True])
def test_style_zero_is_not_assumed_to_be_general_format(explicit_style: bool) -> None:
    result = xlsx.parse_xlsx(synthetic_workbook_styled_zero(explicit_style=explicit_style))
    for record in result.records[3:5]:
        assert record.cells[2].value == "0.125"
        assert record.cells[2].kind == "NUMBER"
        assert record.warnings == ("XLSX_DISPLAY_FORMAT_NOT_APPLIED",)
    assert result.records[0].warnings == ()  # Text-only header, no numeric ambiguity.


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (b'r="C6"', b'r="C6" s="0"'),
        (b'<row r="6">', b'<row r="6" s="0" customFormat="1">'),
        (b'<row r="6">', b'<row r="6" customFormat="1">'),
        (b"<sheetData>", b'<cols><col min="3" max="3" style="0"/></cols><sheetData>'),
        (
            b"</worksheet>",
            b'<conditionalFormatting sqref="C6:C8"/></worksheet>',
        ),
    ],
)
def test_unresolved_inherited_display_is_flagged_even_without_styles_part(
    before: bytes, after: bytes
) -> None:
    parts = _parts()
    assert before in parts[_S1]
    parts[_S1] = parts[_S1].replace(before, after)
    result = xlsx.parse_xlsx(_zip(parts))
    assert result.records[3].cells[2].value == "1.250"
    assert result.records[3].warnings == ("XLSX_DISPLAY_FORMAT_NOT_APPLIED",)
