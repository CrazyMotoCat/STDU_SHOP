"""Boundary and refusal tests on synthetic data; never evidence of a real scan."""

import json
import os
import socket
import struct
import threading
import time
import unittest
import zlib
from unittest.mock import patch

from fixture import file, objects
from pdf_text_one.frame import Refused, digest
from pdf_text_one.observation import (
    _ACTIVE,
    _read_resource,
    _Session,
    observe_isolated,
    observe_native_fixture,
)
from pdf_text_one.structure import (
    Budget,
    Name,
    Reader,
    Rejected,
    _content,
    _inflate,
    _physical,
    inspect,
)


class Limits(unittest.TestCase):
    def test_exact_xref_object_limit_without_orphan_admission(self):
        # The closed document graph cannot actually reach 256 needed objects
        # under its tighter page, stream and font bounds. Test the physical cap
        # separately; these harmless orphan dictionaries are never admitted.
        individual = [b"<< /Type /Font >>"] * 256
        data = file(individual)
        self.assertEqual(len(_physical(data, Budget())[2]), 256)
        with self.assertRaises(Rejected):
            inspect(data)
        with self.assertRaises(Rejected):
            _physical(file(individual + [b"<< >>"]), Budget())

    def test_container_limits(self):
        def read(x):
            r = Reader(x, 0, len(x), Budget())
            result = r.value()
            self.assertEqual(r.pos, r.end)
            return result

        read(b"[" * 16 + b"0" + b"]" * 16)
        with self.assertRaises(Rejected):
            read(b"[" * 17 + b"0" + b"]" * 17)
        for n in (64, 65):
            arr = b"[" + b" ".join([b"1"] * n) + b"]"
            dct = b"<< " + b" ".join(f"/F{i} 1".encode() for i in range(n)) + b" >>"
            for value in (arr, dct):
                if n == 64:
                    self.assertEqual(len(read(value)), 64)
                else:
                    with self.assertRaises(Rejected):
                        read(value)

    def test_fonts_per_page_and_valid_names(self):
        base, _ = objects(pages=1)
        for n in (8, 9):
            objs = list(base)
            objs[3] = objs[3].replace(
                b"/F1 3 0 R",
                b" ".join(f"/F{i} 3 0 R".encode() for i in range(1, n + 1)),
            )
            if n == 8:
                self.assertEqual(inspect(file(objs))[0], 1)
            else:
                with self.assertRaises(Rejected):
                    inspect(file(objs))
        malformed = list(base)
        malformed[3] = malformed[3].replace(b"/F1", b"/F01")
        with self.assertRaises(Rejected):
            inspect(file(malformed))

    def test_exact_ratio_and_one_more(self):
        self.assertEqual(len(zlib.compress(b"A" * 240)), 12)
        self.assertEqual(len(zlib.compress(b"A" * 241)), 12)
        self.assertEqual(len(_inflate(zlib.compress(b"A" * 240), True, Budget())), 240)
        with self.assertRaises(Rejected):
            _inflate(zlib.compress(b"A" * 241), True, Budget())

    def test_lexeme_operator_show_and_budget_bounds(self):
        lead = b"BT /F1 12 Tf (A) Tj "
        tail = b"ET"
        fonts = {"F1": Name("Helvetica")}

        def verify(body, b=None):
            _content(lead + body + tail, fonts, b or Budget())

        ops = b"T* " * (4096 - 4)
        verify(ops)
        with self.assertRaises(Rejected):
            verify(ops + b"T* ")
        global_budget = Budget()
        for _ in range(8):
            verify(ops, global_budget)
        self.assertEqual(global_budget.ops, 32768)
        with self.assertRaises(Rejected):
            verify(b"", global_budget)
        lexemes = b"1 0 0 1 0 0 Tm " * 2339 + b"0 TL 0 TL "
        verify(lexemes)
        with self.assertRaises(Rejected):
            verify(lexemes + b"T* ")
        shows = b"(A) Tj " * 2047
        verify(shows)
        with self.assertRaises(Rejected):
            verify(shows + b"(A) Tj ")
        budget = Budget(visits=99999)
        budget.visit()
        with self.assertRaises(Rejected):
            budget.visit()

    def test_metadata_and_one_job(self):
        args = (b"synthetic", digest(b"synthetic"), 9, time.monotonic() + 20)
        env = {
            "NODE_ENV": "test",
            "APP_ENV": "development",
            "M46_PDF_EVALUATION": "PDF-TEXT-1",
        }
        with patch.dict(os.environ, env, clear=True):
            for media, ext in (
                ("text/plain", ".pdf"),
                ("application/pdf", ".PDF"),
                ("application/pdf", "pdf"),
            ):
                with self.assertRaisesRegex(Refused, "SOURCE_MISMATCH"):
                    observe_isolated(*args, declared_type=media, declared_extension=ext)
            with _ACTIVE, self.assertRaisesRegex(Refused, "WORKER_BUSY"):
                observe_isolated(
                    *args, declared_type="application/pdf", declared_extension=".pdf"
                )

    def test_native_entry_never_falls_back_to_sidecar(self):
        for port in (None, True, 0, 1023, 65536, "3310"):
            with self.assertRaisesRegex(Refused, "INVALID_TEST_PORT"):
                observe_native_fixture(
                    b"",
                    b"",
                    0,
                    time.monotonic() + 1,
                    port,
                    declared_type="application/pdf",
                    declared_extension=".pdf",
                )

    def test_probe_rejects_stale_or_partial_observations(self):
        now = 1700000000000
        base = {
            "instance": "01234567-89ab-cdef-0123-456789abcdef:21:1247",
            "measuredAt": now,
            "oom": 0,
            "oomKill": 0,
            "ready": True,
            "scratchAvailableBytes": 512 * 1024 * 1024,
        }

        def response(q):
            b = json.dumps(q).encode()
            return (
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                + str(len(b)).encode()
                + b"\r\n\r\n"
                + b
            )

        with patch("time.time", return_value=now / 1000):
            self.assertEqual(
                _read_resource(response(base), now), (base["instance"], now)
            )
            for change in (
                {"oom": 1},
                {"scratchAvailableBytes": 1},
                {"instance": "test"},
                {"measuredAt": now - 1},
                {"measuredAt": now + 1},
                {"ready": False},
            ):
                with self.assertRaises(Refused):
                    _read_resource(response({**base, **change}), now)
            del base["oomKill"]
            with self.assertRaises(Refused):
                _read_resource(response(base), now)

    def test_transport_refusals(self):
        # Controlled negative peer; provides no "OK" or genuine scanner proof.
        for reply, reason in (
            (b"REJECTED", "SCAN_INCOMPLETE"),
            (b"stream: Heuristics.Limits.Exceeded FOUND", "SCAN_INCOMPLETE"),
            (b"stream: test-control FOUND", "DETECTION"),
        ):
            left, right = socket.socketpair()
            with left, right:

                def negative_peer(peer, response):
                    def exact(n):
                        out = bytearray()
                        while len(out) < n:
                            data = peer.recv(n - len(out))
                            if not data:
                                return b""
                            out.extend(data)
                        return bytes(out)

                    if exact(10) != b"zINSTREAM\0":
                        return
                    prefix = exact(4)
                    if len(prefix) != 4:
                        return
                    n = struct.unpack("!I", prefix)[0]
                    if exact(n) != b"synthetic" or exact(4) != b"\0" * 4:
                        return
                    peer.sendall(b"1: " + response + b"\0")

                t = threading.Thread(
                    target=negative_peer, args=(right, reply), daemon=True
                )
                t.start()
                left.setblocking(False)
                with self.assertRaisesRegex(Refused, reason):
                    _Session(left, time.monotonic() + 2, None).scan(
                        b"synthetic", digest(b"synthetic")
                    )
                t.join(1)
                self.assertFalse(t.is_alive())
