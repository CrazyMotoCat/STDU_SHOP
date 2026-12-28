"""Generated PDF inputs only; no external fixture, network or file access."""

import logging
from hashlib import sha256
from io import BytesIO
from typing import Final
from zlib import compress

import pypdf
import pytest
from pypdf import PageObject, PdfReader, PdfWriter, get_configuration
from pypdf import _utils as _pypdf_utils

from ingestion.specification_extraction_types import (
    MAX_COLUMNS,
    MAX_FIELD_CHARS,
    MAX_INPUT_BYTES,
    MAX_PAGES,
    ExtractionFailure,
    SourceCoordinate,
)
from ingestion.specification_pdf import parse_pdf

_IMAGE: Final = object()


def _stream(contents: bytes, metadata: bytes = b"") -> bytes:
    return (
        b"<< /Length "
        + str(len(contents)).encode()
        + b" "
        + metadata
        + b" >>\nstream\n"
        + contents
        + b"\nendstream"
    )


def _text_stream(lines: tuple[str, ...], *, compressed: bool) -> bytes:
    statements = [b"BT /F1 10 Tf 14 TL 36 700 Td"]
    for i, line in enumerate(lines):
        raw = line.encode("cp1252").replace(b"\\", b"\\\\").replace(b"(", b"\\(")
        raw = raw.replace(b")", b"\\)")
        if i:
            statements.append(b"T*")
        statements.append(b"(" + raw + b") Tj")
    statements.append(b"ET")
    contents = b"\n".join(statements)
    if compressed:
        return _stream(compress(contents), b"/Filter /FlateDecode")
    return _stream(contents)


