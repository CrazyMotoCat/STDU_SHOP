"""One real, generated-only trial; no input path, database, HTTP service or permission."""

from __future__ import annotations

import argparse
import dataclasses
import json
import socket
import time
import zlib

from fixture import file, objects
from pdf_text_one.frame import Refused, digest, must
from pdf_text_one.observation import (
    _Session,
    _version,
    observe_isolated,
    observe_native_fixture,
)


def harmless_control(port, base_fingerprint, stop):
    # This standard harmless antivirus control is NOT accepted PDF-TEXT-1
    # literal content. It is a separate AV component check, never a document
    # observation. Do not widen the literal grammar to admit the control.
    marker = (
        b"X5O!P%@AP[4"
        + bytes([92])
        + b"PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
    )
    decoded = zlib.decompress(zlib.compress(marker))
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(2)
        sock.connect(("127.0.0.1", port))
        sock.setblocking(False)
        s = _Session(sock, stop, None)
        s.quiet()
        s.send(b"zIDSESSION\0")
        must(s.command(b"PING") == b"PONG", "SCANNER_UNAVAILABLE")
        first_raw = s.command(b"VERSION")
        first = _version(first_raw)
        must(first.fingerprint == base_fingerprint, "EPOCH_CHANGED")
        try:
            s.scan(decoded, digest(decoded))
        except Refused as e:
            if str(e) != "DETECTION":
                raise
        else:
            raise Refused("CONTROL_MISSED")
        end_raw = s.command(b"VERSION")
        must(first_raw == end_raw and _version(end_raw) == first, "EPOCH_CHANGED")
        s.end()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument(
        "--isolated", action="store_true", help="scanner-private network namespace"
    )
    modes.add_argument(
        "--native-port",
        type=int,
        help="test-only owned loopback ClamD; no resource proof",
    )
    opts = parser.parse_args()

    # Deterministic generated inventory: page 1/raw, page 2/Flate, distinct contents.
    def sample(page, idx):
        return f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td (MX{page + 17} | {idx + page + 1}.125 | pcs) Tj ET\n".encode(
            "ascii"
        )

    objs, wanted = objects(text=sample)
    pdf = file(objs)
    meta = {"declared_type": "application/pdf", "declared_extension": ".pdf"}
    args = (pdf, digest(pdf), len(pdf), time.monotonic() + 180)
    if opts.isolated:
        obs = observe_isolated(*args, **meta)
        port = 3310
        must(
            obs.environment == "ISOLATED_SIDECAR" and obs.instance is not None,
            "RESOURCE_UNAVAILABLE",
        )
    else:
        port = opts.native_port
        must(type(port) is int and 1024 <= port <= 65535, "INVALID_TEST_PORT")
        obs = observe_native_fixture(*args, port, **meta)
        must(
            obs.environment == "NATIVE_SYNTHETIC_ONLY" and obs.instance is None,
            "RESOURCE_UNEXPECTED",
        )
    must(
        obs.pages == 2
        and len(obs.streams) == 2
        and obs.original_reply == "NO_DETECTION"
    )
    for item, (obj, page, raw, decoded) in zip(obs.streams, wanted, strict=True):
        must(
            (
                item.object_id,
                item.page,
                item.raw_size,
                item.raw_sha256,
                item.decoded_size,
                item.decoded_sha256,
                item.scanner_reply,
            )
            == (
                obj,
                page,
                len(raw),
                digest(raw).hex(),
                len(decoded),
                digest(decoded).hex(),
                "NO_DETECTION",
            )
        )
        must(pdf[item.raw_offset : item.raw_offset + item.raw_size] == raw)
    harmless_control(port, obs.fingerprint, time.monotonic() + 30)
    print(
        json.dumps(
            {
                "observation": dataclasses.asdict(obs),
                "separate_av_component_control": "DETECTION",
                "authority": "NONE",
            },
            sort_keys=True,
            separators=(",", ":"),
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Refused as failure:
        raise SystemExit(str(failure)) from None
    except OSError:
        raise SystemExit("SCANNER_UNAVAILABLE") from None
