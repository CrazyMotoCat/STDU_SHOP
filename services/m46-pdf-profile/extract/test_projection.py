"""Pinned native strict parser and transport tests, no scanner/DB evidence."""

import dataclasses
import hashlib
import json
import os
import socket
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from pdf_text_one.frame import Refused
from pdf_text_one.inventory import inspect_exact
from verifier.fixtures import EXPECTED, MAX_PAGES, TWO_PAGES, generate

from .projection import OVERLAP, extract
from .server import MODE, handle, parse_header, scope

TOKEN = b"A" * 43
SCOPE = {
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_ISOLATED_SCAN": "v1",
    "M46_PDF_POSITIVE": MODE,
    "M46_PDF_PARSER_TOKEN": TOKEN.decode(),
}
DIGESTS = {
    TWO_PAGES: (
        2454,
        "5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2",
    ),
    MAX_PAGES: (
        33777,
        "e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb",
    ),
}


def header(fixture=TWO_PAGES):
    size, sha = EXPECTED[fixture]
    return (
        b"POST /internal/v1/m46/pdf-extract HTTP/1.1\r\nHost: m46-pdf-parser:8000\r\nAuthorization: Bearer "
        + TOKEN
        + b"\r\nContent-Type: application/octet-stream\r\nContent-Length: "
        + str(size).encode()
        + b"\r\nX-Source-Sha256: "
        + sha.encode()
        + b"\r\nX-Source-Policy: spec-processing-v1\r\nAccept: application/json\r\nConnection: close"
    )


def exchange(raw, close_write=False, cancel=None):
    server, client = socket.socketpair()
    cancelled = cancel or threading.Event()

    def work():
        with server:
            handle(server, TOKEN, cancelled)

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    try:
        client.settimeout(4)
        client.sendall(raw)
        if close_write:
            client.shutdown(socket.SHUT_WR)
        out = bytearray()
        while True:
            block = client.recv(4096)
            if not block:
                break
            out.extend(block)
            if len(out) > 65536 + 1024:
                raise AssertionError("response cap")
        return bytes(out)
    finally:
        client.close()
        thread.join(3)
        assert not thread.is_alive()