def make_synthetic_pdf(
    *pages: tuple[str, ...] | object,
    root_entry: bytes = b"",
    compressed: bool = False,
    font_entry: bytes = b"",
) -> bytes:
    # A minimal, independently generated PDF 1.4 with valid xref offsets.
    # Each page owns a content stream, with an ordinary Type 1 font or a
    # one-pixel image (the text reader must never try to OCR that image).
    children = b" ".join(f"{5 + 2 * i} 0 R".encode() for i in range(len(pages)))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R " + root_entry + b" >>",
        b"<< /Type /Pages /Kids [" + children + b"] /Count " + str(len(pages)).encode() + b" >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding "
        + font_entry
        + b" >>",
        _stream(
            bytes([128]),
            b"/Type /XObject /Subtype /Image /ColorSpace /DeviceGray "
            b"/BitsPerComponent 8 /Width 1 /Height 1",
        ),
    ]
    for i, page in enumerate(pages):
        content_ref = str(6 + 2 * i).encode()
        if page is _IMAGE:
            resources = b"<< /XObject << /Im1 4 0 R >> >>"
            content = _stream(b"q 1 0 0 1 10 10 cm /Im1 Do Q")
        else:
            assert isinstance(page, tuple)
            resources = b"<< /Font << /F1 3 0 R >> >>"
            content = _text_stream(page, compressed=compressed)
        objects.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources "
            + resources
            + b" /Contents "
            + content_ref
            + b" 0 R >>"
        )
        objects.append(content)
    buffer = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for ref, obj in enumerate(objects, start=1):
        offsets.append(len(buffer))
        buffer.extend(f"{ref} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref_offset = len(buffer)
    size = len(objects) + 1
    buffer.extend(f"xref\n0 {size}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        buffer.extend(f"{offset:010d} 00000 n \n".encode())
    buffer.extend(
        f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode()
    )
    return bytes(buffer)


def test_text_pdf_preserves_pages_order_lexical_values_and_duplicate_rows() -> None:
    first = ("Name |SKU|Unit|Qty|Note", "Relay |01-A|m|2.50|")
    last = ("Relay |01-A|m|2.50|", "Cable   without columns", "Résumé (rev 2)")
    source = make_synthetic_pdf(first, last)
    original_digest = sha256(source).digest()
    results = parse_pdf(source)
    assert results.warnings == ()
    assert results.page_count == 2
    assert tuple(row.raw_text for row in results.records) == (*first, *last)
    assert [row.coordinate for row in results.records] == [
        SourceCoordinate(1, 1, page=1),
        SourceCoordinate(2, 2, page=1),
        SourceCoordinate(1, 1, page=2),
        SourceCoordinate(2, 2, page=2),
        SourceCoordinate(3, 3, page=2),
    ]
    repeated = results.records[2].cells
    assert [cell.value for cell in repeated] == ["Relay ", "01-A", "m", "2.50", ""]
    assert [cell.coordinate for cell in repeated] == [f"P2:L1:C{i}" for i in range(1, 6)]
    assert repeated[-1].kind == "EMPTY"
    assert len(results.records[3].cells) == 1  # never infer table columns from whitespace
    assert sha256(source).digest() == original_digest


def test_compressed_text_stream_preserves_raw_rows_and_page_order() -> None:
    result = parse_pdf(make_synthetic_pdf(("Article|Qty",), ("X-001|0.25",), compressed=True))
    assert [(row.coordinate.page, row.raw_text) for row in result.records] == [
        (1, "Article|Qty"),
        (2, "X-001|0.25"),
    ]
    assert result.warnings == ()
    assert result.page_count == 2


def test_image_only_and_mixed_pages_are_reported_without_ocr() -> None:
    all_images = parse_pdf(make_synthetic_pdf(_IMAGE, _IMAGE))
    assert all_images.records == ()
    assert all_images.page_count == 2
    assert all_images.warnings == (
        "PDF_NO_EXTRACTABLE_TEXT",
        "PDF_PAGE_WITHOUT_TEXT:1",
        "PDF_PAGE_WITHOUT_TEXT:2",
    )
    mixed = parse_pdf(make_synthetic_pdf(_IMAGE, ("Terminal strip",), _IMAGE))
    assert [r.raw_text for r in mixed.records] == ["Terminal strip"]
    assert mixed.records[0].coordinate.page == 2
    assert mixed.page_count == 3
    assert mixed.warnings == ("PDF_PAGE_WITHOUT_TEXT:1", "PDF_PAGE_WITHOUT_TEXT:3")


def test_zero_pages_requires_manual_review() -> None:
    result = parse_pdf(make_synthetic_pdf())
    assert result.records == ()
    assert result.page_count == 0
    assert result.warnings == ("PDF_NO_EXTRACTABLE_TEXT",)


@pytest.mark.parametrize("password", ["", "fixture-only-password"])
def test_encrypted_pdf_is_rejected_even_when_empty_password(password: str) -> None:
    with PdfReader(BytesIO(make_synthetic_pdf(("Hidden fixture",))), strict=True) as input_pdf:
        writer = PdfWriter()
        writer.append_pages_from_reader(input_pdf)
        writer.encrypt(password)
        output = BytesIO()
        writer.write(output)
    with pytest.raises(ExtractionFailure) as error:
        parse_pdf(output.getvalue())
    assert error.value.code == "PDF_ENCRYPTED"


@pytest.mark.parametrize(
    ("contents", "code"),
    [
        (b"", "PDF_INVALID"),
        (b"not a PDF", "PDF_INVALID"),
        (make_synthetic_pdf(("truncated",))[:-20], "PDF_INVALID"),
        (b"%PDF-1.4\nThis is not a document\n%%EOF\n", "PDF_INVALID"),
        (
            make_synthetic_pdf(("safe text",), root_entry=b"/AcroForm << /Fields [] >>"),
            "PDF_UNSUPPORTED_FEATURE",
        ),
        (make_synthetic_pdf(("valid earlier row",), ("x" * (MAX_FIELD_CHARS + 1),)), "FIELD_LIMIT"),
        (make_synthetic_pdf(("|".join(["x"] * (MAX_COLUMNS + 1)),)), "COLUMN_LIMIT"),
        (make_synthetic_pdf(*[("page",)] * (MAX_PAGES + 1)), "PAGE_LIMIT"),
        (b"?" * (MAX_INPUT_BYTES + 1), "INPUT_LIMIT"),
    ],
    ids=[
        "empty",
        "wrong-type",
        "truncated",
        "invalid-xref",
        "active-form",
        "field-cap",
        "column-cap",
        "page-cap",
        "input-cap",
    ],
)
def test_invalid_or_over_budget_pdf_returns_no_partial_rows(contents: bytes, code: str) -> None:
    previous_configuration = get_configuration()
    with pytest.raises(ExtractionFailure) as error:
        parse_pdf(contents)
    assert error.value.code == code
    assert get_configuration() == previous_configuration


@pytest.mark.parametrize("disabled", [False, True])
def test_unknown_font_encoding_is_rejected_without_logging_document_values(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch, disabled: bool
) -> None:
    marker = b"SYNTHSECRET1234"
    source = make_synthetic_pdf(("Name|Qty", "Coil|2"))
    assert len(marker) == len(b"WinAnsiEncoding")
    source = source.replace(b"WinAnsiEncoding", marker)
    logger = logging.getLogger("pypdf._cmap")
    monkeypatch.setattr(logger, "disabled", disabled)
    caplog.set_level(logging.WARNING, logger="pypdf")
    with pytest.raises(ExtractionFailure) as error:
        parse_pdf(source)
    assert error.value.code == "PDF_UNSUPPORTED_FEATURE"
    assert marker.decode() not in caplog.text
    assert logger.disabled == disabled


@pytest.mark.parametrize("disabled", [False, True])
def test_library_recovery_diagnostic_fails_closed_even_when_logger_disabled(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch, disabled: bool
) -> None:
    source = make_synthetic_pdf(("Coil|2",), font_entry=b"/Widths (SYNTHSECRET1234)")
    logger = logging.getLogger("pypdf.generic._font")
    monkeypatch.setattr(logger, "disabled", disabled)
    caplog.set_level(logging.WARNING, logger="pypdf")
    before = vars(_pypdf_utils)["logging"]
    factory = logging.getLogRecordFactory()
    with pytest.raises(ExtractionFailure) as error:
        parse_pdf(source)
    assert error.value.code == "PDF_INVALID"
    assert "SYNTHSECRET1234" not in caplog.text
    assert logger.disabled == disabled
    assert vars(_pypdf_utils)["logging"] is before
    assert logging.getLogRecordFactory() is factory


def test_swallowed_diagnostic_still_denies_candidates_and_restores_logging(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    def extract_with_recovery(*_args: object, **_kwargs: object) -> str:
        logging.getLogger("synthetic.control").warning("independent control")
        try:
            _pypdf_utils.logger_warning("SYNTHSECRET1234", source="pypdf.fixture")
        except ExtractionFailure:
            return "Name|Qty\nCoil|2"
        raise AssertionError("diagnostic must not reach logging")

    before = vars(_pypdf_utils)["logging"]
    factory = logging.getLogRecordFactory()
    caplog.set_level(logging.WARNING)
    with monkeypatch.context() as patch:
        patch.setattr(PageObject, "extract_text", extract_with_recovery)
        with pytest.raises(ExtractionFailure) as error:
            parse_pdf(make_synthetic_pdf(("Name|Qty", "Coil|2")))
    assert error.value.code == "PDF_INVALID"
    assert vars(_pypdf_utils)["logging"] is before
    assert logging.getLogRecordFactory() is factory
    assert "independent control" in caplog.text
    assert "SYNTHSECRET1234" not in caplog.text
    _pypdf_utils.logger_warning("ordinary post-parse message", source="pypdf.fixture")
    assert "ordinary post-parse message" in caplog.text
    assert parse_pdf(make_synthetic_pdf(("Name|Qty", "Coil|2"))).warnings == ()


def test_pinned_pdf_diagnostic_hook_fails_closed_if_layout_or_version_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = make_synthetic_pdf(("name|sku|unit|quantity", "Valve|A1|ea|2"))
    with monkeypatch.context() as context:
        context.setattr(pypdf, "__version__", "unexpected-version")
        with pytest.raises(ExtractionFailure, match="PDF_UNSUPPORTED_FEATURE"):
            parse_pdf(data)
    with monkeypatch.context() as context:
        # Only the library's module-local binding is affected; do not mutate
        # standard logging or the caller's configuration.
        from pypdf import _utils

        previous = object()
        context.setattr(_utils, "logging", previous)
        with pytest.raises(ExtractionFailure, match="PDF_UNSUPPORTED_FEATURE"):
            parse_pdf(data)
        assert vars(_utils)["logging"] is previous
    assert parse_pdf(data).records
