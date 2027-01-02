"""Credentialless trusted observation child; lower parser children are sandboxed."""

from __future__ import annotations

import os
import select
import signal
import stat
import sys
import time
from pathlib import Path
from threading import Event

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db_verify.codec import (  # noqa: E402
    MAX_INPUT,
    MAX_OUTPUT,
    evidence,
    need,
    now_ms,
    parse_snapshot,
    validate_output,
)
from db_verify.parent import RUN_ENV, remaining, scope, seal_parent  # noqa: E402
from db_verify.transport import observe  # noqa: E402


def read_pipe(fd, stop, cancelled):
    buf = bytearray()
    os.set_blocking(fd, False)
    while True:
        need(len(buf) <= MAX_INPUT)
        if not select.select([fd], [], [], min(0.1, remaining(stop, cancelled)))[0]:
            continue
        try:
            block = os.read(fd, MAX_INPUT + 1 - len(buf))
        except BlockingIOError:
            continue
        if not block:
            need(bool(buf))
            return bytes(buf)
        buf.extend(block)


def write_pipe(fd, raw, stop, cancelled):
    need(0 < len(raw) <= MAX_OUTPUT + 1)
    pos = 0
    os.set_blocking(fd, False)
    while pos < len(raw):
        if not select.select([], [fd], [], min(0.1, remaining(stop, cancelled)))[1]:
            continue
        try:
            pos += os.write(fd, raw[pos:])
        except BlockingIOError:
            continue
    remaining(stop, cancelled)


def main():
    try:
        run_id = scope()
        seal_parent()
        need(
            len(sys.argv) == 1
            and stat.S_ISFIFO(os.fstat(0).st_mode)
            and stat.S_ISFIFO(os.fstat(1).st_mode)
        )
        need(
            set(os.environ)
            == {
                "APP_ENV",
                "NODE_ENV",
                "M46_ISOLATED_SCAN",
                "M46_XLSX_DB_DRY",
                RUN_ENV,
                "M46_XLSX_SCANNER_IPV4",
                "M46_XLSX_OBSERVER_STOP_NS",
                "LANG",
                "TZ",
            }
        )
        cancelled = Event()

        def stop_signal(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop_signal)
        stop_ns = int(os.environ["M46_XLSX_OBSERVER_STOP_NS"])
        need(
            str(stop_ns) == os.environ["M46_XLSX_OBSERVER_STOP_NS"]
            and stop_ns > time.monotonic_ns()
        )
        stop = stop_ns / 1e9
        raw = read_pipe(0, min(stop, time.monotonic() + 3), cancelled)
        started = now_ms()
        s = parse_snapshot(raw, started, run_id)
        # The inherited absolute monotonic deadline is fixed by the trusted
        # parent. Never reset it; forbid an extended stop even if supplied.
        need(stop_ns - time.monotonic_ns() <= (s["deadline_ms"] - started) * 1_000_000)
        document, calibration = observe(s, stop, cancelled)
        ended = now_ms()
        encoded = evidence(raw, s, document, calibration, started, ended)
        validate_output(encoded, raw, s, ended)
        write_pipe(1, encoded + b"\n", min(stop, time.monotonic() + 3), cancelled)
        remaining(stop, cancelled)
        return 0
    except Exception:
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
