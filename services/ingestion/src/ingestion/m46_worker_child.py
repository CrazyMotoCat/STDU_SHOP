"""Trusted subprocess entrypoint: bounded exact CSV bytes in, staged JSON out.

No service token, source path, external URL, network or business state.
"""

import codecs
import json
import sys
from dataclasses import asdict

from .m46_worker_contract import (
    MAX_BODY,
    MAX_CELLS,
    MAX_COLUMNS,
    MAX_OUTPUT,
    MAX_ROWS,
    supported_csv,
)
from .m46_worker_sandbox import SandboxUnavailable, enter_parser_sandbox
from .specification_extraction import extract_specification

_PROFILE_REJECTED = 2
_PARSE_REJECTED = 3
_UNAVAILABLE = 4
_OUTPUT_LIMIT = 5


def main() -> int:
    try:
        # Import and warm only trusted code before applying the default-deny
        # OS sandbox. User bytes are not read until all hard limits are active.
        codecs.lookup("utf-8-sig")
        codecs.lookup("ascii")
        enter_parser_sandbox()
    except SandboxUnavailable:
        return _UNAVAILABLE

    try:
        source = sys.stdin.buffer.read(MAX_BODY + 1)
        if not supported_csv(source):
            return _PROFILE_REJECTED
        result = extract_specification(
            source,
            "CSV",
            csv_encoding="UTF-8",
            csv_delimiter=",",
            decimal_separator=".",
        )
        if (
            not 2 <= len(result.candidates) <= MAX_ROWS
            or sum(len(record.original_cells) for record in result.candidates) > MAX_CELLS
            or any(len(record.original_cells) > MAX_COLUMNS for record in result.candidates)
        ):
            return _PARSE_REJECTED
        encoder = json.JSONEncoder(ensure_ascii=True, separators=(",", ":"), allow_nan=False)
        written = 0
        for part in encoder.iterencode(asdict(result)):
            output = part.encode("ascii")
            written += len(output)
            if written > MAX_OUTPUT:
                # The parent rejects any partial stdout and the nonzero exit.
                return _OUTPUT_LIMIT
            sys.stdout.buffer.write(output)
        sys.stdout.buffer.flush()
        return 0
    except MemoryError, OSError, UnicodeError, ValueError, TypeError:
        return _PARSE_REJECTED


if __name__ == "__main__":
    raise SystemExit(main())
