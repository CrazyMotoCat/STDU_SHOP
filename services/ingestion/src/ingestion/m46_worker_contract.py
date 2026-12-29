"""Private transport limits for the isolated M46 CSV worker, not admission authority."""

import re

MAX_BODY = 256 * 1024
MAX_ROWS = 2048
MAX_COLUMNS = 32
MAX_CELLS = 32768
MAX_OUTPUT = 16 * 1024 * 1024
POLICY = b"spec-processing-v1"

# The approved narrow synthetic CSV-ASCII-1 grammar. These checks are a
# complementary refusal boundary; they do not prove AV or database admission.
_HEADER = re.compile(rb"[A-Za-z][A-Za-z0-9 _-]{0,62}")
_VALUE = re.compile(rb"[A-Za-z0-9][A-Za-z0-9 ._()+/-]{0,1023}")


def supported_csv(data: bytes) -> bool:
    if not 1 <= len(data) <= MAX_BODY:
        return False
    newline = b"\r\n" if b"\r" in data else b"\n"
    lines = data.split(newline, MAX_ROWS + 1)
    if lines[-1] == b"":
        lines.pop()
    if not 2 <= len(lines) <= MAX_ROWS:
        return False
    headings = lines[0].split(b",", MAX_COLUMNS)
    width = len(headings)
    if (
        not 2 <= width <= MAX_COLUMNS
        or width * len(lines) > MAX_CELLS
        or any(_HEADER.fullmatch(field) is None for field in headings)
        or len({field.lower() for field in headings}) != width
    ):
        return False
    for line in lines[1:]:
        fields = line.split(b",", MAX_COLUMNS)
        if len(fields) != width or any(_VALUE.fullmatch(field) is None for field in fields):
            return False
    return True
