"""Dedicated fixed Docker-internal scanner transport for DB dry evidence only.

Does not modify the existing loopback component evaluator or accept a host,
port, URL, source path or evidence from a worker. Private DNS resolves one
RFC1918 IPv4 address under the owned Compose network.
"""

from __future__ import annotations

import ipaddress
import socket
import subprocess
import sys
import time

from pdf_text_one.frame import Refused, must
from pdf_text_one.inventory import inspect_exact, remaining
from pdf_text_one.observation import (
    Observation,
    StreamObservation,
    _fresh,
    _read_resource,
    _scope,
    _Session,
    _version,
)

_NETWORKS = tuple(
    ipaddress.ip_network(x) for x in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


def fixed_address(stop, cancelled):
    # Resolver is trusted, fixed hostname, bounded separate process. No caller path,
    # URL, environment DNS setting, proxy or arbitrary query is accepted.
    command = (
        "import socket; "
        "a={x[4][0] for x in socket.getaddrinfo('m46-clamd',3310,socket.AF_INET,socket.SOCK_STREAM)}; "
        "import sys; sys.exit(1) if len(a)!=1 else print(next(iter(a)))"
    )
    try:
        out = subprocess.run(
            [sys.executable, "-I", "-B", "-c", command],
            env={"LANG": "C.UTF-8", "TZ": "UTC"},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=min(2.0, remaining(stop, cancelled)),
        ).stdout
        remaining(stop, cancelled)
        must(len(out) <= 16 and out.endswith(b"\n"), "SCANNER_UNAVAILABLE")
        address = ipaddress.IPv4Address(out[:-1].decode("ascii"))
        must(any(address in net for net in _NETWORKS), "SCANNER_UNAVAILABLE")
        return str(address)
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError):
        raise Refused("SCANNER_UNAVAILABLE") from None


def resource(address, stop, cancelled):
    begun = int(time.time() * 1000)
    end = min(stop, time.monotonic() + 2.5)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
        conn.settimeout(min(0.5, remaining(end, cancelled)))
        conn.connect((address, 3311))
        conn.setblocking(False)
        channel = _Session(conn, end, cancelled)
        channel.send(
            b"GET /ready HTTP/1.1\r\nHost: m46-clamd\r\nConnection: close\r\n\r\n"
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
        result = _read_resource(bytes(response), begun)
        remaining(end, cancelled)
        return result


def observe_private(data, expected_sha, expected_size, deadline, cancelled):
    """Actual original + exact decoded members, one pinned session and probe pair."""
    _scope()
    stop = min(deadline, time.monotonic() + 180)
    pages, members = inspect_exact(data, expected_sha, expected_size, stop, cancelled)
    ip = fixed_address(stop, cancelled)
    try:
        before = resource(ip, stop, cancelled)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
            conn.settimeout(min(2, remaining(stop, cancelled)))
            conn.connect((ip, 3310))
            conn.setblocking(False)
            session = _Session(conn, stop, cancelled)
            session.quiet()
            session.send(b"zIDSESSION\0")
            must(session.command(b"PING") == b"PONG", "SCANNER_UNAVAILABLE")
            start_raw = session.command(b"VERSION")
            start = _version(start_raw)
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
            must(start_raw == end_raw and start == end, "EPOCH_CHANGED")
            after = resource(ip, stop, cancelled)
            must(before[0] == after[0] and before[1] < after[1], "RESOURCE_CHANGED")
            session.end()
            _fresh(end)
            remaining(stop, cancelled)
        return Observation(
            "PDF-TEXT-1",
            "ISOLATED_SIDECAR",
            len(data),
            expected_sha.hex(),
            pages,
            original,
            inventory,
            "ClamAV 1.4.7",
            end.version,
            end.date,
            end.fingerprint,
            after[0],
            before[1],
            after[1],
        )
    except Refused:
        raise
    except (OSError, ValueError, RecursionError):
        raise Refused("SCANNER_UNAVAILABLE") from None
