"""Fixed private sibling transport; no configurable endpoints or renewed job timer."""

from __future__ import annotations

import ipaddress
import os
import socket
import subprocess
import sys
import time

from bounded import left
from literal_observe import CALIBRATION, _observe, _streams, _whole_source
from observe import Session, _fresh, _version
from pdf_text_one.observation import _read_resource
from xlsx_fixtures import AV_CONTROL, AV_CONTROL_MEMBER

from db_verify.codec import need
from db_verify.oracle import canonical, sha

_NETWORKS = tuple(
    ipaddress.ip_network(s) for s in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


def _address(value):
    addr = ipaddress.IPv4Address(value)
    need(type(value) is str and str(addr) == value and any(addr in net for net in _NETWORKS))
    return value


def fixed_address(stop, cancelled):
    # Resolve only the fixed private scanner name; the host-owned IP is a
    # comparison identity, not a connection destination or resolver override.
    expected = _address(os.environ.get("M46_XLSX_SCANNER_IPV4", ""))
    command = (
        "import socket,sys; "
        "a={x[4][0] for x in "
        "socket.getaddrinfo('m46-clamd',3310,socket.AF_UNSPEC,socket.SOCK_STREAM)}; "
        "sys.exit(1) if len(a)!=1 else print(next(iter(a)))"
    )
    proc = subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-c", command],
        env={"LANG": "C.UTF-8", "TZ": "UTC"},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        check=True,
        timeout=min(2.0, left(stop, cancelled)),
        close_fds=True,
    )
    out = proc.stdout
    left(stop, cancelled)
    need(len(out) <= 16 and out.endswith(b"\n"))
    actual = _address(out[:-1].decode("ascii"))
    need(actual == expected)
    return actual


def resource(address, stop, cancelled):
    """Strict closed health HTTP response; local probe timeout never extends stop."""
    begun = time.time_ns() // 1_000_000
    timeout = min(stop, time.monotonic() + 2.5)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
        conn.settimeout(min(0.5, left(timeout, cancelled)))
        conn.connect((address, 3311))
        conn.setblocking(False)
        channel = Session(conn, timeout, cancelled)
        channel.send(b"GET /ready HTTP/1.1\r\nHost: m46-clamd\r\nConnection: close\r\n\r\n")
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
            need(len(response) <= 6144)
        result = _read_resource(bytes(response), begun)
        left(timeout, cancelled)
        return result


def observe(snapshot, stop, cancelled):
    """Scan precisely one approved regenerated recipe on its already-bound deadline."""
    started = time.monotonic_ns()
    left(stop, cancelled)
    recipe = snapshot["fixture_id"]
    source, man, blobs, occ = _whole_source(recipe, stop, cancelled)
    material, literal_bytes = _streams(recipe, man, blobs, occ)
    need(
        sha(canonical(man)) == snapshot["manifest_sha256"]
        and sha(canonical(man["sheets"])) == snapshot["projection_sha256"]
        and sha(canonical(occ)) == snapshot["occurrence_inventory_sha256"]
        and sha(source) == snapshot["source_sha256"]
        and len(source) == snapshot["source_size"]
    )
    ip = fixed_address(stop, cancelled)
    before = resource(ip, stop, cancelled)
    need(before[0] == snapshot["scanner_instance"])
    control = recipe == "av-control"
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(min(2, left(stop, cancelled)))
        sock.connect((ip, 3310))
        sock.setblocking(False)
        session = Session(sock, stop, cancelled)
        session.quiet()
        session.send(b"zIDSESSION\0")
        need(session.command(b"PING") == b"PONG" and session.seq == 1)
        first_raw = session.command(b"VERSION")
        first = _version(first_raw)
        need(
            session.seq == 2
            and (first.version, first.date, first.fingerprint)
            == (
                snapshot["scanner_db_version"],
                snapshot["scanner_db_date"],
                snapshot["scanner_fingerprint"],
            )
        )
        original, original_sig = _observe(session, 3, source, sha(source), allow=control)
        signatures = [original_sig] if original_sig else []
        members = []
        for stream_id, (member, part) in enumerate(zip(man["members"], blobs, strict=True), 4):
            reply, sig = _observe(
                session,
                stream_id,
                part,
                member["decodedSha256"],
                allow=control and member["path"] == AV_CONTROL_MEMBER,
            )
            if sig:
                signatures.append(sig)
            members.append(
                {**member, "streamId": stream_id, "scannerReply": reply, "signature": sig}
            )
        occurrences = []
        for stream_id, (o, literal, target) in enumerate(material, 4 + len(members)):
            reply, sig = _observe(session, stream_id, literal, o["literalSha256"], allow=target)
            if target:
                need(control and stream_id == 42 and reply == "DETECTION" and sig)
            if sig:
                signatures.append(sig)
            occurrences.append(
                {**o, "streamId": stream_id, "scannerReply": reply, "signature": sig}
            )
        terminal = 4 + len(members) + len(occurrences)
        calibration = None
        if control:
            marker = AV_CONTROL.encode("ascii")
            need(terminal == 43 and len(marker) == 68 and sha(marker) == CALIBRATION)
            reply, sig = _observe(session, terminal, marker, CALIBRATION, allow=True)
            need(reply == "DETECTION" and sig and signatures and all(s == sig for s in signatures))
            calibration = {
                "size": 68,
                "sha256": CALIBRATION,
                "streamId": terminal,
                "reply": reply,
                "signature": sig,
                "sessionRecipe": recipe,
            }
            terminal += 1
        last_raw = session.command(b"VERSION")
        last = _version(last_raw)
        need(session.seq == terminal and first_raw == last_raw and first == last)
        session.end()
        _fresh(last)
    # A second fixed-name resolution confirms the same single private endpoint.
    need(fixed_address(stop, cancelled) == ip)
    after = resource(ip, stop, cancelled)
    need(before[0] == after[0] and before[1] < after[1])
    _fresh(last)
    left(stop, cancelled)
    return {
        "recipe": recipe,
        "originalSize": len(source),
        "originalSha256": sha(source),
        "originalReply": original,
        "originalSignature": original_sig,
        "originalStreamId": 3,
        "manifestSha256": sha(canonical(man)),
        "projectionSha256": sha(canonical(man["sheets"])),
        "occurrenceInventorySha256": sha(canonical(occ)),
        "members": members,
        "occurrences": occurrences,
        "literalBytes": literal_bytes,
        "endVersionId": terminal,
        "epoch": {
            "engine": "ClamAV 1.4.7",
            "dbVersion": last.version,
            "dbDate": last.date,
            "fingerprint": last.fingerprint,
        },
        "instance": after[0],
        "probeBeforeMs": before[1],
        "probeAfterMs": after[1],
        "outcome": "REFUSED_LITERAL_DETECTION" if control else "OBSERVED_NO_DETECTION",
        "elapsedMs": (time.monotonic_ns() - started) // 1_000_000,
        "pingId": 1,
        "startVersionId": 2,
        "terminalEof": True,
    }, calibration
