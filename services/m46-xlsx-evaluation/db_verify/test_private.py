"""Networkless exact-seal, canonical metadata, transport and scope controls."""

from __future__ import annotations

import json
import os
import subprocess
import time
import unittest
import uuid
from datetime import UTC, datetime
from threading import Event
from unittest.mock import patch

from bounded import Refused as BoundsRefused
from pdf_text_one.frame import Refused as ProtocolRefused

from db_verify import codec, parent, transport
from db_verify.controlled_vectors import verifier_candidate
from db_verify.oracle import all_seeds, canonical, seed, sha


def snapshot(recipe):
    now = codec.now_ms()
    r = seed(recipe)
    date = datetime.fromtimestamp((now - 3600000) / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    inst = "12345678-1234-1234-1234-123456789abc:7:8"
    unique = lambda: str(uuid.uuid4())  # noqa: E731
    return {
        "schema": codec.SNAPSHOT_SCHEMA,
        "status": "LEASED",
        "fixture_id": recipe,
        "profile": codec.PROFILE,
        "policy": "spec-processing-v1",
        "job_id": unique(),
        "job_version": 2,
        "inquiry_id": unique(),
        "document_id": unique(),
        "lease_hash": "a" * 64,
        "lease_expires_ms": now + 239000,
        "snapshot_ms": now - 30,
        "source_sha256": r["originalSha256"],
        "source_size": r["originalSize"],
        "declared_mime": codec.MIME,
        "detected_mime": codec.MIME,
        "extension": ".xlsx",
        "corpus_generation": 2,
        "health_epoch": 1,
        "health_observed_ms": now - 50,
        "scanner_instance": inst,
        "scanner_engine": "ClamAV 1.4.7",
        "scanner_db_version": "28224",
        "scanner_db_date": date,
        "scanner_fingerprint": sha(canonical(["ClamAV 1.4.7", "28224", date])),
        "installation_run": unique(),
        "mode": "CONTROLLED",
        "claim_request": unique(),
        "upload_intent_id": unique(),
        "claimed_ms": now - 1000,
        "deadline_ms": now + 179000,
        "negative_generation": 2,
        "manifest_sha256": r["manifestSha256"],
        "projection_sha256": r["projectionSha256"],
        "occurrence_inventory_sha256": r["occurrenceInventorySha256"],
    }


def candidate(s):
    snap = canonical(s)
    begin = s["snapshot_ms"] + 1
    at = begin + 8
    raw = verifier_candidate(snap, s, begin, at, begin + 1, at - 1)
    return snap, raw, codec.now_ms()


def edit(raw, mutator):
    obj = json.loads(raw)
    obj.pop("bodySha256")
    mutator(obj)
    return canonical({**obj, "bodySha256": sha(canonical(obj))})


class PrivateEvidence(unittest.TestCase):
    def test_exact_oracle_20_members_96_distinct_occurrences(self):
        data = all_seeds()
        self.assertEqual(len(data), 3)
        self.assertEqual(sum(len(s["members"]) for s in data), 20)
        self.assertEqual(sum(len(s["occurrences"]) for s in data), 96)
        for r in data:
            self.assertEqual(len({(o["sheetId"], o["cellStart"]) for o in r["occurrences"]}), 32)
            self.assertFalse(any("value" in row or "raw" in row for row in r["occurrences"]))
        with self.assertRaises(ValueError):
            seed("unknown")

    def test_real_pinned_dual_models_and_source_oracle(self):
        # Real parser children, no fixture mutation, no DB/network connection.
        from literal_observe import _streams, _whole_source

        for r in all_seeds():
            source, m, members, occ = _whole_source(r["fixtureId"], time.monotonic() + 30, Event())
            self.assertEqual(sha(source), r["originalSha256"])
            self.assertEqual(sha(canonical(m)), r["manifestSha256"])
            self.assertEqual(m["members"], r["members"])
            self.assertEqual(occ, r["occurrences"])
            material, total = _streams(r["fixtureId"], m, members, occ)
            self.assertEqual(len(material), 32)
            self.assertEqual(total, r["literalBytes"])

    def test_all_three_closed_candidate_shapes(self):
        for r in all_seeds():
            s = snapshot(r["fixtureId"])
            snap, raw, now = candidate(s)
            self.assertEqual(
                codec.parse_snapshot(snap, now, s["installation_run"], "CONTROLLED"), s
            )
            self.assertEqual(codec.validate_output(raw, snap, s, now), raw.decode())

    def test_snapshot_mode_run_deadline_and_seal_refused(self):
        s = snapshot("e2e07-store")
        for key, bad in (
            ("mode", "GENUINE"),
            ("job_version", True),
            ("deadline_ms", s["deadline_ms"] + 1),
            ("lease_expires_ms", s["lease_expires_ms"] + 1),
            ("source_size", 4074),
            ("scanner_fingerprint", "0" * 64),
            ("installation_run", str(uuid.uuid4())),
            ("health_observed_ms", s["snapshot_ms"] - 10000),
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                codec.parse_snapshot(
                    canonical({**s, key: bad}), codec.now_ms(), s["installation_run"], "CONTROLLED"
                )
        with self.assertRaises(ValueError):
            codec.parse_snapshot(
                canonical(s), s["deadline_ms"], s["installation_run"], "CONTROLLED"
            )

    def test_canonical_depth_and_exact_integer_types(self):
        for b in (
            b'{"a":1,"a":1}',
            b'{"a":1.0}',
            b'{"a":9007199254740992}',
            b'{"a":-1}',
            b'{"a":NaN}',
            b'{"a":1}\n',
            b'{"a": 1}',
            b'{"a":' + b"[" * 16 + b"0" + b"]" * 16 + b"}",
        ):
            with self.subTest(value=b), self.assertRaises(ValueError):
                codec.decode(b, 4096)
        self.assertEqual(codec.decode(b'{"a":0,"b":false}', 4096), {"a": 0, "b": False})

    def test_order_and_physical_range_and_deadline_not_substitutable(self):
        s = snapshot("av-control")
        snap, raw, now = candidate(s)
        edits = [
            lambda d: d["document"]["members"].reverse(),
            lambda d: d["document"]["members"].pop(),
            lambda d: d["document"]["occurrences"].append(d["document"]["occurrences"][0]),
            lambda d: d["document"]["occurrences"][0].update(tokenStart=1),
            lambda d: d["document"]["occurrences"][-1].update(
                scannerReply="NO_DETECTION", signature=None
            ),
            lambda d: d["document"]["occurrences"][1].update(
                signature="other", scannerReply="DETECTION"
            ),
            lambda d: d["document"].update(terminalEof=False),
            lambda d: d["document"].update(originalStreamId=True),
            lambda d: d["document"].update(probeAfterMs=now + 1),
            lambda d: d["calibration"].update(streamId=42),
            lambda d: d["snapshot"].update(mode="GENUINE"),
            lambda d: d.update(endedAtMs=s["deadline_ms"]),
        ]
        for mutator in edits:
            with self.assertRaises(ValueError):
                codec.validate_output(edit(raw, mutator), snap, s, now)

    def test_fixed_private_dns_compare_no_endpoint_override(self):
        cancelled = Event()
        for returned in (
            b"172.30.46.10\n",
            b"127.0.0.1\n",
            b"8.8.8.8\n",
            b"172.30.46.11\n",
            b"::1\n",
            b"",
            b"172.30.46.10\n172.30.46.11\n",
        ):
            with (
                patch.dict(os.environ, {"M46_XLSX_SCANNER_IPV4": "172.30.46.10"}, clear=True),
                patch.object(
                    subprocess,
                    "run",
                    return_value=subprocess.CompletedProcess([], 0, stdout=returned),
                ) as command,
            ):
                if returned == b"172.30.46.10\n":
                    self.assertEqual(
                        transport.fixed_address(time.monotonic() + 1, cancelled), "172.30.46.10"
                    )
                else:
                    with self.assertRaises(ValueError):
                        transport.fixed_address(time.monotonic() + 1, cancelled)
                self.assertIn("m46-clamd", command.call_args.args[0][-1])
                self.assertNotIn("172.30.46.10", command.call_args.args[0][-1])
        cancelled.set()
        with (
            patch.dict(os.environ, {"M46_XLSX_SCANNER_IPV4": "172.30.46.10"}, clear=True),
            self.assertRaises(BoundsRefused),
        ):
            transport.fixed_address(time.monotonic(), cancelled)

        # Actual closed HTTP resource codec used by the private transport. Each
        # variation is independently rejected before any observation proceeds.
        baseline = {
            "instance": "12345678-1234-1234-1234-123456789abc:7:8",
            "measuredAt": codec.now_ms() - 1,
            "oom": 0,
            "oomKill": 0,
            "ready": True,
            "scratchAvailableBytes": 384 * 1024**2,
        }

        def response(value):
            body = canonical(value)
            return (
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                + str(len(body)).encode("ascii")
                + b"\r\n\r\n"
                + body
            )

        self.assertEqual(
            transport._read_resource(response(baseline), baseline["measuredAt"]),
            (baseline["instance"], baseline["measuredAt"]),
        )
        for k, bad in (
            ("ready", False),
            ("oom", 1),
            ("oomKill", 1),
            ("scratchAvailableBytes", 384 * 1024**2 - 1),
            ("scratchAvailableBytes", 512 * 1024**2 + 1),
            ("measuredAt", codec.now_ms() - 6000),
            ("measuredAt", codec.now_ms() + 60000),
            ("oom", False),
            ("instance", "different"),
        ):
            with self.subTest(resource=k), self.assertRaises(ProtocolRefused):
                transport._read_resource(response({**baseline, k: bad}), baseline["measuredAt"])

    def test_scope_refuses_other_role_legacy_proxy_and_controlled_mode(self):
        env = {
            "APP_ENV": "development",
            "NODE_ENV": "test",
            "M46_ISOLATED_SCAN": "v1",
            "M46_XLSX_DB_DRY": "synthetic-observation-only",
            parent.RUN_ENV: str(uuid.uuid4()),
        }
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(parent.scope(), env[parent.RUN_ENV])
        for key in (
            "PGHOSTADDR",
            "http_proxy",
            "M46_PDF_DB_DRY",
            "M46_XLSX_RAW_DATABASE_URL",
            "M46_XLSX_PROOF_OWNER_URL",
            "M46_XLSX_DB_CONTRACT_TEST",
            "STAFF_DATABASE_URL",
        ):
            with (
                patch.dict(os.environ, {**env, key: "controlled-db-only"}, clear=True),
                self.assertRaises(ValueError),
            ):
                parent.scope()


if __name__ == "__main__":
    unittest.main()
