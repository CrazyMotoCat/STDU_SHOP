"""Internal fixture-only source records and common extraction budgets."""

from dataclasses import dataclass
from typing import Literal

MAX_INPUT_BYTES = 4 * 1024 * 1024
MAX_RECORDS = 4096
MAX_COLUMNS = 128
MAX_CELLS = 32768
MAX_FIELD_CHARS = 8192
MAX_TOTAL_TEXT_CHARS = 2 * 1024 * 1024
MAX_RESULT_TEXT_CHARS = 8 * 1024 * 1024
MAX_SHEETS = 32
MAX_PAGES = 64
MAX_ARCHIVE_MEMBERS = 128
MAX_ARCHIVE_EXPANDED_BYTES = 16 * 1024 * 1024
MAX_ARCHIVE_MEMBER_BYTES = 4 * 1024 * 1024
MAX_ARCHIVE_EXPANSION_RATIO = 100

CellKind = Literal["TEXT", "NUMBER", "FORMULA", "EMPTY", "BOOLEAN", "ERROR", "DATE"]


class ExtractionFailure(ValueError):
    """Bounded stable diagnostic code; never embed original values or paths."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class SourceCoordinate:
    row_start: int
    row_end: int
    sheet: str | None = None
    page: int | None = None


@dataclass(frozen=True, slots=True)
class RawCell:
    column: int
    coordinate: str
    value: str | None
    kind: CellKind = "TEXT"


@dataclass(frozen=True, slots=True)
class RawRecord:
    coordinate: SourceCoordinate
    cells: tuple[RawCell, ...]
    raw_text: str | None = None
    warnings: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ParsedRecords:
    records: tuple[RawRecord, ...]
    warnings: tuple[str, ...] = ()
    sheet_names: tuple[str, ...] = ()
    page_count: int | None = None


@dataclass(slots=True)
class RecordBudget:
    rows: int = 0
    cells: int = 0
    text_chars: int = 0

    def add(self, record: RawRecord) -> None:
        self.rows += 1
        self.cells += len(record.cells)
        if self.rows > MAX_RECORDS or self.cells > MAX_CELLS:
            raise ExtractionFailure("RECORD_LIMIT")
        if len(record.cells) > MAX_COLUMNS or any(
            cell.column < 1 or cell.column > MAX_COLUMNS for cell in record.cells
        ):
            raise ExtractionFailure("COLUMN_LIMIT")
        values = [cell.value or "" for cell in record.cells]
        if record.raw_text is not None:
            # A logical record may contain multiple bounded fields.
            if len(record.raw_text) > MAX_FIELD_CHARS * MAX_COLUMNS:
                raise ExtractionFailure("TEXT_LIMIT")
            self.text_chars += len(record.raw_text)
        if any(len(value) > MAX_FIELD_CHARS for value in values):
            raise ExtractionFailure("FIELD_LIMIT")
        self.text_chars += sum(map(len, values))
        if self.text_chars > MAX_TOTAL_TEXT_CHARS:
            raise ExtractionFailure("TEXT_LIMIT")
