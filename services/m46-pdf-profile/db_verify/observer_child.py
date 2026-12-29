"""One trusted fixed-network observer child; no DB credentials or authority."""

import os
import signal
import stat
import sys
import time
from pathlib import Path
from threading import Event

# Trusted fixed image root, isolated CPython -I -B; not caller-controlled.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pdf_text_one.frame import Refused, must
from verifier.__main__ import read_pipe, write_pipe
from verifier.evidence import (
    LEASE_RESERVE_MS,
    MAX_OUTPUT,
    PROFILE,
    _fixture,
    now_ms,
    parse_lease,
    require_scope,
    serialize_candidate,
)

from db_verify.transport import observe_private


def main():
    try:
        require_scope()
        must(
            os.environ.get("M46_PDF_DB_DRY") == "synthetic-observation-only"
            and len(sys.argv) == 1
            and stat.S_ISFIFO(os.fstat(sys.stdout.fileno()).st_mode),
            "ISOLATED_PDF_DRY_REQUIRED",
        )
        cancelled = Event()

        def stop(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop)
        raw = read_pipe(sys.stdin.fileno(), time.monotonic() + 3, cancelled)
        started = now_ms()
        began = time.monotonic()
        meta = parse_lease(raw, started)
        fixture = _fixture(meta)
        deadline = (
            began
            + min(180_000, meta.lease_expires_ms - started - LEASE_RESERVE_MS) / 1000
        )
        must(deadline > began and meta.profile == PROFILE, "LEASE_DEADLINE")
        real = observe_private(
            fixture.source,
            bytes.fromhex(meta.source_sha256),
            meta.source_size,
            deadline,
            cancelled,
        )
        encoded = serialize_candidate(meta, real, started, now_ms())
        must(
            len(encoded) <= MAX_OUTPUT
            and time.monotonic() < deadline
            and not cancelled.is_set(),
            "LEASE_DEADLINE",
        )
        write_pipe(
            sys.stdout.fileno(),
            encoded + b"\n",
            min(deadline, time.monotonic() + 3),
            cancelled,
        )
        must(time.monotonic() < deadline and not cancelled.is_set(), "LEASE_DEADLINE")
        return 0
    except Refused:
        return 1
    except (OSError, ValueError, TypeError, RecursionError):
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
