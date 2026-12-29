"""Private localhost-only PDF-TEXT-1 proof inputs, never a CLEAN or access decision."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import select
import socket
import struct
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from threading import Lock

from .frame import MIB, Refused, digest, must
from .inventory import inspect_exact, remaining

_VERSION = re.compile(
    rb"ClamAV 1\.4\.7/([1-9][0-9]{0,9})/([A-Za-z]{3}) ([A-Za-z]{3}) ([ 0-3][0-9]) ([0-2][0-9]):([0-5][0-9]):([0-5][0-9]) (20[0-9]{2})\Z"
)
_FOUND = re.compile(rb"stream: [A-Za-z0-9][A-Za-z0-9._:+-]{0,159} FOUND\Z")
_MONTHS = b"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
_DAYS = b"Mon Tue Wed Thu Fri Sat Sun".split()
_ACTIVE = Lock()


@dataclass(frozen=True)
class Epoch:
    version: str
    date: str
    stamp: float
    fingerprint: str


@dataclass(frozen=True)
class StreamObservation:
    object_id: int
    page: int
    raw_offset: int
    raw_size: int
    raw_sha256: str
    decoded_size: int
    decoded_sha256: str
    scanner_reply: str


@dataclass(frozen=True)
class Observation:
    # NOTE: no ELIGIBLE/CLEAN/access verdict. Native results cannot substitute
    # for cgroup-qualified resource evidence, even when both scans are genuine.
    profile: str
    environment: str
    original_size: int
    original_sha256: str
    pages: int
    original_reply: str
    streams: tuple[StreamObservation, ...]
    engine: str
    db_version: str
    db_date: str
    fingerprint: str
    instance: str | None
    probe_before_ms: int | None
    probe_after_ms: int | None


def _fresh(epoch):
    must(0 <= time.time() - epoch.stamp <= 86400, "SIGNATURES_STALE")


def _version(data):
    m = _VERSION.fullmatch(data)
    must(m is not None, "VERSION_MISMATCH")
    number, weekday, month, day, hh, mm, ss, year = m.groups()
    try:
        dt = datetime(
            int(year),
            _MONTHS.index(month) + 1,
            int(day),
            int(hh),
            int(mm),
            int(ss),
            tzinfo=UTC,
        )
    except ValueError:
        raise Refused("VERSION_MISMATCH") from None
    must(_DAYS[dt.weekday()] == weekday, "VERSION_MISMATCH")
    number = number.decode("ascii")
    iso = dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    # Canonical existing M46 epoch normalization (not the M2 fingerprint).
    encoded = json.dumps(["ClamAV 1.4.7", number, iso], separators=(",", ":")).encode(
        "ascii"
    )
    epoch = Epoch(number, iso, dt.timestamp(), digest(encoded).hex())
    _fresh(epoch)
    return epoch


class _Session:
    """One outstanding numbered ClamD command; no original paths, raw labels or logs."""

    def __init__(self, sock, stop, cancelled):
        self.sock, self.stop, self.cancelled = sock, stop, cancelled
        self.seq = 0

    def wait(self, reading):
        while True:
            left = remaining(self.stop, self.cancelled)
            r, w, e = select.select(
                [self.sock] if reading else [],
                [] if reading else [self.sock],
                [self.sock],
                min(0.1, left),
            )
            must(not e, "SCANNER_UNAVAILABLE")
            if r or w:
                return

    def quiet(self, duration=0):
        left = remaining(self.stop, self.cancelled)
        r, _, e = select.select([self.sock], [], [self.sock], min(duration, left))
        must(not r and not e, "SCANNER_PROTOCOL")

    def send(self, data):
        view = memoryview(data)
        while view:
            self.wait(False)
            try:
                n = self.sock.send(view)
            except BlockingIOError:
                continue
            must(n > 0, "SCANNER_UNAVAILABLE")
            view = view[n:]

    def result(self):
        self.seq += 1
        data = bytearray()
        while True:
            self.wait(True)
            try:
                block = self.sock.recv(1025 - len(data))
            except BlockingIOError:
                continue
            must(block and len(data) + len(block) <= 1024, "SCANNER_PROTOCOL")
            data.extend(block)
            if 0 not in block:
                continue
            prefix = f"{self.seq}: ".encode()
            must(
                data[-1] == 0
                and data.count(0) == 1
                and data.startswith(prefix)
                and all(32 <= x <= 126 for x in data[:-1]),
                "SCANNER_PROTOCOL",
            )
            return bytes(data[len(prefix) : -1])

    def command(self, name):
        self.quiet()
        self.send(b"z" + name + b"\0")
        return self.result()

    def scan(self, data, expected):
        self.quiet()
        self.send(b"zINSTREAM\0")
        self.quiet(0.015)
        sha = hashlib.sha256()
        sent = 0
        for offset in range(0, len(data), 65536):
            part = data[offset : offset + 65536]
            self.quiet()
            self.send(struct.pack("!I", len(part)) + part)
            sha.update(part)
            sent += len(part)
        must(sent == len(data) and sha.digest() == expected, "SOURCE_MISMATCH")
        self.quiet(0.015)
        self.send(b"\0\0\0\0")
        reply = self.result()
        if reply == b"stream: OK":
            return "NO_DETECTION"
        if _FOUND.fullmatch(reply):
            if reply.lower().startswith((b"stream: heuristics.", b"stream: pua.")):
                raise Refused("SCAN_INCOMPLETE")
            raise Refused("DETECTION")
        raise Refused("SCAN_INCOMPLETE")

    def end(self):
        self.quiet()
        self.send(b"zEND\0")
        self.sock.shutdown(socket.SHUT_WR)
        self.wait(True)
        must(self.sock.recv(1) == b"", "SCANNER_PROTOCOL")


def _scope():
    must(
        os.environ.get("NODE_ENV") == "test"
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("M46_PDF_EVALUATION") == "PDF-TEXT-1",
        "ISOLATED_PROFILE_REQUIRED",
    )


def _unique_pairs(pairs):
    out = {}
    for key, value in pairs:
        must(key not in out, "RESOURCE_UNAVAILABLE")
        out[key] = value
    return out


def _resource(stop, cancelled):
    # Fixed loopback endpoint in the trusted scanner's private network
    # namespace. No proxy, redirects, file paths or request-provided hostname.
    begin_ms = int(time.time() * 1000)
    end = min(stop, time.monotonic() + 2.5)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
        conn.settimeout(min(0.5, remaining(end, cancelled)))
        conn.connect(("127.0.0.1", 3311))
        conn.setblocking(False)
        channel = _Session(conn, end, cancelled)
        channel.send(
            b"GET /ready HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
        )
        response = bytearray()
        while True:
            channel.wait(True)
            try:
                block = conn.recv(6145 - len(response))
            except BlockingIOError:
                continue
            if not block:
                break
            response.extend(block)
            must(len(response) <= 6144, "RESOURCE_UNAVAILABLE")
        result = _read_resource(bytes(response), begin_ms)
        remaining(end, cancelled)
        return result


def _read_resource(response, begin_ms):
    head, sep, raw = bytes(response).partition(b"\r\n\r\n")
    must(sep and len(head) <= 4096 and 0 < len(raw) <= 2048, "RESOURCE_UNAVAILABLE")
    lines = head.split(b"\r\n")
    must(lines[0] == b"HTTP/1.1 200 OK" and len(lines) <= 24, "RESOURCE_UNAVAILABLE")
    headers = {}
    for line in lines[1:]:
        name, colon, value = line.partition(b":")
        name = name.lower()
        must(
            colon
            and re.fullmatch(rb"[a-z0-9-]+", name)
            and name not in headers
            and all(32 <= x <= 126 for x in value),
            "RESOURCE_UNAVAILABLE",
        )
        headers[name] = value.strip(b" ")
    must(
        headers.get(b"content-type") == b"application/json"
        and headers.get(b"content-length") == str(len(raw)).encode()
        and b"content-encoding" not in headers
        and b"transfer-encoding" not in headers,
        "RESOURCE_UNAVAILABLE",
    )
    q = json.loads(raw, object_pairs_hook=_unique_pairs)
    must(
        type(q) is dict
        and set(q)
        == {
            "instance",
            "measuredAt",
            "oom",
            "oomKill",
            "ready",
            "scratchAvailableBytes",
        }
        and q["ready"] is True
        and type(q["instance"]) is str
        and re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,10}:[0-9]{1,20}",
            q["instance"],
        )
        and type(q["measuredAt"]) is int
        and begin_ms <= q["measuredAt"]
        and 0 <= time.time() * 1000 - q["measuredAt"] <= 5000
        and type(q["scratchAvailableBytes"]) is int
        and 384 * MIB <= q["scratchAvailableBytes"] <= 512 * MIB
        and all(type(q[k]) is int and q[k] == 0 for k in ("oom", "oomKill")),
        "RESOURCE_UNAVAILABLE",
    )
    return q["instance"], q["measuredAt"]


def _evaluate(data, expected_sha, expected_size, deadline, cancelled, native_port):
    must(type(deadline) in (float, int) and math.isfinite(deadline), "DEADLINE_EXPIRED")
    stop = min(deadline, time.monotonic() + 180)
    pages, members = inspect_exact(data, expected_sha, expected_size, stop, cancelled)
    native = native_port is not None
    port = native_port if native else 3310
    must(type(port) is int and 1 <= port <= 65535, "SCANNER_UNAVAILABLE")
    try:
        before = None if native else _resource(stop, cancelled)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(min(2, remaining(stop, cancelled)))
            sock.connect(("127.0.0.1", port))
            sock.setblocking(False)
            session = _Session(sock, stop, cancelled)
            session.quiet()
            session.send(b"zIDSESSION\0")
            must(session.command(b"PING") == b"PONG", "SCANNER_UNAVAILABLE")
            first_raw = session.command(b"VERSION")
            first = _version(first_raw)
            original = session.scan(data, expected_sha)
            inventory = tuple(
                StreamObservation(
                    m.obj,
                    m.page,
                    m.start,
                    m.raw_length,
                    m.raw_digest.hex(),
                    len(m.decoded),
                    m.decoded_digest.hex(),
                    session.scan(m.decoded, m.decoded_digest),
                )
                for m in members
            )
            end_raw = session.command(b"VERSION")
            end = _version(end_raw)
            must(first_raw == end_raw and first == end, "EPOCH_CHANGED")
            after = None if native else _resource(stop, cancelled)
            if not native:
                must(before[0] == after[0] and before[1] < after[1], "RESOURCE_CHANGED")
            session.end()
            _fresh(end)
            remaining(stop, cancelled)
        return Observation(
            "PDF-TEXT-1",
            "NATIVE_SYNTHETIC_ONLY" if native else "ISOLATED_SIDECAR",
            len(data),
            expected_sha.hex(),
            pages,
            original,
            inventory,
            "ClamAV 1.4.7",
            end.version,
            end.date,
            end.fingerprint,
            None if native else after[0],
            None if native else before[1],
            None if native else after[1],
        )
    except Refused:
        raise
    except (OSError, ValueError, RecursionError):
        raise Refused("SCANNER_UNAVAILABLE") from None


def _bounded(
    data,
    expected_sha,
    expected_size,
    deadline,
    cancelled,
    native_port,
    declared_type,
    declared_extension,
):
    _scope()
    # Caller supplies authoritative declaration, not a filename/URL. This unit is
    # not an authority for the declaration, source provenance, current lease or DB.
    must(
        type(declared_type) is str
        and declared_type == "application/pdf"
        and type(declared_extension) is str
        and declared_extension == ".pdf",
        "SOURCE_MISMATCH",
    )
    must(_ACTIVE.acquire(blocking=False), "WORKER_BUSY")
    try:
        return _evaluate(
            data, expected_sha, expected_size, deadline, cancelled, native_port
        )
    finally:
        _ACTIVE.release()


def observe_isolated(
    data,
    expected_sha,
    expected_size,
    deadline,
    *,
    declared_type,
    declared_extension,
    cancelled=None,
):
    """Fixed private sidecar/probe. Caller binds its independent current lease.
    No name/key/URL/authority inputs. No installer, writer or original receipt.
    """
    return _bounded(
        data,
        expected_sha,
        expected_size,
        deadline,
        cancelled,
        None,
        declared_type,
        declared_extension,
    )


def observe_native_fixture(
    data,
    expected_sha,
    expected_size,
    deadline,
    port,
    *,
    declared_type,
    declared_extension,
    cancelled=None,
):
    """Separate component trial; no readiness probe, emphatically not an admission proof."""
    # None is reserved to the explicitly isolated entry point, never a native fallback.
    must(type(port) is int and 1024 <= port <= 65535, "INVALID_TEST_PORT")
    return _bounded(
        data,
        expected_sha,
        expected_size,
        deadline,
        cancelled,
        port,
        declared_type,
        declared_extension,
    )
