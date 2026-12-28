"""Bounded CSV source records; no filesystem or dialect/encoding guessing."""

import csv
import io
from typing import Literal

from .specification_extraction_types import (
    MAX_COLUMNS,
    MAX_FIELD_CHARS,
    MAX_INPUT_BYTES,
    ExtractionFailure,
    ParsedRecords,
    RawCell,
    RawRecord,
    RecordBudget,
    SourceCoordinate,
)

CsvEncoding = Literal["UTF-8", "UTF-16-BOM", "WINDOWS-1251"]
CsvDelimiter = Literal[",", ";", "\t"]


def _validate_csv_quoting(text: str, delimiter: CsvDelimiter) -> None:
    # Python's strict csv.reader accepts a bare quote in an unquoted field.
    # Validate the selected double-quote dialect explicitly before projecting
    # values; the source digest remains available even on malformed quoting.
    state = "START"
    columns = 1
    for char in text:
        if state == "QUOTED":
            if char == '"':
                state = "CLOSED"
            continue
        if char == '"':
            if state in ("START", "CLOSED"):
                state = "QUOTED"
                continue
            raise ExtractionFailure("CSV_INVALID_QUOTING")
        if char == delimiter:
            columns += 1
            if columns > MAX_COLUMNS:
                raise ExtractionFailure("COLUMN_LIMIT")
            state = "START"
        elif char in "\r\n":
            columns, state = 1, "START"
        elif state == "CLOSED":
            raise ExtractionFailure("CSV_INVALID_QUOTING")
        else:
            state = "UNQUOTED"
    if state == "QUOTED":
        raise ExtractionFailure("CSV_INVALID_QUOTING")


class _PhysicalLines:
    def __init__(self, text: str) -> None:
        self.stream = io.StringIO(text, newline="")
        self.current: list[str] = []

    def __iter__(self) -> _PhysicalLines:
        return self

    def __next__(self) -> str:
        line = next(self.stream)
        self.current.append(line)
        return line

    def take_record(self) -> str:
        lexical = "".join(self.current)
        self.current.clear()
        return lexical


def parse_csv(
    data: bytes, encoding: CsvEncoding = "UTF-8", delimiter: CsvDelimiter = ","
) -> ParsedRecords:
    if len(data) > MAX_INPUT_BYTES:
        raise ExtractionFailure("INPUT_LIMIT")
    if encoding not in ("UTF-8", "UTF-16-BOM", "WINDOWS-1251"):
        raise ExtractionFailure("CSV_ENCODING_UNSUPPORTED")
    if delimiter not in (",", ";", "\t"):
        raise ExtractionFailure("CSV_DIALECT_UNSUPPORTED")
    try:
        if encoding == "UTF-16-BOM":
            # Python's UTF-16 decoder requires a BOM for non-empty streams.
            if not data.startswith((b"\xff\xfe", b"\xfe\xff")):
                raise ExtractionFailure("CSV_ENCODING_INVALID")
            text = data.decode("utf-16", errors="strict")
        elif encoding == "WINDOWS-1251":
            text = data.decode("cp1251", errors="strict")
        else:
            text = data.decode("utf-8-sig", errors="strict")
    except UnicodeError as exc:
        raise ExtractionFailure("CSV_ENCODING_INVALID") from exc
    if "\x00" in text:
        raise ExtractionFailure("CSV_ENCODING_INVALID")

    _validate_csv_quoting(text, delimiter)
    records: list[RawRecord] = []
    budget = RecordBudget()
    # newline='' retains each physical CR/LF/CRLF and embedded quoted newline.
    # csv.reader.line_num measures physical, rather than logical, rows. Keep
    # the exact lexical record including delimiters, escaping and terminator.
    physical = _PhysicalLines(text)
    reader = csv.reader(physical, delimiter=delimiter, strict=True)
    previous_end = 0
    try:
        for fields in reader:
            end = reader.line_num
            if len(fields) > MAX_COLUMNS:
                raise ExtractionFailure("COLUMN_LIMIT")
            if any(len(field) > MAX_FIELD_CHARS for field in fields):
                raise ExtractionFailure("FIELD_LIMIT")
            cells = tuple(
                RawCell(index, f"field:{index}", value) for index, value in enumerate(fields, 1)
            )
            record = RawRecord(
                SourceCoordinate(previous_end + 1, end),
                cells,
                physical.take_record(),
            )
            budget.add(record)
            records.append(record)
            previous_end = end
    except csv.Error as exc:
        # Do not return or log a raw CSV exception or a partial candidate set.
        raise ExtractionFailure("CSV_INVALID_OR_FIELD_LIMIT") from exc
    return ParsedRecords(tuple(records))
