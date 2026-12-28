"""Offline text projections of synthetic PDFs, not a document admission or renderer.

Coordinates are one-based *extracted logical lines*, not visual/physical table
rows. Only an explicit pipe divides cells; plain prose stays in one raw cell.
These library and output budgets do not replace process CPU/RSS/wall limits
or the approved scanner and isolated worker required before any real input.
"""

import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from io import BytesIO, StringIO
from threading import RLock

import pypdf
from pypdf import PdfReader, apply_configuration
from pypdf import _utils as _pypdf_utils
from pypdf.errors import LimitReachedError
from pypdf.generic import DictionaryObject, NameObject

from .specification_extraction_types import (
    MAX_COLUMNS,
    MAX_INPUT_BYTES,
    MAX_PAGES,
    MAX_TOTAL_TEXT_CHARS,
    ExtractionFailure,
    ParsedRecords,
    RawCell,
    RawRecord,
    RecordBudget,
    SourceCoordinate,
)

# Per-stream/work limits of the pinned pypdf release; no decoder subprocess,
# rendering, attachments, annotations, paths, or URLs are needed for text.
_MAX_DECODED_STREAM = 2 * 1024 * 1024
_MAX_OBJECT_ENTRIES = 16_384
_MAX_STREAM_OPERATIONS = 65_536
_SUPPORTED_FONT_ENCODINGS = frozenset(
    {
        "/StandardEncoding",
        "/WinAnsiEncoding",
        "/MacRomanEncoding",
        "/PDFDocEncoding",
        "/Symbol",
        "/ZapfDingbats",
        "/Identity-H",
        "/Identity-V",
    }
)


@dataclass(slots=True)
class _PdfDiagnosticState:
    emitted: bool = False


_ACTIVE_DIAGNOSTIC: ContextVar[_PdfDiagnosticState | None] = ContextVar(
    "specification_pdf_diagnostic", default=None
)
_DIAGNOSTIC_LOCK = RLock()


class _DiagnosticLogging:
    def __init__(self, previous_get_logger: Callable[[str | None], logging.Logger]) -> None:
        self._previous_get_logger = previous_get_logger

    def getLogger(self, name: str | None = None) -> logging.Logger:
        state = _ACTIVE_DIAGNOSTIC.get()
        if state is not None:
            # Do not let source-derived messages or values reach any logger,
            # handler, formatter, custom record factory, or last-resort sink.
            state.emitted = True
            raise ExtractionFailure("PDF_INVALID")
        return self._previous_get_logger(name)


@contextmanager
def _reject_pdf_diagnostics() -> Iterator[None]:
    # The pinned pypdf 6.21.4 diagnostic helpers use their module-local
    # logging.getLogger() for parser warnings/errors, even if logging is
    # disabled. Guard only that binding (not Python's global logging config).
    # Audit this hook against the implementation on dependency upgrades.
    with _DIAGNOSTIC_LOCK:
        namespace = vars(_pypdf_utils)
        previous = namespace.get("logging")
        if pypdf.__version__ != "6.21.4" or previous is not logging:
            # This private hook is audited only against the pinned release
            # and its standard module binding. An unexpected layout or guard
            # nesting must not silently disable the diagnostic protection.
            raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")
        state = _PdfDiagnosticState()
        token = _ACTIVE_DIAGNOSTIC.set(state)
        try:
            namespace["logging"] = _DiagnosticLogging(logging.getLogger)
            yield
            # A library fallback may catch an exception from its diagnostic.
            # Returning any candidate in that case would be unsafe.
            if state.emitted:
                raise ExtractionFailure("PDF_INVALID")
        finally:
            namespace["logging"] = previous
            _ACTIVE_DIAGNOSTIC.reset(token)


def _validate_fonts(resources: DictionaryObject) -> None:
    if "/Font" not in resources:
        return
    fonts = resources["/Font"]
    if not isinstance(fonts, DictionaryObject):
        raise ExtractionFailure("PDF_INVALID")
    for name in fonts:
        font = fonts[name]
        if not isinstance(font, DictionaryObject):
            raise ExtractionFailure("PDF_INVALID")
        if "/Encoding" in font:
            encoding = font["/Encoding"]
            # Don't permit pypdf's permissive unknown-encoding substitution.
            # Custom/dictionary CMaps are outside this fixture-only profile.
            if not isinstance(encoding, NameObject) or encoding not in _SUPPORTED_FONT_ENCODINGS:
                raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")


