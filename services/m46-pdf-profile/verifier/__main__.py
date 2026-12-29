"""Read one bounded lease metadata pipe and output only a non-authoritative observation."""

import os
import selectors
import signal
import stat
import sys
import time
from threading import Event

from pdf_text_one.frame import Refused, must

from .evidence import MAX_INPUT, MAX_OUTPUT, require_scope, run_observer


def read_pipe(fd, deadline, cancelled=None):
    # No path or PDF bytes accepted. Future trusted DB-reader parent owns this pipe.
    must(stat.S_ISFIFO(os.fstat(fd).st_mode), "INVALID_LEASE_PIPE")
    os.set_blocking(fd, False)
    data = bytearray()
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_READ)
        while True:
            must(cancelled is None or not cancelled.is_set(), "CANCELLED")
            remaining = deadline - time.monotonic()
            must(remaining > 0, "LEASE_INPUT_TIMEOUT")
            events = sel.select(min(0.1, remaining))
            if not events:
                continue
            try:
                block = os.read(fd, MAX_INPUT + 1 - len(data))
            except BlockingIOError:
                continue
            if not block:
                break
            data.extend(block)
            must(len(data) <= MAX_INPUT, "INVALID_LEASE_METADATA")
    return bytes(data)


def write_pipe(fd, data, deadline, cancelled=None):
    must(
        stat.S_ISFIFO(os.fstat(fd).st_mode)
        and type(data) is bytes
        and 0 < len(data) <= MAX_OUTPUT + 1,
        "INVALID_OBSERVATION_PIPE",
    )
    os.set_blocking(fd, False)
    pending = memoryview(data)
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_WRITE)
        while pending:
            must(cancelled is None or not cancelled.is_set(), "CANCELLED")
            remaining = deadline - time.monotonic()
            must(remaining > 0, "OBSERVATION_OUTPUT_TIMEOUT")
            if not sel.select(min(0.1, remaining)):
                continue
            try:
                written = os.write(fd, pending)
            except BlockingIOError:
                continue
            must(written > 0, "OBSERVATION_OUTPUT_TIMEOUT")
            pending = pending[written:]


def main():
    try:
        must(len(sys.argv) == 1, "INVALID_ARGUMENTS")
        require_scope()
        must(
            stat.S_ISFIFO(os.fstat(sys.stdout.fileno()).st_mode),
            "INVALID_OBSERVATION_PIPE",
        )
        cancelled = Event()

        def stop(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop)
        bound = run_observer(
            read_pipe(sys.stdin.fileno(), time.monotonic() + 3, cancelled), cancelled
        )
        write_pipe(
            sys.stdout.fileno(),
            bound.data + b"\n",
            min(time.monotonic() + 3, bound.deadline),
            cancelled,
        )
        must(not cancelled.is_set(), "CANCELLED")
        must(time.monotonic() < bound.deadline, "LEASE_DEADLINE")
        return 0
    except Refused as failure:
        print(str(failure), file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, RecursionError):
        print("OBSERVER_REFUSED", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
