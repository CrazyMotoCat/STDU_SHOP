"""Pure binding and actual sandbox checks; fabricated test records are NOT evidence."""

from __future__ import annotations

import dataclasses
import json
import os
import subprocess
import sys
import time
import unittest
from datetime import UTC, datetime
from threading import Event
from unittest.mock import patch

from pdf_text_one.frame import Refused
from pdf_text_one.inventory import inspect_exact
from pdf_text_one.observation import Observation, StreamObservation

from .__main__ import read_pipe, write_pipe
from .evidence import (
    LEASE_SCHEMA,
    MAX_INPUT,
    MAX_OUTPUT,
    POLICY,
    PROFILE,
    SCHEMA,
    canonical,
    parse_lease,
    run_observer,
    serialize_candidate,
)
from .fixtures import EXPECTED, MAX_PAGES, SHAPES, TWO_PAGES, digest, generate

AT = int(datetime(2026, 12, 29, 2, 5, tzinfo=UTC).timestamp() * 1000)
DATE = "2026-12-28T06:25:39.000Z"
FP = "df762a028d1107c9b256a5dc72e24c56e3777030ffb5f82fa624ebd6e0823442"
INSTANCE = "12345678-1234-1234-1234-123456789abc:7:8"
OPT_IN = {
    "NODE_ENV": "test",
    "APP_ENV": "development",
    "M46_PDF_EVALUATION": PROFILE,
    "M46_PDF_VERIFIER_ADAPTER": "synthetic-observation-only",
}


def metadata(fixture_id=TWO_PAGES, at=AT):
    size, sha = EXPECTED[fixture_id]
    return {
        "schema": LEASE_SCHEMA,
        "status": "LEASED",
        "fixture_id": fixture_id,
        "profile": PROFILE,
        "policy": POLICY,
        "job_id": "12345678-1234-4234-9234-123456789abb",
        "job_version": 2,
        "inquiry_id": "12345678-1234-4234-9234-123456789abc",
        "document_id": "12345678-1234-4234-9234-123456789abd",
        "lease_hash": "11" * 32,
        "lease_expires_ms": at + 240_000,
        "snapshot_ms": at,
        "source_sha256": sha,
        "source_size": size,
        "declared_mime": "application/pdf",
        "detected_mime": "application/pdf",
        "extension": ".pdf",
        "corpus_generation": 1,
        "health_epoch": 2,
        "health_observed_ms": at - 1000,
        "scanner_instance": INSTANCE,
        "scanner_engine": "ClamAV 1.4.7",
        "scanner_db_version": "28224",
        "scanner_db_date": DATE,
        "scanner_fingerprint": FP,
    }


def artificial_observation(meta, at=AT):
    # This function is exclusively a pure test double for the serializer:
    # no actual engine claim, output/fixture allowlist or external proof.
    fixture = generate(meta.fixture_id)
    members = tuple(
        StreamObservation(
            m.object_id,
            m.page,
            m.offset,
            len(m.raw),
            digest(m.raw),
            len(m.decoded),
            digest(m.decoded),
            "NO_DETECTION",
        )
        for m in fixture.members
    )
    return Observation(
        PROFILE,
        "ISOLATED_SIDECAR",
        len(fixture.source),
        digest(fixture.source),
        fixture.pages,
        "NO_DETECTION",
        members,
        "ClamAV 1.4.7",
        "28224",
        DATE,
        FP,
        INSTANCE,
        at + 1,
        at + 10,
    )