def _collect(reader: PdfReader) -> ParsedRecords:
    if reader.is_encrypted:
        # Never accept even an encrypted file which opens with an empty password.
        raise ExtractionFailure("PDF_ENCRYPTED")
    root = reader.root_object
    if any(key in root for key in ("/OpenAction", "/AA", "/AcroForm", "/Collection", "/AF")):
        raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")
    if "/Names" in root:
        names = root["/Names"]
        if not isinstance(names, DictionaryObject) or any(
            key in names for key in ("/JavaScript", "/EmbeddedFiles", "/Renditions")
        ):
            raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")

    page_count = len(reader.pages)
    if page_count > MAX_PAGES:
        raise ExtractionFailure("PAGE_LIMIT")
    records: list[RawRecord] = []
    warnings: list[str] = []
    budget = RecordBudget()
    extracted_chars = 0
    visited_chars = 0

    def meter_text(text: str, *_unused: object) -> None:
        nonlocal visited_chars
        visited_chars += len(text)
        if visited_chars > MAX_TOTAL_TEXT_CHARS:
            raise ExtractionFailure("TEXT_LIMIT")

    for page_number, page in enumerate(reader.pages, start=1):
        if any(key in page for key in ("/AA", "/Annots", "/AF")):
            raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")
        # pypdf may silently skip malformed form XObjects. Don't present an
        # incomplete traversal as an extracted specification. Images stay raw;
        # they are never decoded, rendered, or passed to OCR by this helper.
        resources = page.get_inherited("/Resources")
        if resources is not None:
            if not isinstance(resources, DictionaryObject):
                raise ExtractionFailure("PDF_INVALID")
            _validate_fonts(resources)
            if "/XObject" in resources:
                xobjects = resources["/XObject"]
                if not isinstance(xobjects, DictionaryObject):
                    raise ExtractionFailure("PDF_INVALID")
                for name in xobjects:
                    obj = xobjects[name]
                    if not isinstance(obj, DictionaryObject) or obj.get("/Subtype") != "/Image":
                        raise ExtractionFailure("PDF_UNSUPPORTED_FEATURE")
        text = page.extract_text(extraction_mode="plain", visitor_text=meter_text)
        extracted_chars += len(text)
        if extracted_chars > MAX_TOTAL_TEXT_CHARS:
            raise ExtractionFailure("TEXT_LIMIT")
        if not text.strip():
            warnings.append(f"PDF_PAGE_WITHOUT_TEXT:{page_number}")
            continue
        for line_number, raw in enumerate(StringIO(text, newline=None), start=1):
            line = raw.removesuffix("\n")
            values = line.split("|", MAX_COLUMNS)
            if len(values) > MAX_COLUMNS:
                raise ExtractionFailure("COLUMN_LIMIT")
            record = RawRecord(
                coordinate=SourceCoordinate(line_number, line_number, page=page_number),
                cells=tuple(
                    RawCell(
                        column,
                        f"P{page_number}:L{line_number}:C{column}",
                        value,
                        "TEXT" if value else "EMPTY",
                    )
                    for column, value in enumerate(values, start=1)
                ),
                raw_text=line,
            )
            budget.add(record)
            records.append(record)
    if not records:
        warnings.insert(0, "PDF_NO_EXTRACTABLE_TEXT")
    return ParsedRecords(tuple(records), tuple(warnings), page_count=page_count)


def parse_pdf(data: bytes) -> ParsedRecords:
    """Return text candidates or explicit manual-review diagnostics, without OCR."""
    if not isinstance(data, bytes):
        raise ExtractionFailure("PDF_INVALID")
    if len(data) > MAX_INPUT_BYTES:
        raise ExtractionFailure("INPUT_LIMIT")
    if not data.startswith(b"%PDF-") or not data.rstrip(b" \t\r\n\f\0").endswith(b"%%EOF"):
        raise ExtractionFailure("PDF_INVALID")
    try:
        with (
            _reject_pdf_diagnostics(),
            BytesIO(data) as stream,
            apply_configuration(
                disable_legacy_handling=True,
                maximum_declared_stream_length=MAX_INPUT_BYTES,
                array_based_stream_maximum_output_length=_MAX_DECODED_STREAM,
                array_maximum_element_count=_MAX_OBJECT_ENTRIES,
                dictionary_maximum_element_count=_MAX_OBJECT_ENTRIES,
                zlib_maximum_output_length=_MAX_DECODED_STREAM,
                zlib_maximum_recovery_input_length=0,
                lzw_maximum_output_length=_MAX_DECODED_STREAM,
                brotli_maximum_output_length=_MAX_DECODED_STREAM,
                run_length_maximum_output_length=_MAX_DECODED_STREAM,
                jbig2_maximum_output_length=_MAX_DECODED_STREAM,
                jbig2dec_binary=None,
                image_maximum_buffer_size=_MAX_DECODED_STREAM,
                flate_maximum_columns=16_384,
                flate_maximum_row_length=65_536,
                stream_filters_maximum_length=4,
                stream_decoding_work_maximum_length=4 * _MAX_DECODED_STREAM,
                stream_parsing_work_maximum_count=_MAX_STREAM_OPERATIONS,
                page_tree_maximum_entries=4 * MAX_PAGES,
                page_tree_maximum_depth=16,
                page_tree_maximum_page_entries=64 * MAX_PAGES,
                xform_maximum_invocations_per_extraction=16,
            ),
            PdfReader(
                stream,
                strict=True,
                root_object_recovery_limit=0,
                xref_stream_maximum_entries=_MAX_OBJECT_ENTRIES,
            ) as reader,
        ):
            return _collect(reader)
    except ExtractionFailure:
        raise
    except LimitReachedError, MemoryError, RecursionError, OverflowError:
        raise ExtractionFailure("PDF_RESOURCE_LIMIT") from None
    except Exception:
        # pypdf documents that damaged PDFs can raise non-PdfReadError
        # exceptions. Do not return input text or partial records on failure.
        raise ExtractionFailure("PDF_INVALID") from None
