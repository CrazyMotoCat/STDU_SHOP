"""Strict private clamd IDSESSION adapter. No raw diagnostics are returned."""
from __future__ import annotations

import hashlib
import re
import select
import socket
import struct
import time
from dataclasses import dataclass
from datetime import datetime, timezone

from .common import AV_VERSION, WORKER_SECONDS, NonEligible

MAX_RECORD = 1024
MAX_STREAM_BYTES = 24 * 1024 * 1024
_VERSION = re.compile(
    rb"([1-9][0-9]*): ClamAV ([0-9]+\.[0-9]+\.[0-9]+)/([1-9][0-9]{0,9})/"
    rb"([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ([ 0-9][0-9]) "
    rb"([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4})\Z"
)
_FOUND = re.compile(rb"2: stream: ([A-Za-z0-9._:+-]{1,160}) FOUND\Z")
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def incomplete():
    raise NonEligible("ERROR", "AV_INCOMPLETE")


def unavailable():
    raise NonEligible("ERROR", "AV_UNAVAILABLE")


def stale():
    raise NonEligible("ERROR", "SIGNATURE_STALE")


@dataclass(frozen=True)
class Version:
    engine: str
    database: int
    database_date: datetime

    @property
    def date_iso(self):
        return self.database_date.strftime("%Y-%m-%dT%H:%M:%SZ")

    @property
    def fingerprint(self):
        normalized = f"ClamAV {self.engine}/{self.database}/{self.date_iso}"
        return hashlib.sha256(normalized.encode("ascii")).hexdigest()


def parse_version(record: bytes, number: int) -> Version:
    m = _VERSION.fullmatch(record)
    if not m or int(m.group(1)) != number:
        incomplete()
    engine = m.group(2).decode("ascii")
    if engine != AV_VERSION:
        unavailable()
    # Match groups: number, version, db, weekday, month, day, hh, mm, ss, year.
    try:
        date = datetime(
            int(m.group(10)), MONTHS.index(m.group(5).decode("ascii")) + 1,
            int(m.group(6)), int(m.group(7)), int(m.group(8)), int(m.group(9)),
            tzinfo=timezone.utc,
        )
    except (ValueError, IndexError):
        incomplete()
    if WEEKDAYS[date.weekday()] != m.group(4).decode("ascii"):
        incomplete()
    return Version(engine, int(m.group(3)), date)


def version_fingerprint(record: bytes, number: int = 1) -> str:
    return parse_version(record, number).fingerprint


def _fresh(version: Version):
    age = (datetime.now(timezone.utc) - version.database_date).total_seconds()
    if not 0 <= age <= 86_400:
        stale()


@dataclass(frozen=True)
class AvResult:
    verdict: str
    reason: str
    avVersion: str
    signatureSetFingerprint: str
    signatureDbDate: str


class Connection:
    def __init__(self, sock: socket.socket, deadline: float):
        self.sock = sock
        self.deadline = deadline
        self.buffer = b""

    def timeout(self):
        left = self.deadline - time.monotonic()
        if left <= 0:
            incomplete()
        self.sock.settimeout(left)

    def quiet(self, wait: float = 0):
        # A numbered reply is unsolicited until its corresponding command
        # and (for INSTREAM) the terminal zero frame has been completely sent.
        self.timeout()
        try:
            readable,_,exceptional=select.select([self.sock],[],[self.sock],min(wait,max(0,self.deadline-time.monotonic())))
        except (OSError,ValueError):
            incomplete()
        if readable or exceptional:
            incomplete()

    def send(self, data: bytes):
        self.timeout()
        try:
            self.sock.sendall(data)
        except (OSError, TimeoutError):
            incomplete()

    def record(self):
        # The server cannot legitimately send a second response before it has
        # received the next numbered command; reject unsolicited/trailing data.
        if self.buffer:
            incomplete()
        while True:
            self.timeout()
            try:
                raw = self.sock.recv(MAX_RECORD + 1 - len(self.buffer))
            except (OSError, TimeoutError):
                incomplete()
            if not raw:
                incomplete()
            self.buffer += raw
            at = self.buffer.find(b"\0")
            if at != -1:
                result, trailing = self.buffer[:at], self.buffer[at + 1:]
                self.buffer = b""
                if trailing or len(result) > MAX_RECORD or any(c < 32 or c > 126 for c in result):
                    incomplete()
                return result
            if len(self.buffer) > MAX_RECORD:
                incomplete()

    def end(self):
        self.quiet()
        self.send(b"zEND\0")
        self.timeout()
        try:
            if self.sock.recv(1) != b"":
                incomplete()
        except (OSError, TimeoutError):
            incomplete()


