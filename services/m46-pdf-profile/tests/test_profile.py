"""Defensive functional coverage only; mock protocol tests are not scanner evidence."""

from __future__ import annotations

import os
import socket
import threading
import time
import unittest
import zlib
from datetime import UTC
from unittest.mock import patch

from fixture import BASE, file, objects
from pdf_text_one.frame import Refused, decode, digest, encode
from pdf_text_one.inventory import inspect_exact
from pdf_text_one.observation import _Session, _version, observe_isolated
from pdf_text_one.structure import (
    MAX_STREAM,
    MAX_TOTAL,
    Budget,
    Rejected,
    _inflate,
    inspect,
)


class Structure(unittest.TestCase):
    def source(self, **kw):
        raw, expected = objects(**kw)
        return file(raw), expected

    def reject(self, data):
        with self.assertRaises((Rejected, ValueError, zlib.error)):
            inspect(data)

    def test_sandbox_exact_inventory(self):
        data, expected = self.source()
        pages, inv = inspect_exact(data, digest(data), len(data), time.monotonic() + 30)
        self.assertEqual(pages, 2)
        self.assertEqual(
            [
                (i.obj, i.page, i.raw_length, i.raw_digest, i.decoded_digest, i.decoded)
                for i in inv
            ],
            [(n, p, len(r), digest(r), digest(t), t) for n, p, r, t in expected],
        )

    def test_exact_pages_and_streams_then_one_over(self):
        data, _ = self.source(pages=16, streams=2)
        n, inv = inspect(data)
        self.assertEqual((n, len(inv)), (16, 32))
        self.reject(self.source(pages=17)[0])
        self.reject(self.source(pages=16, streams=3)[0])

    def test_size_ceiling(self):
        a, _ = objects(pages=1)
        # Add structural whitespace to make an otherwise ordinary source exactly 1 MiB.
        current = file(a)
        a[0] = a[0].replace(b"/Pages", b" " * (1048576 - len(current) - 4) + b"/Pages")
        for _ in range(6):
            delta = 1048576 - len(file(a))
            if delta == 0:
                break
            if delta > 0:
                a[0] = a[0].replace(b"/Pages", b" " * delta + b"/Pages")
            else:
                a[0] = a[0].replace(b" " * (-delta) + b"/Pages", b"/Pages")
        self.assertEqual(len(file(a)), 1048576)
        self.assertEqual(inspect(file(a))[0], 1)
        self.reject(file(a) + b" ")

    def test_graph_schema_and_closed_objects(self):
        a, _ = objects()
        changes = [
            (0, b"<< /Type /Catalog /Pages 2 0 R /PageMode /UseNone >>"),
            (1, b"<< /Type /Pages /Kids [4 0 R 4 0 R] /Count 2 >>"),
            (2, b"<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>"),
            (3, a[3].replace(b"/Parent 2", b"/Parent 1")),
            (3, a[3].replace(b"0 0 612 792", b"0 0 0 792")),
            (3, a[3].replace(b"/F1 3 0 R", b"/F1 3 0 R /F1 3 0 R")),
            (5, a[5].replace(b"/Contents 7", b"/Contents 5")),
        ]
        for i, val in changes:
            with self.subTest(i=i, val=val[:12]):
                temp = list(a)
                temp[i] = val
                self.reject(file(temp))
        self.reject(file(a + [b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>"]))

    def test_physical_coverage(self):
        data, _ = self.source()
        for bad in (
            b"\n" + data,
            data + b"\n",
            data[:-1],
            data.replace(b"0000000000 65535 f", b"0000000001 65535 f", 1),
            data.replace(b"0000000015 00000 n", b"0000000016 00000 n", 1),
            data.replace(b"1 0 obj\n", b"1 1 obj\n", 1),
        ):
            self.reject(bad)

    def test_narrow_literal_and_text_semantics(self):
        for text in (
            b"BT /F1 12 Tf (A\\101) Tj ET",
            b"BT /F1 12 Tf <41> Tj ET",
            b"BT (TEXT) Tj ET",
            b"BT /F2 12 Tf (XYZ) Tj ET",
            b"BT BT ET ET",
            b"BT /F1 0 Tf (A) Tj ET",
            b"BT /F1 12 Tf (A) Tj ET 1",
            b"BT /F1 12 Tf (A) Tj 10001 0 Td ET",
            b"q Q",
            b"BT /F1 12 Tf (" + b"A" * 1025 + b") Tj ET",
        ):
            self.reject(self.source(pages=1, text=text)[0])
        self.assertEqual(
            inspect(
                self.source(pages=1, text=b"BT /F1 12 Tf (" + b"A" * 1024 + b") Tj ET")[
                    0
                ]
            )[0],
            1,
        )

    def test_decode_complete_and_aggregate_caps(self):
        compressed = zlib.compress(BASE)
        for raw in (
            compressed + b" ",
            compressed + zlib.compress(b"another"),
            compressed[:-1],
        ):
            with self.assertRaises((Rejected, zlib.error)):
                _inflate(raw, True, Budget())
        with self.assertRaises(Rejected):
            _inflate(zlib.compress(b" " * MAX_STREAM), True, Budget())
        budget = Budget()
        for _ in range(MAX_TOTAL // MAX_STREAM):
            self.assertEqual(
                len(_inflate(b"A" * MAX_STREAM, False, budget)), MAX_STREAM
            )
        with self.assertRaises(Rejected):
            _inflate(b"A", False, budget)
        with self.assertRaises(Rejected):
            _inflate(b"A" * (MAX_STREAM + 1), False, Budget())

    def test_sandbox_refuses_denied_structure(self):
        data, _ = self.source(pages=17)
        with self.assertRaisesRegex(Refused, "STRUCTURE_REFUSED"):
            inspect_exact(data, digest(data), len(data), time.monotonic() + 30)

    def test_bound_identity_and_stop(self):
        data, _ = self.source()
        for sha, size in ((bytes(32), len(data)), (digest(data), len(data) + 1)):
            with self.assertRaisesRegex(Refused, "SOURCE_MISMATCH"):
                inspect_exact(data, sha, size, time.monotonic() + 30)
        with self.assertRaisesRegex(Refused, "DEADLINE_EXPIRED"):
            inspect_exact(data, digest(data), len(data), time.monotonic() - 1)
        cancelled = threading.Event()
        cancelled.set()
        with self.assertRaisesRegex(Refused, "CANCELLED"):
            inspect_exact(
                data, digest(data), len(data), time.monotonic() + 30, cancelled
            )

    def test_frame_integrity(self):
        data, _ = self.source()
        pages, inv = inspect(data)
        frame = encode(data, pages, inv)
        for bad in (
            frame[:-1],
            frame + b" ",
            frame[:10] + b"0" + frame[11:],
            frame[:-1] + bytes([frame[-1] ^ 1]),
        ):
            with self.assertRaises(Refused):
                decode(data, bad)


class Transport(unittest.TestCase):
    def test_default_off(self):
        with (
            patch.dict(os.environ, {}, clear=True),
            self.assertRaisesRegex(Refused, "ISOLATED_PROFILE_REQUIRED"),
        ):
            observe_isolated(
                b"",
                b"",
                0,
                time.monotonic() + 30,
                declared_type="application/pdf",
                declared_extension=".pdf",
            )

    def test_version_freshness_and_pin(self):
        stamp = 1797833599  # Refuse stale clock, irrespective of test date.
        from datetime import datetime

        date = (
            datetime.fromtimestamp(stamp, UTC).strftime("%a %b %d %H:%M:%S %Y").encode()
        )
        with patch("time.time", return_value=stamp + 86400):
            v = _version(b"ClamAV 1.4.7/22/" + date)
            self.assertEqual(v.version, "22")
        for ts in (stamp - 1, stamp + 86401):
            with (
                patch("time.time", return_value=ts),
                self.assertRaisesRegex(Refused, "SIGNATURES_STALE"),
            ):
                _version(b"ClamAV 1.4.7/22/" + date)
        with self.assertRaisesRegex(Refused, "VERSION_MISMATCH"):
            _version(b"ClamAV 1.4.8/22/" + date)

    def test_quiet_rejects_unsolicited_peer(self):
        left, right = socket.socketpair()
        with left, right:
            right.sendall(b"1: PONG\0")
            with self.assertRaisesRegex(Refused, "SCANNER_PROTOCOL"):
                _Session(left, time.monotonic() + 1, None).quiet()


if __name__ == "__main__":
    unittest.main()
