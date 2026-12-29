"""Finite child-result grammar and exact raw CSV source projection check.

This is transport defense in depth, not business matching or authorization.
Nest must independently verify staged candidate semantics and current fencing.
"""

import hashlib
import json
import re

from .m46_worker_contract import MAX_CELLS, MAX_COLUMNS, MAX_OUTPUT, MAX_ROWS, supported_csv

_TOP = {
    "contract_version",
    "parser_version",
    "original",
    "status",
    "candidates",
    "warnings",
    "csv_encoding",
    "csv_delimiter",
    "decimal_separator",
    "sheet_names",
    "page_count",
}
_CANDIDATE = {
    "ordinal",
    "coordinate",
    "row_kind",
    "hierarchy",
    "original_text",
    "original_cells",
    "parsed_fields",
    "mapping_confidence",
    "warnings",
}
_COORDINATE = {"row_start", "row_end", "sheet", "page"}
_CELL = {"column", "coordinate", "value", "kind"}
_HIERARCHY = {"level", "label", "coordinate"}
_PARSED = {"name", "sku", "unit", "quantity_decimal", "notes"}
_ROW_WARNINGS = {
    "AMBIGUOUS_HEADER",
    "UNMAPPED_HEADER_COLUMNS",
    "NON_LITERAL_FIELD",
    "FORMULA_LIKE_LITERAL",
    "NON_TEXT_SKU",
    "NON_TEXT_FIELD",
    "QUANTITY_DISPLAY_FORMAT_UNRESOLVED",
    "QUANTITY_NOT_EXACT_DECIMAL",
    "NON_POSITIVE_QUANTITY",
    "IDENTITY_FIELDS_MISSING",
    "SKU_MISSING",
    "QUANTITY_MISSING",
    "UNIT_MISSING",
    "UNMAPPED_SOURCE_CELLS",
    "SUBSECTION_WITHOUT_SECTION",
    "NO_EXPLICIT_HEADER",
}


def _unique_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError()
        result[key] = value
    return result


def _invalid_constant(_: str) -> object:
    raise ValueError()


def _coordinate(value: object, upper: int) -> int:
    if (
        not isinstance(value, dict)
        or set(value) != _COORDINATE
        or type(value["row_start"]) is not int
        or type(value["row_end"]) is not int
        or not 1 <= value["row_start"] <= upper
        or value["row_start"] != value["row_end"]
        or value["sheet"] is not None
        or value["page"] is not None
    ):
        raise ValueError()
    return int(value["row_start"])


def _literal(value: object) -> bool:
    return (
        isinstance(value, str)
        and 1 <= len(value) <= 1024
        and value == value.strip()
        and all(32 <= ord(char) <= 126 for char in value)
    )


def _warnings(value: object) -> list[str]:
    if not isinstance(value, list) or len(value) > len(_ROW_WARNINGS):
        raise ValueError()
    result = []
    for warning in value:
        if not isinstance(warning, str) or warning not in _ROW_WARNINGS or warning in result:
            raise ValueError()
        result.append(warning)
    return result


def _hierarchy(value: object, ordinal: int, source_fields: list[list[str]]) -> None:
    if not isinstance(value, list) or len(value) > 2:
        raise ValueError()
    levels: list[str] = []
    prior = 0
    for entry in value:
        if not isinstance(entry, dict) or set(entry) != _HIERARCHY:
            raise ValueError()
        level, label = entry["level"], entry["label"]
        if level not in ("SECTION", "SUBSECTION") or not _literal(label) or level in levels:
            raise ValueError()
        row = _coordinate(entry["coordinate"], ordinal)
        # Preserved plain two-cell hierarchy markers are literal source values,
        # not parser-invented context. Semantic mapping is checked in Nest too.
        fields = source_fields[row - 1]
        if (
            row <= prior
            or len(fields) != 2
            or fields[0].strip().casefold() != level.lower()
            or fields[1].strip() != label
        ):
            raise ValueError()
        prior = row
        levels.append(level)
    if levels == ["SUBSECTION", "SECTION"]:
        raise ValueError()


def _parsed_fields(value: object, kind: str, raw_fields: list[str]) -> None:
    if not isinstance(value, dict) or set(value) != _PARSED:
        raise ValueError()
    if kind != "DATA":
        if any(field is not None for field in value.values()):
            raise ValueError()
        return
    literals = {field.strip() for field in raw_fields}
    for key in ("name", "sku", "unit", "notes"):
        field = value[key]
        if field is not None and (not _literal(field) or field not in literals):
            raise ValueError()
    quantity = value["quantity_decimal"]
    if quantity is not None and (
        not isinstance(quantity, str)
        or not 1 <= len(quantity) <= 256
        or re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", quantity) is None
    ):
        raise ValueError()


