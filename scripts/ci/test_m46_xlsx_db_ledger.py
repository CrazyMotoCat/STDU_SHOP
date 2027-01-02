"""Synthetic protocol fixtures for the host XLSX DB dry ledger decoder only.

No test in this file claims a database, scanner, or hosted result.
"""

from __future__ import annotations

import ast
import copy
import importlib.util
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import UTC, datetime
from pathlib import Path
from uuid import NAMESPACE_OID, UUID, uuid5

CHECKER = Path(__file__).resolve().parents[1] / "m46-xlsx-db-ledger-check.py"
spec = importlib.util.spec_from_file_location("xlsx_db_policy", CHECKER)
assert spec and spec.loader
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

COMMIT = "e" * 40
RUN = "1" * 32
PROJECT = "stdu-m46-" + RUN
SIG = "Eicar-Test-Signature"


def SHA(value):
    return m.sha(value.encode("ascii"))


def STAMP(ms):
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


NOW = int(time.time() // 1) * 1000
START = NOW - 44_000
FINISH = NOW - 1_000


def receipt_payload(recipe, index):
    src = m.dry.build_fixture(recipe)
    parts = m.dry.expected_parts(recipe)
    manifest = m.dry.expected_manifest(recipe)
    expected_occurrences = m.literal.source_occurrences(recipe, manifest, parts)
    control = recipe == "av-control"
    claimed = START + 1_000 + 10_000 * index
    before, after = claimed + 500, claimed + 1600
    epoch = {
        "engine": "ClamAV 1.4.7",
        "dbVersion": "28225",
        "dbDate": datetime.fromtimestamp((START - 1000) / 1000, UTC).strftime(
            "%Y-%m-%dT%H:%M:%S.000Z"
        ),
    }
    epoch["fingerprint"] = m.sha(
        m.canonical([epoch["engine"], epoch["dbVersion"], epoch["dbDate"]])
    )
    instance = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:1:100"
    members = [
        {**ref, "streamId": i + 4, "scannerReply": "NO_DETECTION", "signature": None}
        for i, ref in enumerate(manifest["members"])
    ]
    occurrences = []
    for i, ref in enumerate(expected_occurrences):
        detected = control and ref["ordinal"] == 32
        occurrences.append(
            {
                **ref,
                "streamId": len(members) + 4 + i,
                "scannerReply": "DETECTION" if detected else "NO_DETECTION",
                "signature": SIG if detected else None,
            }
        )
    calibration = (
        {
            "size": 68,
            "sha256": m.dry.CALIBRATION,
            "streamId": 43,
            "reply": "DETECTION",
            "signature": SIG,
            "sessionRecipe": recipe,
        }
        if control
        else None
    )
    document = {
        "recipe": recipe,
        "originalSize": len(src),
        "originalSha256": m.sha(src),
        "originalReply": "NO_DETECTION",
        "originalSignature": None,
        "originalStreamId": 3,
        "manifestSha256": m.sha(m.canonical(manifest)),
        "projectionSha256": m.sha(m.canonical(manifest["sheets"])),
        "occurrenceInventorySha256": m.sha(m.canonical(expected_occurrences)),
        "members": members,
        "occurrences": occurrences,
        "literalBytes": sum(ref["literalSize"] for ref in expected_occurrences),
        "endVersionId": len(members) + 36 + int(control),
        "epoch": epoch,
        "instance": instance,
        "probeBeforeMs": before,
        "probeAfterMs": after,
        "elapsedMs": 1100,
        "outcome": "REFUSED_LITERAL_DETECTION" if control else "OBSERVED_NO_DETECTION",
        "pingId": 1,
        "startVersionId": 2,
        "terminalEof": True,
    }
    receipt = {
        "schema": m.SCHEMA,
        "authority": "NONE",
        "profile": m.PROFILE,
        "policy": m.POLICY,
        "positiveAdmission": False,
        "databaseProof": True,
        "genuineScannerEvidence": True,
        "outcome": "REFUSED_LITERAL_DETECTION_DRY_ONLY"
        if control
        else "OBSERVED_NO_DETECTION_DRY_ONLY",
        "installation_run": str(UUID(hex=RUN)),
        "mode": "GENUINE",
        **{key: str(uuid5(NAMESPACE_OID, recipe + key)) for key in m.RECEIPT_UUIDS},
        "fixture_id": recipe,
        "source_sha256": m.sha(src),
        "source_size": len(src),
        "source_mime": m.MIME,
        "raw_body_sha256": SHA(recipe + "raw"),
        "verifier_body_sha256": SHA(recipe + "verifier"),
        "snapshot_sha256": SHA(recipe + "snapshot"),
        "manifest_sha256": document["manifestSha256"],
        "projection_sha256": document["projectionSha256"],
        "occurrence_inventory_sha256": document["occurrenceInventorySha256"],
        "negative_generation": 2,
        "corpus_generation": 2,
        "health_epoch": 1,
        "scanner_instance": instance,
        "scanner_engine": epoch["engine"],
        "scanner_db_version": epoch["dbVersion"],
        "scanner_db_date": epoch["dbDate"],
        "scanner_fingerprint": epoch["fingerprint"],
        "old_job_version": 1,
        "completed_job_version": 2,
        "current_job_version": 3,
        "job_status": "STOPPED",
        "source_state": "SCAN_ERROR",
        "claimed_ms": claimed,
        "lease_expires_ms": claimed + 240_000,
        "deadline_ms": claimed + 180_000,
        "closed_at_ms": claimed + 2000,
        "raw_reply": "NO_DETECTION",
        "raw_signature": None,
        "raw_stream_id": 3,
        "document": document,
        "calibration": calibration,
    }
    receipt["receipt_sha256"] = m.sha(m.canonical(receipt))
    readback = {
        "fixture_id": recipe,
        "observed_ms": claimed + 2200,
        **{
            k: receipt[k]
            for k in (
                "receipt_sha256",
                "raw_body_sha256",
                "verifier_body_sha256",
                "snapshot_sha256",
            )
        },
        **{key: True for key in m.READBACK_FLAGS},
    }
    return receipt, readback


def ledger(mode="genuine"):
    mode_name, result, evidence = m.MODES[mode]
    genuine = mode == "genuine"
    images = {
        PROJECT + "-" + role + ":trial": "sha256:" + SHA("owned" + role)
        for role in m.OWNED_IMAGES[mode]
    }
    shared_images = {ref: m.PINNED_SHARED_IMAGES[ref] for ref in m.SHARED_IMAGES[mode]}
    containers = {
        service: {
            "id": SHA("container" + service),
            "image_id": shared_images[role]
            if role in shared_images
            else images[PROJECT + "-" + role + ":trial"],
        }
        for service, role in m.SERVICE_IMAGE_ROLES[mode].items()
    }
    networks = {network: SHA("network" + network) for network in m.NETWORKS[mode]}
    receipts, readbacks = [], []
    if genuine:
        for index, recipe in enumerate(m.dry.RECIPES):
            receipt, readback = receipt_payload(recipe, index)
            receipts.append(receipt)
            readbacks.append(readback)
    return {
        "task": "M4.6",
        "run": RUN,
        "project": PROJECT,
        "source_commit": COMMIT,
        "context": "isolated-client",
        "endpoint": "unix:///var/run/docker.sock",
        "daemon": "fixed-test-daemon",
        "started": STAMP(START),
        "finished": STAMP(FINISH),
        "containers": containers,
        "images": images,
        "sharedImages": shared_images,
        "networks": networks,
        "volumes": [],
        "residual": [],
        "cleanup": "CONFIRMED",
        "observations": m.observations(mode),
        "retained": "shared base images/build cache; signature-only scratch bind left to disposable VM; ledger retained (no original files)",
        "creation_intents": [
            {"kind": "build", "identity": tag, "at": STAMP(START)} for tag in sorted(images)
        ]
        + [
            {"kind": "pull-shared-image", "identity": ref, "at": STAMP(START)}
            for ref in sorted(shared_images)
        ]
        + [
            {
                "kind": "compose-create",
                "at": STAMP(START),
                "identity": {
                    "services": sorted(containers),
                    "networks": sorted(networks),
                    "volumes": [],
                },
            }
        ],
        "mode": mode,
        "authority": "NONE",
        "profile": m.PROFILE,
        "positiveAdmission": False,
        "databaseProof": genuine,
        "installation": {
            "installation_run": str(UUID(hex=RUN)),
            "mode": mode_name,
            "profile": m.PROFILE,
            "schema": m.INSTALL_SCHEMA,
        },
        "evidence": evidence,
        "result": result,
        "documents": 3 if genuine else 0,
        "decoded_members": 20 if genuine else 0,
        "occurrences": 96 if genuine else 0,
        "receipts": receipts,
        "ownerReadback": readbacks,
        "roleAcl": {"raw": True, "verifier": True, "monitor": True},
        "baselineVerified": True,
        "controlChecks": {}
        if genuine
        else {
            "mode": "CONTROLLED",
            "genuineScannerEvidence": False,
            "installation_run": str(UUID(hex=RUN)),
            "checks": {key: True for key in m.CONTROL_CHECKS},
        },
    }


def rehash(row, index):
    receipt = row["receipts"][index]
    receipt["receipt_sha256"] = m.sha(
        m.canonical({k: v for k, v in receipt.items() if k != "receipt_sha256"})
    )
    row["ownerReadback"][index]["receipt_sha256"] = receipt["receipt_sha256"]


class DecoderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.directory = self.root / (PROJECT + "-test")
        self.directory.mkdir(mode=0o700)
        (self.directory / "signatures").mkdir()
        self.path = self.directory / "ledger.json"
        self.addCleanup(self.temp.cleanup)

    def verify(self, record, mode="genuine", commit=COMMIT):
        self.path.write_bytes(m.canonical(record))
        return m.validate(self.root, mode, commit, now_ms=NOW)

    def test_actual_probe_names_match_independently_pinned_control_contract(self):
        probe = CHECKER.parents[1] / "services/m46-xlsx-evaluation/db_verify/contract_probe.py"
        tree = ast.parse(probe.read_text(encoding="utf-8"))
        assignments = [
            node
            for node in tree.body
            if isinstance(node, ast.Assign)
            and any(
                isinstance(target, ast.Name) and target.id == "CHECKS" for target in node.targets
            )
        ]
        self.assertEqual(len(assignments), 1)
        value = assignments[0].value
        # The producer's fixed declaration is a string split into a frozenset;
        # no executable probe code is imported to derive acceptance criteria.
        self.assertIsInstance(value, ast.Call)
        self.assertEqual(value.func.id, "frozenset")
        self.assertEqual(len(value.args), 1)
        self.assertEqual(value.args[0].func.attr, "split")
        actual = ast.literal_eval(value.args[0].func.value).split()
        self.assertEqual(len(actual), len(set(actual)))
        self.assertEqual(set(actual), m.CONTROL_CHECKS)

    def test_exact_mode_specific_synthetic_decoder_vectors(self):
        good = self.verify(ledger())
        self.assertEqual(good["documents"], 3)
        self.assertEqual(good["decoded_members"], 20)
        self.assertEqual(good["occurrences"], 96)
        self.assertEqual(good["receipts"][2]["mapped_control_stream"], 42)
        self.assertEqual(good["receipts"][2]["calibration_stream"], 43)
        self.assertIs(good["positiveAdmission"], False)
        controlled = self.verify(ledger("controlled"), "controlled")
        self.assertEqual(controlled["controlled_checks"], len(m.CONTROL_CHECKS))
        self.assertIs(controlled["databaseProof"], False)
        self.assertEqual(controlled["documents"], 0)

    def test_exact_json_schema_and_aggregate_flags(self):
        for mutate in (
            lambda v: v.update(positiveAdmission=True),
            lambda v: v.update(positiveAdmission=0),
            lambda v: v.update(databaseProof=1),
            lambda v: v.update(authority="CLEAN"),
            lambda v: v.update(baselineVerified=False),
            lambda v: v["roleAcl"].update(raw=1),
            lambda v: v["roleAcl"].update(extra=True),
            lambda v: v.update(cleanup="BLOCKED"),
            lambda v: v.update(residual=["leftover"]),
            lambda v: v.update(volumes=["leftover"]),
            lambda v: v.update(documents=True),
            lambda v: v.update(decoded_members=19),
            lambda v: v.update(occurrences=95),
            lambda v: v.update(secret="DO_NOT_PRINT"),
            lambda v: v["observations"].append("DO_NOT_PRINT"),
            lambda v: v["observations"].reverse(),
            lambda v: v.update(started=STAMP(START - 9999999), finished=STAMP(FINISH - 9999999)),
            lambda v: v.update(finished=STAMP(NOW + 1000)),
            lambda v: v["installation"].update(mode="CONTROLLED"),
            lambda v: v["installation"].update(installation_run=str(uuid5(NAMESPACE_OID, "other"))),
            lambda v: v.update(project="foreign"),
            lambda v: v.update(context="default"),
            lambda v: v["receipts"].pop(),
            lambda v: v["receipts"].reverse(),
            lambda v: v["ownerReadback"].pop(),
        ):
            row = ledger()
            mutate(row)
            with self.assertRaises((ValueError, KeyError, TypeError)):
                self.verify(row)
        with self.assertRaises(ValueError):
            self.verify(ledger(), commit="f" * 40)

    def test_full_receipt_hash_position_stream_and_deadline_controls(self):
        for index, mutate in (
            (0, lambda v: v.update(genuineScannerEvidence=False)),
            (0, lambda v: v.update(databaseProof=False)),
            (0, lambda v: v.update(mode="CONTROLLED")),
            (0, lambda v: v.update(current_job_version=2)),
            (0, lambda v: v.update(corpus_generation=3)),
            (0, lambda v: v.update(source_mime="text/plain")),
            (0, lambda v: v.update(job_id=v["document_id"])),
            (0, lambda v: v.update(closed_at_ms=v["deadline_ms"])),
            (0, lambda v: v.update(deadline_ms=v["deadline_ms"] + 1)),
            (0, lambda v: v.update(lease_expires_ms=v["lease_expires_ms"] + 1)),
            (1, lambda v: v.update(health_epoch=2)),
            (1, lambda v: v["document"].update(terminalEof=False)),
            (1, lambda v: v["document"].update(endVersionId=42)),
            (
                1,
                lambda v: v["document"]["members"][2].update(
                    localOffset=v["document"]["members"][2]["localOffset"] + 1
                ),
            ),
            (1, lambda v: v["document"]["members"][0].update(streamId=5)),
            (
                1,
                lambda v: v["document"]["members"][1].update(
                    signature="UNKNOWN", scannerReply="DETECTION"
                ),
            ),
            (
                1,
                lambda v: v["document"]["occurrences"][0].update(
                    cellStart=v["document"]["occurrences"][0]["cellStart"] + 1
                ),
            ),
            (1, lambda v: v["document"]["occurrences"].reverse()),
            (
                2,
                lambda v: v["document"]["occurrences"][-1].update(
                    scannerReply="NO_DETECTION", signature=None
                ),
            ),
            (2, lambda v: v["document"]["occurrences"][-1].update(streamId=43)),
            (2, lambda v: v["calibration"].update(streamId=42)),
            (
                2,
                lambda v: v["calibration"].update(reply="NO_DETECTION", signature=None),
            ),
            (
                2,
                lambda v: v["document"]["occurrences"][-2].update(
                    scannerReply="DETECTION", signature=SIG
                ),
            ),
            (2, lambda v: v.update(raw_signature=SIG, raw_reply="DETECTION")),
            (2, lambda v: v["document"]["occurrences"][-1].update(raw="DO_NOT_PRINT")),
        ):
            row = ledger()
            mutate(row["receipts"][index])
            rehash(row, index)  # attacker changing an envelope hash cannot satisfy actual evidence
            with self.assertRaises((ValueError, KeyError, TypeError)):
                self.verify(row)
        for mutate in (
            lambda v: v["ownerReadback"][0].update(observed_ms=v["receipts"][0]["deadline_ms"]),
            lambda v: v["ownerReadback"][0].update(
                observed_ms=v["receipts"][0]["closed_at_ms"] - 1
            ),
            lambda v: v["ownerReadback"][0].update(observed_before_deadline=False),
            lambda v: v["ownerReadback"][0].update(staff_denied=False),
            lambda v: v["ownerReadback"][0].update(guest_denied=1),
            lambda v: v["ownerReadback"][0].update(job_audit_exact=False),
            lambda v: v["ownerReadback"][1].update(
                raw_body_sha256=v["ownerReadback"][0]["raw_body_sha256"]
            ),
            lambda v: v["receipts"][0].update(receipt_sha256="0" * 64),
        ):
            row = ledger()
            mutate(row)
            with self.assertRaises(ValueError):
                self.verify(row)

    def test_resource_bindings_and_intent_inventory(self):
        for mutate in (
            lambda v: v["containers"].pop("m46-xlsx-raw"),
            lambda v: v["containers"].update(unexpected=v["containers"]["m46-api"]),
            lambda v: v["containers"]["m46-xlsx-monitor"].update(
                id=v["containers"]["m46-xlsx-raw"]["id"]
            ),
            lambda v: v["containers"]["m46-xlsx-verifier"].update(
                image_id=v["containers"]["m46-api"]["image_id"]
            ),
            lambda v: v["sharedImages"].update(
                {"postgres:18.6-bookworm": v["containers"]["m46-api"]["image_id"]}
            ),
            lambda v: v["networks"].update({"m46-db": v["networks"]["m46-scan"]}),
            lambda v: v["images"].pop(next(iter(v["images"]))),
            lambda v: v["creation_intents"].pop(),
            lambda v: v["creation_intents"][0].update(identity="outside:trial"),
            lambda v: v["creation_intents"][-1]["identity"].update(volumes=["unowned"]),
            lambda v: v["creation_intents"].append(copy.deepcopy(v["creation_intents"][-1])),
        ):
            row = ledger()
            mutate(row)
            with self.assertRaises((ValueError, KeyError)):
                self.verify(row)

    def test_no_controlled_substitution_or_partial_matrix(self):
        with self.assertRaises(ValueError):
            self.verify(ledger("controlled"), "genuine")
        with self.assertRaises(ValueError):
            self.verify(ledger(), "controlled")
        for mutate in (
            lambda v: v.update(databaseProof=True),
            lambda v: v.update(receipts=[receipt_payload("e2e07-store", 0)[0]]),
            lambda v: v.update(controlChecks={}),
            lambda v: v["controlChecks"]["checks"].pop(next(iter(m.CONTROL_CHECKS))),
            lambda v: v["controlChecks"]["checks"].update({next(iter(m.CONTROL_CHECKS)): 1}),
            lambda v: v["controlChecks"].update(extra=True),
            lambda v: v["controlChecks"]["checks"].update(realNegativeClose=False),
            lambda v: v["controlChecks"]["checks"].pop("postInsertExpiryRollback"),
            lambda v: v["controlChecks"].update(mode="GENUINE"),
            lambda v: v["controlChecks"].update(genuineScannerEvidence=True),
            lambda v: v["controlChecks"].update(
                installation_run=str(uuid5(NAMESPACE_OID, "wrong-run"))
            ),
        ):
            row = ledger("controlled")
            mutate(row)
            with self.assertRaises(ValueError):
                self.verify(row, "controlled")

    def test_bounded_decoder_rejects_duplicate_nan_float_overflow_and_extra_input(self):
        good = m.canonical(ledger())
        for data in (
            b'{"mode":"genuine",' + good[1:],
            good + b"{}",
            b" " * (m.MAX_BYTES + 1),
            b'{"value":NaN}',
            b'{"value":1.0}',
            b'{"value":9007199254740992}',
            b'{"value":-1}',
            b'{"value":' + b"[" * 17 + b"0" + b"]" * 17 + b"}",
        ):
            self.path.write_bytes(data)
            with self.assertRaises((ValueError, TypeError, RecursionError)):
                m.validate(self.root, "genuine", COMMIT, now_ms=NOW)

    def test_only_one_fresh_owned_regular_ledger_without_links(self):
        self.verify(ledger())
        extra = self.root / "other"
        extra.mkdir()
        with self.assertRaises(ValueError):
            m.validate(self.root, "genuine", COMMIT, now_ms=NOW)
        extra.rmdir()
        parent_link = self.root.parent / (self.root.name + "-link")
        parent_link.symlink_to(self.root, target_is_directory=True)
        try:
            with self.assertRaises((ValueError, OSError)):
                m.validate(parent_link, "genuine", COMMIT, now_ms=NOW)
            with self.assertRaises((ValueError, OSError)):
                m.read_ledger(parent_link / self.directory.name)
        finally:
            parent_link.unlink()
        copy_path = self.directory / "signatures" / "other.json"
        self.path.rename(copy_path)
        self.path.symlink_to(copy_path)
        with self.assertRaises((ValueError, OSError)):
            m.validate(self.root, "genuine", COMMIT, now_ms=NOW)
        self.path.unlink()
        os.link(copy_path, self.path)
        with self.assertRaises((ValueError, OSError)):
            m.validate(self.root, "genuine", COMMIT, now_ms=NOW)
        self.path.unlink()
        os.mkfifo(self.path)
        with self.assertRaises((ValueError, OSError)):
            m.validate(self.root, "genuine", COMMIT, now_ms=NOW)
        self.path.unlink()

    def test_cli_malformed_payload_never_echoes_untrusted_fields(self):
        record = ledger()
        record["secret"] = "DO_NOT_PRINT"
        self.path.write_bytes(m.canonical(record))
        proc = subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                str(CHECKER),
                str(self.root),
                "genuine",
                COMMIT,
            ],
            capture_output=True,
            timeout=5,
            check=False,
        )
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stdout, b"")
        self.assertEqual(proc.stderr, b"XLSX DB dry ledger refused\n")


if __name__ == "__main__":
    unittest.main()