class Projection(unittest.TestCase):
    def test_actual_both_sandboxed_exact_literal_projections(self):
        for name, (expected_bytes, expected_digest) in DIGESTS.items():
            f = generate(name)
            size, sha = EXPECTED[name]
            result = extract(f.source, bytes.fromhex(sha), size, time.monotonic() + 15)
            self.assertEqual(
                (len(result), hashlib.sha256(result).hexdigest()),
                (expected_bytes, expected_digest),
            )
            body = json.loads(result)
            width = 2 if name == MAX_PAGES else 1
            self.assertEqual(body["page_count"], f.pages)
            self.assertEqual(body["warnings"], [OVERLAP] if width == 2 else [])
            self.assertEqual(
                body["status"],
                "NEEDS_MANUAL_REVIEW" if width == 2 else "CANDIDATES_ONLY",
            )
            self.assertEqual(len(body["candidates"]), f.pages * width * 2)
            for i, row in enumerate(body["candidates"]):
                page, line = divmod(i, 2 * width)
                self.assertEqual(
                    row["coordinate"],
                    {
                        "row_start": line + 1,
                        "row_end": line + 1,
                        "sheet": None,
                        "page": page + 1,
                    },
                )
                self.assertEqual(row["ordinal"], i + 1)
                self.assertEqual(
                    row["original_cells"][1]["value"],
                    " QUANTITY " if line % 2 == 0 else f" {page + line // 2 + 1}.125 ",
                )
                self.assertEqual(row["row_kind"], "HEADER" if line % 2 == 0 else "DATA")
                if line % 2:
                    self.assertEqual(
                        row["parsed_fields"]["sku"], f"MX{page + 17}-{line // 2}"
                    )
                    self.assertEqual(
                        row["parsed_fields"]["quantity_decimal"],
                        f"{page + line // 2 + 1}.125",
                    )
                    self.assertEqual(row["parsed_fields"]["unit"], "pcs")

    def test_actual_input_not_regeneration_and_no_generic_profile(self):
        f = generate(TWO_PAGES)
        sz, sha = EXPECTED[TWO_PAGES]
        # The actual original is passed into the audited strict sandbox.
        with patch("extract.projection.inspect_exact", wraps=inspect_exact) as actual:
            extract(f.source, bytes.fromhex(sha), sz, time.monotonic() + 15)
            self.assertIs(actual.call_args.args[0], f.source)
        for source, digest, size in (
            (f.source + b"\n", bytes.fromhex(sha), sz + 1),
            (f.source, b"0" * 32, sz),
            (b"x" * sz, bytes.fromhex(sha), sz),
            (f.source, hashlib.sha256(f.source + b"\n").digest(), sz),
        ):
            with (
                patch("extract.projection.inspect_exact") as parser,
                self.assertRaises(Refused),
            ):
                extract(source, digest, size, time.monotonic() + 15)
            parser.assert_not_called()

    def test_compromised_or_truncated_inventory_is_never_output(self):
        f = generate(MAX_PAGES)
        size, sha = EXPECTED[MAX_PAGES]
        pages, items = inspect_exact(
            f.source, bytes.fromhex(sha), size, time.monotonic() + 15
        )
        variants = (
            items[:-1],
            tuple(reversed(items)),
            (dataclasses.replace(items[0], start=items[0].start + 1), *items[1:]),
            (
                dataclasses.replace(items[0], decoded=b"BT (different) Tj ET"),
                *items[1:],
            ),
            (dataclasses.replace(items[0], decoded_digest=b"x" * 32), *items[1:]),
        )
        for variant in variants:
            with (
                patch(
                    "extract.projection.inspect_exact", return_value=(pages, variant)
                ),
                self.assertRaises(Refused),
            ):
                extract(f.source, bytes.fromhex(sha), size, time.monotonic() + 15)
        cancelled = threading.Event()
        cancelled.set()
        with self.assertRaises(Refused):
            extract(
                f.source, bytes.fromhex(sha), size, time.monotonic() + 15, cancelled
            )

    def test_actual_child_cancellation_kills_reaps_and_closes_pipes(self):
        data = generate(MAX_PAGES).source
        size, sha = EXPECTED[MAX_PAGES]
        flag = threading.Event()
        children = []
        real = subprocess.Popen

        def spawn(*args, **kwargs):
            child = real(*args, **kwargs)
            children.append(child)
            flag.set()
            return child

        with (
            patch("pdf_text_one.inventory.subprocess.Popen", side_effect=spawn),
            self.assertRaises(Refused),
        ):
            extract(data, bytes.fromhex(sha), size, time.monotonic() + 15, flag)
        self.assertEqual(len(children), 1)
        child = children[0]
        self.assertIsNotNone(child.poll())
        self.assertTrue(child.stdout.closed and child.stdin.closed)

    def test_same_size_valid_structure_changed_sha_never_in_allowlist(self):
        f = generate(TWO_PAGES)
        changed = f.source.replace(b"MX17-0", b"MX99-0", 1)
        self.assertEqual(len(changed), len(f.source))
        digest = hashlib.sha256(changed).digest()
        self.assertNotEqual(digest.hex(), EXPECTED[TWO_PAGES][1])
        # Structural evaluator alone accepts the changed text, but sealed
        # extraction must reject a new source hash before any parser dispatch.
        pages, items = inspect_exact(
            changed, digest, len(changed), time.monotonic() + 15
        )
        self.assertEqual((pages, len(items)), (2, 2))
        with (
            patch("extract.projection.inspect_exact") as inner,
            self.assertRaises(Refused),
        ):
            extract(changed, digest, len(changed), time.monotonic() + 15)
        inner.assert_not_called()

    def test_exact_private_http_header_and_refusals(self):
        source = header()
        size, sha = EXPECTED[TWO_PAGES]
        self.assertEqual(parse_header(source, TOKEN), (size, bytes.fromhex(sha)))
        bad = (
            source.replace(b"POST", b"GET", 1),
            source.replace(b"m46-pdf-parser", b"external"),
            source.replace(TOKEN, b"B" * 43),
            source.replace(b"application/octet-stream", b"application/pdf"),
            source.replace(b"spec-processing-v1", b"other"),
            source.replace(b"967", b"0967"),
            source + b"\r\nTransfer-Encoding: chunked",
            source.replace(b"Accept: application/json", b"Content-Length: 967"),
            source.replace(b"Connection: close", b"Connection: keep-alive"),
        )
        for candidate in bad:
            with self.assertRaises(Refused):
                parse_header(candidate, TOKEN)

    def test_actual_private_socket_whole_response_and_no_partial_result(self):
        for name, expected in DIGESTS.items():
            f = generate(name)
            response = exchange(header(name) + b"\r\n\r\n" + f.source)
            head, sep, body = response.partition(b"\r\n\r\n")
            self.assertTrue(sep and head.startswith(b"HTTP/1.1 200 OK\r\n"))
            self.assertIn(b"Content-Length: " + str(len(body)).encode(), head)
            self.assertEqual((len(body), hashlib.sha256(body).hexdigest()), expected)
        source = generate(TWO_PAGES).source
        for raw, close in (
            (header() + b"\r\n\r\n" + source[:-1], True),
            (header() + b"\r\n\r\n" + source + b"X", False),
            (header() + b"\r\n\r\n" + b"x" * len(source), False),
        ):
            response = exchange(raw, close)
            self.assertEqual(
                response,
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )

    def test_default_off_no_other_credentials(self):
        with patch.dict(os.environ, SCOPE, clear=True):
            self.assertEqual(scope(), TOKEN)
        for key in (
            "M46_PDF_DB_DRY",
            "M46_PDF_POS_VERIFIER_DATABASE_URL",
            "DATABASE_URL",
            "PGHOSTADDR",
            "HTTP_PROXY",
            "AWS_ACCESS_KEY_ID",
            "GITHUB_TOKEN",
        ):
            with (
                patch.dict(os.environ, SCOPE | {key: "fake"}, clear=True),
                self.assertRaises(Refused),
            ):
                scope()
        with (
            patch.dict(
                os.environ,
                {k: v for k, v in SCOPE.items() if k != "M46_PDF_POSITIVE"},
                clear=True,
            ),
            self.assertRaises(Refused),
        ):
            scope()

    def test_actual_parser_parent_dumpability_protects_token(self):
        package = str(Path(__file__).resolve().parents[1])
        check = "import os; p=os.getppid();\ntry:\n with open(f'/proc/{p}/environ','rb'):pass\nexcept PermissionError:pass\nelse:raise SystemExit(1)\n"
        script = (
            "import subprocess,sys;sys.path.insert(0,"
            + repr(package)
            + ");from extract.server import seal_parent;seal_parent();subprocess.run([sys.executable,'-I','-B','-c',"
            + repr(check)
            + "],check=True,timeout=3,close_fds=True)"
        )
        subprocess.run(
            [sys.executable, "-I", "-B", "-c", script],
            check=True,
            timeout=5,
            env={"SYNTHETIC_PROOF_MARKER": "not-a-credential", "LANG": "C.UTF-8"},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


if __name__ == "__main__":
    unittest.main()
