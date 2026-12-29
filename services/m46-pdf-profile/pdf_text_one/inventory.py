"""Bound, cancel and validate the sandbox child before any scan observations."""

from __future__ import annotations

import math
import os
import selectors
import subprocess
import sys
import time
from pathlib import Path

from .frame import MAX_REPLY, MIB, Refused, decode, digest, must

CHILD = Path(__file__).resolve().with_name("_child.py")


def remaining(deadline, cancelled=None):
    if cancelled is not None and cancelled.is_set():
        raise Refused("CANCELLED")
    must(type(deadline) in (float, int) and math.isfinite(deadline), "DEADLINE_EXPIRED")
    diff = deadline - time.monotonic()
    must(math.isfinite(diff) and diff > 0, "DEADLINE_EXPIRED")
    return diff


def inspect_exact(data, expected_sha, expected_size, deadline, cancelled=None):
    must(
        type(data) is bytes
        and type(expected_size) is int
        and 0 < len(data) == expected_size <= MIB
        and type(expected_sha) is bytes
        and len(expected_sha) == 32
        and digest(data) == expected_sha,
        "SOURCE_MISMATCH",
    )
    remaining(deadline, cancelled)
    stop = min(deadline, time.monotonic() + 30)
    try:
        proc = subprocess.Popen(
            [sys.executable, "-I", "-B", str(CHILD)],
            cwd="/",
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            start_new_session=True,
            env={"LANG": "C.UTF-8", "TZ": "UTC"},
        )
    except OSError:
        raise Refused("PARSER_UNAVAILABLE") from None
    sent = 0
    out = bytearray()
    try:
        assert proc.stdin is not None and proc.stdout is not None
        os.set_blocking(proc.stdin.fileno(), False)
        os.set_blocking(proc.stdout.fileno(), False)
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdin, selectors.EVENT_WRITE)
            sel.register(proc.stdout, selectors.EVENT_READ)
            while sel.get_map():
                for key, _ in sel.select(min(0.1, remaining(stop, cancelled))):
                    if key.fileobj is proc.stdin:
                        try:
                            n = os.write(proc.stdin.fileno(), data[sent : sent + 65536])
                        except BlockingIOError:
                            continue
                        except BrokenPipeError:
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                            continue
                        sent += n
                        if sent == len(data):
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                    else:
                        try:
                            block = os.read(proc.stdout.fileno(), 65536)
                        except BlockingIOError:
                            continue
                        if not block:
                            sel.unregister(proc.stdout)
                            proc.stdout.close()
                        else:
                            must(
                                len(out) + len(block) <= MAX_REPLY,
                                "PARSER_RESOURCE_LIMIT",
                            )
                            out.extend(block)
        while proc.poll() is None:
            try:
                proc.wait(timeout=min(0.1, remaining(stop, cancelled)))
            except subprocess.TimeoutExpired:
                continue
        if proc.returncode == 2:
            raise Refused("STRUCTURE_REFUSED")
        must(proc.returncode == 0 and sent == len(data), "PARSER_UNAVAILABLE")
        remaining(stop, cancelled)
        result = decode(data, bytes(out))
        remaining(stop, cancelled)
        return result
    except OSError:
        raise Refused("PARSER_UNAVAILABLE") from None
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=2)
        if proc.stdin is not None:
            proc.stdin.close()
        if proc.stdout is not None:
            proc.stdout.close()
