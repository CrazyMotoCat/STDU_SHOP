"""Fixed OS-isolated occurrence model for the separate sealed-fixture trial."""

# ruff: noqa: E402 -- isolated Python imports only from these fixed package paths.

import hashlib
import json
import os
import platform
import resource
import socket
import stat
import struct
import sys
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1]
sys.path[:0] = [
    str(PACKAGE),
    str(PACKAGE / "independent"),
    str(PACKAGE.parent / "catalog-document-scanner"),
]
from catalog_document_scanner.sandbox import enter_parser_sandbox


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in (
        "primary",
        "independent",
        "guard-file",
        "guard-socket",
    ):
        return 3
    if platform.python_version() != "3.12.16" or platform.machine() != "x86_64":
        return 3
    if set(os.environ) - {"TZ", "LANG", "LC_CTYPE"} or not all(
        stat.S_ISFIFO(os.fstat(i).st_mode) for i in range(3)
    ):
        return 3
    if sys.argv[1] == "primary":
        from xlsx_literal import evaluate_literal_with_members
    elif sys.argv[1] == "independent":
        from xlsx_second import preload_decoder
        from xlsx_second_literal import evaluate_literal_with_members

        preload_decoder()
    # Preload code paths (not source data), including ASCII and JSON C encoding.
    _ = json.dumps({"x": "x"}, sort_keys=True, ensure_ascii=True).encode("ascii")
    _ = hashlib.sha256(b"").digest()
    # Parent also sets these BEFORE exec (including model imports). Do not rely
    # on a container's memory cap as a substitute for address-space containment.
    for key, maximum in (
        (resource.RLIMIT_AS, 512 * 1024**2),
        (resource.RLIMIT_CPU, 20),
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_FSIZE, 0),
    ):
        if not all(0 <= v <= maximum for v in resource.getrlimit(key)):
            return 3
    enter_parser_sandbox()  # Hard no open/socket/process creation; inherited stdio pipes only.
    if sys.argv[1] == "guard-file":
        os.close(os.open("/dev/null", os.O_RDONLY))
        return 4  # Should die via kernel SIGSYS before reaching this line.
    if sys.argv[1] == "guard-socket":
        socket.socket().close()
        return 4
    data = sys.stdin.buffer.read(1_048_577)
    if not 0 < len(data) <= 1_048_576:
        return 2
    try:
        manifest, parts = evaluate_literal_with_members(data)
        occurrences = manifest.pop("occurrences")
    except ValueError:
        return 2
    payload = json.dumps(
        {"manifest": manifest, "occurrences": occurrences},
        separators=(",", ":"),
        ensure_ascii=True,
        sort_keys=True,
        allow_nan=False,
    ).encode("ascii")
    if not 0 < len(payload) <= 64 * 1024 or not (
        5 <= len(parts) <= 13 and sum(map(len, parts)) <= 4 * 1024**2
    ):
        return 3
    out = sys.stdout.buffer
    out.write(struct.pack("!I", len(payload)))
    out.write(payload)
    for part in parts:
        if type(part) is not bytes or not 1 <= len(part) <= 1_048_576:
            return 3
        out.write(struct.pack("!I", len(part)))
        out.write(part)
    out.flush()
    return 0


if __name__ == "__main__":
    try:
        status = main()
    except Exception:  # noqa: BLE001 -- no parser/library/source diagnostics across trust boundary.
        status = 3
    raise SystemExit(status)