def readiness(port: int, *, deadline: float | None = None) -> Version:
    """Fresh actual pinned daemon epoch; does not establish sidecar identity."""
    if type(port) is not int or not 1<=port<=65535:
        unavailable()
    now=time.monotonic()
    stop=min(deadline if deadline is not None else now+5,now+5)
    if stop<=now:
        unavailable()
    try:
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as endpoint:
            endpoint.settimeout(stop-now)
            endpoint.connect(("127.0.0.1",port))
            connection=Connection(endpoint,stop)
            connection.quiet()
            connection.send(b"zIDSESSION\0")
            connection.quiet()
            connection.send(b"zVERSION\0")
            version=parse_version(connection.record(),1)
            _fresh(version)
            connection.end()
            return version
    except (OSError,TimeoutError):
        unavailable()


def scan_av(data: bytes, port: int, expected_sha256: str, *, deadline: float | None = None) -> AvResult:
    """Actual AV-only adapter; successful AV alone never means PDF eligibility.

    Trusted caller provisions the exact pinned private sidecar configuration.
    A VERSION exchange does not independently prove individual database file
    presence or authenticate an arbitrary peer. No host/path is accepted.
    """
    if type(data) is not bytes or not 1 <= len(data) <= MAX_STREAM_BYTES or type(port) is not int or not 1 <= port <= 65535:
        incomplete()
    if not re.fullmatch(r"[a-f0-9]{64}", expected_sha256) or hashlib.sha256(data).hexdigest() != expected_sha256:
        raise NonEligible("ERROR", "BYTE_INTEGRITY_MISMATCH")
    now = time.monotonic()
    stop = min(deadline if deadline is not None else now + WORKER_SECONDS, now + WORKER_SECONDS)
    if stop <= now:
        incomplete()
    try:
        endpoint = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        endpoint.settimeout(stop - now)
        endpoint.connect(("127.0.0.1", port))
    except (OSError, TimeoutError):
        try:
            endpoint.close()
        except Exception:
            pass
        unavailable()
    with endpoint:
        connection = Connection(endpoint, stop)
        connection.quiet()
        connection.send(b"zIDSESSION\0")
        connection.quiet()
        connection.send(b"zVERSION\0")
        first_record = connection.record()
        first = parse_version(first_record, 1)
        _fresh(first)

        connection.quiet()
        connection.send(b"zINSTREAM\0")
        connection.quiet(0.05)
        digest = hashlib.sha256()
        sent = 0
        for offset in range(0, len(data), 65536):
            chunk = data[offset:offset + 65536]
            connection.quiet()
            connection.send(struct.pack("!I", len(chunk)) + chunk)
            connection.quiet()
            digest.update(chunk)
            sent += len(chunk)
        connection.quiet(0.05)
        connection.send(b"\0\0\0\0")
        if sent != len(data) or digest.hexdigest() != expected_sha256 or hashlib.sha256(data).hexdigest() != expected_sha256:
            raise NonEligible("ERROR", "BYTE_INTEGRITY_MISMATCH")
        reply = connection.record()
        if reply == b"2: stream: OK":
            verdict, reason = "AV_OK", "AV_OK"
        else:
            detected = _FOUND.fullmatch(reply)
            if not detected:
                incomplete()
            # Heuristic/limit/encrypted/PUA notices are not complete
            # malware verdicts. Never pass them or report the raw signature.
            signature = detected.group(1).lower()
            if signature.startswith((b"heuristics.", b"pua.")):
                incomplete()
            verdict, reason = "REJECTED", "MALWARE_FOUND"
        connection.quiet()
        connection.send(b"zVERSION\0")
        second_record = connection.record()
        second = parse_version(second_record, 3)
        _fresh(second)
        if first != second or first_record.split(b": ", 1)[1] != second_record.split(b": ", 1)[1]:
            incomplete()
        connection.end()
        if hashlib.sha256(data).hexdigest() != expected_sha256:
            raise NonEligible("ERROR", "BYTE_INTEGRITY_MISMATCH")
        return AvResult(verdict, reason, first.engine, first.fingerprint, first.date_iso)
