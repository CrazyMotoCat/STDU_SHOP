"""Fixed private one-request TCP/HTTP parser transport; no DB or scanner access."""

import ctypes
import hmac
import os
import re
import select
import signal
import socket
import sys
import time
from threading import Event

from pdf_text_one.frame import Refused, must
from pdf_text_one.inventory import remaining

from .projection import MAX_BODY, POLICY, extract, fixture_for

MODE = "sealed-synthetic-v1"
PORT = 8000
MAX_HEADER = 4096
REQUEST_SECONDS = 10
_ROUTE = b"POST /internal/v1/m46/pdf-extract HTTP/1.1"
_ALLOWED = {
    b"host",
    b"authorization",
    b"content-type",
    b"content-length",
    b"x-source-sha256",
    b"x-source-policy",
    b"accept",
    b"connection",
}


def scope():
    allowed = {"M46_ISOLATED_SCAN", "M46_PDF_POSITIVE", "M46_PDF_PARSER_TOKEN"}

    def isolated_key(key):
        if key in allowed:
            return True
        upper = key.upper()
        return not (
            upper.startswith(("PG", "POSTGRES_", "M46_", "AWS_"))
            or upper
            in {
                "DATABASE_URL",
                "DIRECT_URL",
                "SHADOW_DATABASE_URL",
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "NO_PROXY",
            }
            or upper.endswith(
                ("_DATABASE_URL", "_PASSWORD", "_TOKEN", "_SECRET", "_CREDENTIALS")
            )
        )

    token = os.environ.get("M46_PDF_PARSER_TOKEN", "")
    must(
        os.environ.get("APP_ENV") == "development"
        and os.environ.get("NODE_ENV") == "test"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_PDF_POSITIVE") == MODE
        and os.environ.get("SEC_API_02_SYNTHETIC_SCAN_ENABLED") in (None, "false")
        and all(isolated_key(k) for k in os.environ)
        and re.fullmatch(r"[A-Za-z0-9_-]{43}", token) is not None,
        "PDF_PARSER_SCOPE_REFUSED",
    )
    return token.encode("ascii")


def seal_parent():
    # Prevent same-UID parser subprocess reading the parent's token from /proc.
    # Hosted container must drop every capability incl CAP_SYS_PTRACE.
    must(sys.platform == "linux", "PDF_PARSER_SCOPE_REFUSED")
    try:
        prctl = ctypes.CDLL(None, use_errno=True).prctl
        prctl.argtypes = [
            ctypes.c_int,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
        ]
        prctl.restype = ctypes.c_int
        must(
            prctl(4, 0, 0, 0, 0) == 0 and prctl(3, 0, 0, 0, 0) == 0,
            "PDF_PARSER_SCOPE_REFUSED",
        )
    except (AttributeError, OSError):
        raise Refused("PDF_PARSER_SCOPE_REFUSED") from None


def parse_header(raw, token):
    must(type(raw) is bytes and 0 < len(raw) <= MAX_HEADER, "PDF_REQUEST_REFUSED")
    lines = raw.split(b"\r\n")
    must(lines[0] == _ROUTE and len(lines) == len(_ALLOWED) + 1, "PDF_REQUEST_REFUSED")
    headers = {}
    for line in lines[1:]:
        name, sep, value = line.partition(b":")
        name = name.lower()
        must(
            sep
            and name in _ALLOWED
            and name not in headers
            and all(32 <= x <= 126 for x in value),
            "PDF_REQUEST_REFUSED",
        )
        headers[name] = value.strip(b" ")
    must(set(headers) == _ALLOWED, "PDF_REQUEST_REFUSED")
    must(
        hmac.compare_digest(headers[b"authorization"], b"Bearer " + token),
        "PDF_REQUEST_REFUSED",
    )
    must(
        headers[b"host"] in (b"m46-pdf-parser:8000", b"127.0.0.1:8000")
        and headers[b"content-type"] == b"application/octet-stream"
        and headers[b"accept"] == b"application/json"
        and headers[b"connection"].lower() == b"close"
        and headers[b"x-source-policy"] == POLICY.encode("ascii"),
        "PDF_REQUEST_REFUSED",
    )
    length = headers[b"content-length"]
    sh = headers[b"x-source-sha256"]
    must(
        re.fullmatch(rb"[1-9][0-9]{0,6}", length)
        and re.fullmatch(rb"[0-9a-f]{64}", sh),
        "PDF_REQUEST_REFUSED",
    )
    size = int(length)
    expected = bytes.fromhex(sh.decode("ascii"))
    must(size <= MAX_BODY, "PDF_REQUEST_REFUSED")
    fixture_for(size, expected)
    return size, expected


def receive(sock, token, deadline, cancelled):
    data = bytearray()
    while True:
        sock.settimeout(min(1.0, remaining(deadline, cancelled)))
        block = sock.recv(min(4096, MAX_HEADER + 4 - len(data)))
        must(block, "PDF_REQUEST_REFUSED")
        data.extend(block)
        at = data.find(b"\r\n\r\n")
        if at >= 0:
            break
        must(len(data) < MAX_HEADER + 4, "PDF_REQUEST_REFUSED")
    size, expected = parse_header(bytes(data[:at]), token)
    body = bytearray(data[at + 4 :])
    must(len(body) <= size, "PDF_REQUEST_REFUSED")
    while len(body) < size:
        sock.settimeout(min(1.0, remaining(deadline, cancelled)))
        block = sock.recv(min(4096, size - len(body)))
        must(block, "PDF_REQUEST_REFUSED")
        body.extend(block)
    return bytes(body), expected, size


class Disconnected:
    def __init__(self, sock, cancelled):
        self.sock = sock
        self.cancelled = cancelled

    def is_set(self):
        if self.cancelled.is_set():
            return True
        try:
            # After one complete request, any extra bytes or EOF mean no further
            # request/response authority; no pipelined input or abandoned work.
            readable, _, errors = select.select([self.sock], [], [self.sock], 0)
            return bool(readable or errors)
        except (OSError, ValueError):
            return True


def handle(sock, token, cancelled):
    deadline = time.monotonic() + REQUEST_SECONDS
    response_started = False
    try:
        body, expected, size = receive(sock, token, deadline, cancelled)
        gone = Disconnected(sock, cancelled)
        remaining(deadline, gone)
        result = extract(body, expected, size, deadline, gone)
        remaining(deadline, gone)
        response = (
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
            + str(len(result)).encode("ascii")
            + b"\r\nConnection: close\r\n\r\n"
            + result
        )
        sock.settimeout(min(1.0, remaining(deadline, gone)))
        response_started = True
        sock.sendall(response)
    except (Refused, OSError, ValueError, TypeError, RecursionError):
        # Constant failure, no partial candidate data or diagnostic excerpt.
        # Never append a second response after a partial first response.
        # The broker rejects incomplete length on connection close.
        if response_started:
            return
        try:
            sock.settimeout(min(0.2, remaining(deadline, cancelled)))
            sock.sendall(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
        except (OSError, Refused):
            pass


def main():
    try:
        must(len(sys.argv) == 1, "PDF_PARSER_SCOPE_REFUSED")
        token = scope()
        seal_parent()
        cancelled = Event()

        def stop(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind(("0.0.0.0", PORT))
            listener.listen(1)
            listener.settimeout(0.5)
            print("PDF_SEALED_PARSER_READY", flush=True)
            while not cancelled.is_set():
                try:
                    sock, _ = listener.accept()
                except TimeoutError:
                    continue
                with sock:
                    handle(sock, token, cancelled)
        return 0
    except (Refused, OSError, ValueError, TypeError):
        print("PDF sealed parser refused.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
