"""Offline-only host boundary controls. No Docker, DB, scanner or real source IO."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "xlsx_db_owned_policy", ROOT / "scripts/m46-xlsx-db-owned-run.py"
)
assert SPEC is not None and SPEC.loader is not None
host = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)


class HostBoundary(unittest.TestCase):
    def test_exact_oracle_3_20_96_no_literal_values(self):
        value = object.__new__(host.XlsxTrial).expected_fixtures()
        self.assertEqual([x["fixtureId"] for x in value], list(host.CASES))
        self.assertEqual(sum(len(x["members"]) for x in value), 20)
        self.assertEqual(sum(len(x["occurrences"]) for x in value), 96)
        self.assertEqual([x["literalBytes"] for x in value], [183, 183, 239])
        encoded = host.canonical(value)
        self.assertNotIn(host.oracle.dry.AV_CONTROL.encode("ascii"), encoded)
        self.assertNotIn(b'"raw":', encoded)
        self.assertNotIn(b'"value":', encoded)
        self.assertNotIn(b'"storage_key":', encoded)

    def test_bounded_raw_stdout_before_decode(self):
        for size in (64, 65):
            with subprocess.Popen(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    "-c",
                    "import sys; sys.stdout.buffer.write(b' '*int(sys.argv[1]))",
                    str(size),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            ) as child:
                if size == 64:
                    self.assertEqual(host._read_output(child, time.monotonic() + 3, 64), b" " * 64)
                else:
                    with self.assertRaises(host.Error):
                        host._read_output(child, time.monotonic() + 3, 64)

    def test_marker_read_cannot_swallow_following_receipt(self):
        with subprocess.Popen(
            [sys.executable, "-I", "-B", "-c", "print('CLAIMED'); print('RECORDED'); print('{}')"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as child:
            stop = time.monotonic() + 3
            self.assertEqual(
                host._read_output(child, stop, 64, marker=b"RECORDED\n"), b"CLAIMED\nRECORDED\n"
            )
            self.assertEqual(host._read_output(child, stop, 64), b"{}\n")

    def test_closed_parser_and_expired_deadline(self):
        with self.assertRaises(host.Error):
            host._remaining(time.monotonic())
        for body in ('{"x":1,"x":1}', '{"x":1.0}', '{"x":NaN}'):
            with self.assertRaises((ValueError, host.Error)):
                host.parse(body)

    def test_real_readback_refuses_late_ambiguous_and_missing_commit(self):
        # Exercise the actual host readback method with bounded response doubles,
        # not a mock of the guard itself. None of these is a genuine SQL receipt.
        t = object.__new__(host.XlsxTrial)
        t.installation_run = str(uuid.uuid4())
        t.ledger = {"databaseProof": False, "receipts": [], "ownerReadback": []}
        fixture = t.expected_fixtures()[0]
        identity = {k: str(uuid.uuid4()) for k in ("documentId", "jobId", "intentId", "inquiryId")}
        receipt = dict.fromkeys(host.RECEIPT_KEYS, None)
        bound = {"claimed_ms": 1000, "deadline_ms": 181000, "now_ms": 1200}
        receipt.update(claimed_ms=1000, deadline_ms=181000, closed_at_ms=180999)
        row = {"receipt": receipt, "raw": {}, "verifier": {}, "facts": True, "observed_ms": 181000}
        # At exact equality, the final locked statement may have completed
        # earlier but committed readback does not meet the absolute deadline.
        with self.subTest(case="late"):
            t.owner_query = lambda *_a, **_k: json.dumps(row)
            with self.assertRaisesRegex(host.Error, "committed readback missed"):
                t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)
        # Committed DB readback never proves success after host monotonic expiry,
        # even if a cached/delayed response claimed an earlier DB timestamp.
        with self.subTest(case="host deadline"):
            row["observed_ms"] = 180999
            with self.assertRaises((host.Error, ValueError)):
                t.readback(fixture, identity, receipt, time.monotonic() - 1, bound)
        for response in ("", "null", "[]", "{}"):
            with self.subTest(case="missing", response=response):
                t.owner_query = lambda *_a, response=response, **_k: response
                with self.assertRaises((host.Error, ValueError, TypeError, KeyError)):
                    t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)

        def ambiguous(*_a, **_k):
            raise subprocess.TimeoutExpired("synthetic-owner-readback", 1)

        with self.subTest(case="ambiguous"):
            t.owner_query = ambiguous
            with self.assertRaises(subprocess.TimeoutExpired):
                t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)
        self.assertEqual(t.ledger, {"databaseProof": False, "receipts": [], "ownerReadback": []})

    def test_role_acl_psql_supplies_four_fixed_server_caps_per_tcp_login(self):
        t = object.__new__(host.XlsxTrial)
        t.installation_run = str(uuid.uuid4())
        t.mode = "genuine"
        t.env = {password: "synthetic-test-secret" for _, password in host.DRY_ROLES.values()}
        t.ledger = {"roleAcl": {}}
        t.service = lambda service: "exact-owned-db"
        t.save = lambda: None
        t.observed = lambda note: None
        with patch.object(host.base, "run", return_value="t") as run:
            t.login_acl()
        self.assertEqual(run.call_count, 3)
        for args_call, (kind, (role, password)) in zip(
            run.call_args_list, host.DRY_ROLES.items(), strict=True
        ):
            argv = args_call.args[0]
            options = [argv[i + 1] for i, value in enumerate(argv) if value == "-e"]
            self.assertEqual(
                options,
                [
                    "PGPASSWORD=" + t.env[password],
                    "PGCONNECT_TIMEOUT=3",
                    "PGOPTIONS=-c lock_timeout=1500 -c statement_timeout=3500 "
                    "-c transaction_timeout=5000 -c idle_in_transaction_session_timeout=1000",
                ],
            )
            self.assertEqual(argv[argv.index("-h") + 1], "127.0.0.1")
            self.assertEqual(argv[argv.index("-U") + 1], role)
            self.assertIn("m46.xlsx_dry_identity()", args_call.kwargs["data"])
            self.assertIs(t.ledger["roleAcl"][kind], True)


if __name__ == "__main__":
    unittest.main()