class Evidence(unittest.TestCase):
    def lease(self, fixture_id=TWO_PAGES):
        return parse_lease(canonical(metadata(fixture_id)), AT)

    def test_exact_fixtures_and_actual_sandbox(self):
        for name, (pages, streams) in SHAPES.items():
            f = generate(name)
            self.assertEqual((len(f.source), digest(f.source)), EXPECTED[name])
            observed_pages, inventory = inspect_exact(
                f.source,
                bytes.fromhex(digest(f.source)),
                len(f.source),
                time.monotonic() + 30,
            )
            self.assertEqual((observed_pages, len(inventory)), (pages, pages * streams))
            self.assertEqual(
                [
                    (
                        i.obj,
                        i.page,
                        i.start,
                        i.raw_length,
                        i.raw_digest.hex(),
                        i.decoded,
                    )
                    for i in inventory
                ],
                [
                    (
                        m.object_id,
                        m.page,
                        m.offset,
                        len(m.raw),
                        digest(m.raw),
                        m.decoded,
                    )
                    for m in f.members
                ],
            )
            self.assertTrue(any(x.raw != x.decoded for x in f.members))

    def test_fixture_unknown_and_mismatched_hash(self):
        with self.assertRaises(ValueError):
            generate("other")
        for changed in (
            {"fixture_id": "other"},
            {"source_sha256": "00" * 32},
            {"source_size": 1},
            {"fixture_id": MAX_PAGES},
            {"declared_mime": "text/csv"},
            {"extension": ".PDF"},
        ):
            with self.subTest(changed=changed), self.assertRaises(Refused):
                parse_lease(canonical(metadata() | changed), AT)

    def test_lease_denies_unknown_or_invalid_keys_and_types(self):
        for changed in (
            {"URL": "unknown"},
            {"storage_key": "unknown"},
            {"lease_token": "unknown"},
            {"schema": "other"},
            {"status": "PENDING"},
            {"job_version": True},
            {"job_version": 0},
            {"job_id": "not-uuid"},
            {"inquiry_id": None},
            {"corpus_generation": 0},
            {"health_epoch": 1.5},
            {"lease_hash": "ABC"},
            {"profile": "CSV-ASCII-1"},
        ):
            with self.subTest(changed=changed), self.assertRaises(Refused):
                parse_lease(canonical(metadata() | changed), AT)
        raw = canonical(metadata())
        for malformed in (raw[:-1], raw + b"{}"):
            with self.assertRaises(Refused):
                parse_lease(malformed, AT)
        with self.assertRaises(Refused):
            parse_lease(raw[:-1] + b',"job_version":2}', AT)
        with self.assertRaises(Refused):
            parse_lease(b" " * MAX_INPUT + raw, AT)
        with self.assertRaises(Refused):
            parse_lease(raw.replace(b"12345678", b"\xe2", 1), AT)

    def test_stale_lease_or_signature_health_refusals(self):
        for changed in (
            {"snapshot_ms": AT - 5001},
            {"snapshot_ms": AT + 1},
            {"lease_expires_ms": AT + 60_000},
            {"lease_expires_ms": AT + 240_001},
            {"health_observed_ms": AT - 10_001},
            {"health_observed_ms": AT + 1},
            {"scanner_instance": "fake"},
            {"scanner_db_date": "2026-12-27T00:00:00.000Z"},
            {"scanner_db_version": "28225"},
            {"scanner_fingerprint": "00" * 32},
        ):
            with self.subTest(changed=changed), self.assertRaises(Refused):
                parse_lease(canonical(metadata() | changed), AT)

    def test_canonical_full_manifest_and_digest(self):
        for fixture_id in SHAPES:
            meta = self.lease(fixture_id)
            source = artificial_observation(meta)
            out = serialize_candidate(meta, source, AT, AT + 11)
            self.assertEqual(out, serialize_candidate(meta, source, AT, AT + 11))
            self.assertGreater(len(out), 0)
            self.assertLessEqual(len(out), MAX_OUTPUT)
            parsed = json.loads(out)
            self.assertEqual(parsed["schema"], SCHEMA)
            self.assertEqual(parsed["authority"], "NONE")
            self.assertIs(parsed["requires_db_reread"], True)
            self.assertEqual(parsed["lease_snapshot"], dataclasses.asdict(meta))
            self.assertEqual(
                parsed["manifest"]["streams"],
                [dataclasses.asdict(i) for i in source.streams],
            )
            self.assertEqual(
                parsed["manifest_sha256"], digest(canonical(parsed["manifest"]))
            )
            body = parsed.pop("body_sha256")
            self.assertEqual(body, digest(canonical(parsed)))
            self.assertNotIn(b"QUANTITY", out)
            self.assertNotIn(b"storage_key", out)

    def test_actual_historical_native_observation_is_never_an_isolated_candidate(self):
        # Recorded genuine native component output from 2026-12-29 UTC, included
        # only to regression-test refusal. It was not a hosted/lease observation.
        prev = Observation(
            PROFILE,
            "NATIVE_SYNTHETIC_ONLY",
            963,
            "d70083862580f44703a15a53d500078acb4aba8e9bad22e3a09fdb7f844ac9c7",
            2,
            "NO_DETECTION",
            (
                StreamObservation(
                    5,
                    1,
                    355,
                    86,
                    "7a2cd38a0dc1091303ae558483d6818ae350e6a93f6a840568865644f182111c",
                    86,
                    "7a2cd38a0dc1091303ae558483d6818ae350e6a93f6a840568865644f182111c",
                    "NO_DETECTION",
                ),
                StreamObservation(
                    7,
                    2,
                    638,
                    84,
                    "fdebdcca31f21d50362fdc28633430658fdda5a4c4b4ee094036355d8c9b609b",
                    86,
                    "242f1c869377d6d81127896c79f54076abb4b5b6484fa67c01d91ce7079c9469",
                    "NO_DETECTION",
                ),
            ),
            "ClamAV 1.4.7",
            "28224",
            DATE,
            FP,
            None,
            None,
            None,
        )
        with self.assertRaisesRegex(Refused, "REAL_ISOLATED_OBSERVATION_REQUIRED"):
            serialize_candidate(self.lease(), prev, AT, AT + 11)

    def test_partial_or_fabricated_inventory_refused(self):
        meta = self.lease(MAX_PAGES)
        good = artificial_observation(meta)
        altered = [
            dataclasses.replace(good, streams=good.streams[:-1]),
            dataclasses.replace(good, streams=tuple(reversed(good.streams))),
            dataclasses.replace(good, pages=2),
            dataclasses.replace(good, original_reply="DETECTION"),
        ]
        for change in (
            {"raw_offset": 0},
            {"object_id": 42},
            {"page": 9},
            {"decoded_sha256": "00" * 32},
            {"decoded_size": 1},
            {"raw_sha256": "00" * 32},
            {"scanner_reply": "DETECTION"},
        ):
            altered.append(
                dataclasses.replace(
                    good,
                    streams=(
                        dataclasses.replace(good.streams[0], **change),
                        *good.streams[1:],
                    ),
                )
            )
        for bad in altered:
            with self.assertRaisesRegex(Refused, "INCOMPLETE_MANIFEST"):
                serialize_candidate(meta, bad, AT, AT + 11)

    def test_changed_scanner_and_expired_receipt_refused(self):
        meta = self.lease()
        good = artificial_observation(meta)
        for changes in (
            {"instance": INSTANCE + ":1"},
            {"fingerprint": "00" * 32},
            {"db_version": "28225"},
            {"probe_before_ms": AT - 1},
            {"probe_after_ms": AT + 12},
            {"probe_after_ms": AT + 1},
            {"probe_before_ms": None},
        ):
            with self.assertRaisesRegex(Refused, "STALE_OR_CHANGED_SCANNER"):
                serialize_candidate(
                    meta, dataclasses.replace(good, **changes), AT, AT + 11
                )
        with self.assertRaisesRegex(Refused, "STALE_OR_CHANGED_SCANNER"):
            serialize_candidate(meta, good, AT, AT + 7000)
        with self.assertRaisesRegex(Refused, "LEASE_DEADLINE"):
            serialize_candidate(meta, good, AT, AT + 180_000)

    def test_default_off_and_bad_input_never_calls_scanner(self):
        with (
            patch.dict(os.environ, {}, clear=True),
            patch("verifier.evidence.observe_isolated") as scanner,
        ):
            with self.assertRaisesRegex(Refused, "ISOLATED_PROFILE_REQUIRED"):
                run_observer(b"")
            scanner.assert_not_called()
        with (
            patch.dict(os.environ, OPT_IN, clear=True),
            patch("verifier.evidence.observe_isolated") as scanner,
        ):
            with self.assertRaises(Refused):
                run_observer(b"{}")
            scanner.assert_not_called()

    def test_bounded_pipe_io_and_cli_default_off(self):
        rd, wr = os.pipe()
        try:
            os.write(wr, b"abc")
            os.close(wr)
            wr = None
            self.assertEqual(read_pipe(rd, time.monotonic() + 1), b"abc")
        finally:
            os.close(rd)
            if wr is not None:
                os.close(wr)
        rd, wr = os.pipe()
        try:
            with self.assertRaisesRegex(Refused, "LEASE_INPUT_TIMEOUT"):
                read_pipe(rd, time.monotonic() + 0.02)
            cancelled = Event()
            cancelled.set()
            with self.assertRaisesRegex(Refused, "CANCELLED"):
                read_pipe(rd, time.monotonic() + 1, cancelled)
            with self.assertRaisesRegex(Refused, "CANCELLED"):
                write_pipe(wr, b"candidate\n", time.monotonic() + 1, cancelled)
            write_pipe(wr, b"candidate\n", time.monotonic() + 1)
            self.assertEqual(os.read(rd, 20), b"candidate\n")
        finally:
            os.close(rd)
            os.close(wr)
        env = {"PYTHONPATH": os.environ["PYTHONPATH"], "PYTHONDONTWRITEBYTECODE": "1"}
        p = subprocess.run(
            [sys.executable, "-B", "-m", "verifier"],
            input=b"{}",
            capture_output=True,
            env=env,
            timeout=4,
            check=False,
        )
        self.assertEqual(
            (p.returncode, p.stdout, p.stderr), (1, b"", b"ISOLATED_PROFILE_REQUIRED\n")
        )


if __name__ == "__main__":
    unittest.main()