def result_matches(output: bytes, source: bytes, digest: str) -> bool:
    """Check all nested shapes and every original cell/record against source."""
    if (
        not 1 <= len(output) <= MAX_OUTPUT
        or not supported_csv(source)
        or hashlib.sha256(source).hexdigest() != digest
    ):
        return False
    try:
        # Child emits ASCII JSON. Duplicate keys, nonfinite constants, invalid
        # framing/encoding, unknown shape and all partial state are refused.
        data = json.loads(
            output.decode("ascii"),
            object_pairs_hook=_unique_pairs,
            parse_constant=_invalid_constant,
        )
        if (
            not isinstance(data, dict)
            or set(data) != _TOP
            or data["contract_version"] != "R1-011-synthetic-candidates-draft.1"
            or data["parser_version"] != "specification-extraction/0.1.0"
            or data["original"] != {"sha256": digest, "size_bytes": len(source), "format": "CSV"}
            or type(data["original"]["size_bytes"]) is not int
            or data["csv_encoding"] != "UTF-8"
            or data["csv_delimiter"] != ","
            or data["decimal_separator"] != "."
            or data["sheet_names"] != []
            or data["page_count"] is not None
            or data["status"] not in ("CANDIDATES_ONLY", "NEEDS_MANUAL_REVIEW")
            or not isinstance(data["warnings"], list)
            or not isinstance(data["candidates"], list)
            or not 2 <= len(data["candidates"]) <= MAX_ROWS
        ):
            return False
        rows = source.decode("ascii").splitlines(keepends=True)
        if len(rows) != len(data["candidates"]):
            return False
        source_fields = [row.rstrip("\r\n").split(",") for row in rows]
        cells = 0
        any_data = False
        any_row_warnings = False
        for ordinal, candidate in enumerate(data["candidates"], 1):
            if (
                not isinstance(candidate, dict)
                or set(candidate) != _CANDIDATE
                or type(candidate["ordinal"]) is not int
                or candidate["ordinal"] != ordinal
                or _coordinate(candidate["coordinate"], ordinal) != ordinal
                or candidate["original_text"] != rows[ordinal - 1]
                or not isinstance(candidate["original_cells"], list)
                or not 2 <= len(candidate["original_cells"]) <= MAX_COLUMNS
            ):
                return False
            fields = source_fields[ordinal - 1]
            if len(fields) != len(candidate["original_cells"]):
                return False
            for column, cell in enumerate(candidate["original_cells"], 1):
                if (
                    not isinstance(cell, dict)
                    or set(cell) != _CELL
                    or type(cell["column"]) is not int
                    or cell["column"] != column
                    or cell["coordinate"] != f"field:{column}"
                    or cell["kind"] != "TEXT"
                    or cell["value"] != fields[column - 1]
                ):
                    return False
            cells += len(fields)
            if cells > MAX_CELLS:
                return False
            warnings = _warnings(candidate["warnings"])
            kind = candidate["row_kind"]
            confidence = candidate["mapping_confidence"]
            if kind == "DATA":
                any_data = True
                if confidence != ("PARTIAL" if warnings else "EXPLICIT_COLUMNS"):
                    return False
            elif kind == "UNCLASSIFIED":
                if confidence != "UNMAPPED":
                    return False
            elif kind in ("HEADER", "SECTION", "SUBSECTION"):
                if confidence != "NOT_DATA":
                    return False
            else:
                # The narrow CSV profile has no empty records/fields.
                return False
            any_row_warnings = any_row_warnings or bool(warnings)
            _hierarchy(candidate["hierarchy"], ordinal, source_fields)
            _parsed_fields(candidate["parsed_fields"], kind, fields)
        expected_warnings = []
        if not any_data:
            expected_warnings.append("NO_MAPPED_DATA_ROWS")
        if any_row_warnings:
            expected_warnings.append("ROW_WARNINGS_PRESENT")
        return data["warnings"] == expected_warnings and data["status"] == (
            "NEEDS_MANUAL_REVIEW" if expected_warnings else "CANDIDATES_ONLY"
        )
    except ValueError, UnicodeError, TypeError, RecursionError, KeyError:
        return False
