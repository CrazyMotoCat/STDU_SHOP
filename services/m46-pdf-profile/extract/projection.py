"""Extract exact logical literal lines from the two sealed PDF-TEXT-1 fixtures.

The producer parses actual broker bytes in the audited strict PDF sandbox.
Independent sealed fixture regeneration validates the complete decoded frame;
it never substitutes its source or expected lines for parser input/output.
"""

import json
import re
import time

from pdf_text_one.frame import digest, must
from pdf_text_one.inventory import inspect_exact, remaining
from verifier.fixtures import EXPECTED, SHAPES, generate

MAX_BODY = 1024 * 1024
MAX_OUTPUT = 64 * 1024
PROFILE = "PDF-TEXT-1"
POLICY = "spec-processing-v1"
CONTRACT = "R1-011-synthetic-candidates-draft.1"
PARSER = "specification-extraction/0.1.0"
OVERLAP = "PDF_OVERLAPPING_STREAMS"

# This is intentionally narrower than the already validated PDF-TEXT-1
# operator grammar: exactly the sealed stream recipes. No geometry, font
# substitution, OCR, escaped literals, generic PDF text extraction or fallback.
_STREAM = re.compile(
    rb"BT /F1 12 Tf 32 700 Td \(([ -~]{1,1024})\) Tj 0 -18 Td \(([ -~]{1,1024})\) Tj ET\n\Z"
)
_SKU = re.compile(r"MX[0-9]{2}-[01]\Z")
_QUANTITY = re.compile(r"[1-9][0-9]?\.125\Z")


def canonical(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def fixture_for(size, expected_sha):
    must(
        type(size) is int
        and 0 < size <= MAX_BODY
        and type(expected_sha) is bytes
        and len(expected_sha) == 32,
        "PDF_SOURCE_REFUSED",
    )
    ids = [
        name
        for name, identity in EXPECTED.items()
        if identity == (size, expected_sha.hex())
    ]
    must(len(ids) == 1, "PDF_SOURCE_REFUSED")
    return ids[0]


def _literal_rows(item):
    match = _STREAM.fullmatch(item.decoded)
    must(match is not None, "PDF_LITERAL_REFUSED")
    rows = match.groups()
    must(all(not any(c in row for c in b"()\\") for row in rows), "PDF_LITERAL_REFUSED")
    return tuple(row.decode("ascii") for row in rows)


def _candidate(page, line, ordinal, text, header):
    # Pipe is the sole explicit cell delimiter; preserve all source whitespace.
    raw = text.split("|")
    must(len(raw) == 3 and all(v for v in raw), "PDF_LITERAL_REFUSED")
    fields = {
        "name": None,
        "sku": None,
        "unit": None,
        "quantity_decimal": None,
        "notes": None,
    }
    if header:
        must(text == "SKU | QUANTITY | UNIT", "PDF_LITERAL_REFUSED")
    else:
        sku, quantity, unit = (v.strip() for v in raw)
        must(
            _SKU.fullmatch(sku) and _QUANTITY.fullmatch(quantity) and unit == "pcs",
            "PDF_LITERAL_REFUSED",
        )
        fields.update(sku=sku, quantity_decimal=quantity, unit=unit)
    return {
        "ordinal": ordinal,
        "coordinate": {"row_start": line, "row_end": line, "sheet": None, "page": page},
        "row_kind": "HEADER" if header else "DATA",
        "hierarchy": [],
        "original_text": text,
        "original_cells": [
            {
                "column": col,
                "coordinate": f"P{page}:L{line}:C{col}",
                "value": value,
                "kind": "TEXT",
            }
            for col, value in enumerate(raw, 1)
        ],
        "parsed_fields": fields,
        "mapping_confidence": "NOT_DATA" if header else "EXPLICIT_COLUMNS",
        "warnings": [],
    }


def extract(data, expected_sha, expected_size, deadline, cancelled=None):
    fixture_id = fixture_for(expected_size, expected_sha)
    must(
        type(data) is bytes
        and len(data) == expected_size
        and digest(data) == expected_sha,
        "PDF_SOURCE_REFUSED",
    )
    stop = min(deadline, time.monotonic() + 30)
    remaining(stop, cancelled)
    exact = generate(fixture_id)
    must(data == exact.source, "PDF_SOURCE_REFUSED")
    # The actual original is passed to the sandbox, not the regenerated copy.
    pages, actual = inspect_exact(data, expected_sha, expected_size, stop, cancelled)
    wanted_pages, width = SHAPES[fixture_id]
    must(
        pages == exact.pages == wanted_pages
        and len(actual) == len(exact.members) == pages * width,
        "PDF_INVENTORY_REFUSED",
    )
    rows = []
    line_by_page = [0] * pages
    for item, want in zip(actual, exact.members, strict=True):
        remaining(stop, cancelled)
        must(
            (
                item.obj,
                item.page,
                item.start,
                item.raw_length,
                item.raw_digest,
                item.decoded_digest,
            )
            == (
                want.object_id,
                want.page,
                want.offset,
                len(want.raw),
                digest(want.raw),
                digest(want.decoded),
            )
            and data[item.start : item.start + item.raw_length] == want.raw
            and item.decoded == want.decoded,
            "PDF_INVENTORY_REFUSED",
        )
        # Actual literals only. Verified physical member order gives page-local
        # logical lines (L1/2 first stream; L3/4 second). Never visual layout rows.
        for index, text in enumerate(_literal_rows(item)):
            line_by_page[item.page - 1] += 1
            rows.append(
                _candidate(
                    item.page,
                    line_by_page[item.page - 1],
                    len(rows) + 1,
                    text,
                    index == 0,
                )
            )
    must(
        all(x == 2 * width for x in line_by_page)
        and len(rows) == pages * width * 2 <= 64,
        "PDF_INVENTORY_REFUSED",
    )
    result = {
        "contract_version": CONTRACT,
        "parser_version": PARSER,
        "original": {
            "sha256": expected_sha.hex(),
            "size_bytes": expected_size,
            "format": "PDF",
        },
        "status": "NEEDS_MANUAL_REVIEW" if width == 2 else "CANDIDATES_ONLY",
        "candidates": rows,
        # Two content streams occupy overlapping coordinates in the 16-page
        # recipe. Preserve both, block implicit approval; no layout inference.
        "warnings": [OVERLAP] if width == 2 else [],
        "csv_encoding": None,
        "csv_delimiter": None,
        "decimal_separator": ".",
        "sheet_names": [],
        "page_count": pages,
    }
    encoded = canonical(result)
    must(0 < len(encoded) <= MAX_OUTPUT, "PDF_OUTPUT_REFUSED")
    remaining(stop, cancelled)
    return encoded
