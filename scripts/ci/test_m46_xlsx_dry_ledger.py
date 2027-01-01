"""Invented ledgers exercise the release policy only. These are never AV evidence."""

import copy
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

CHECKER = Path(__file__).resolve().parents[1] / "m46-xlsx-dry-ledger-check.py"
spec = importlib.util.spec_from_file_location("xlsx_ledger", CHECKER)
assert spec is not None and spec.loader is not None
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)
SHA = "1" * 40
RUN = "b" * 32
PREFIX = "stdu-m46-xlsx-" + RUN + "-"
IN = "ffffffff-ffff-1111-2222-000000000001:202:12345"


def digest(value):
    return hashlib.sha256(
        json.dumps(value, separators=(",", ":"), sort_keys=True).encode("ascii")
    ).hexdigest()


def resources():
    values = []
    ancestors = {}
    for kind, role, parent in (
        ("image", "clam:trial", None),
        ("image", "evaluator:trial", None),
        ("network", "scan", None),
        ("network", "signatures", None),
        ("container", "signatures", "clam:trial"),
        ("container", "scanner", "clam:trial"),
        ("container", "negative", "evaluator:trial"),
        ("container", "positive", "evaluator:trial"),
    ):
        uid = ("sha256:" if kind == "image" else "") + format(len(values) + 1, "064x")
        row = {
            "kind": kind,
            "name": PREFIX + role,
            "id": uid,
            "cleanup": "ABSENT",
            "request_returned": True,
        }
        if parent:
            row["image"] = ancestors[parent]
            if role in ("signatures", "negative", "positive"):
                row["exit"] = 0
        if kind == "image":
            ancestors[role] = uid
        values.append(row)
    return values


def invented(gap=True):
    now = datetime.now(UTC)
    date = (now - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    engine = "ClamAV 1.4.7"
    version = "28225"
    epoch = {
        "engine": engine,
        "dbVersion": version,
        "dbDate": date,
        "fingerprint": digest([engine, version, date]),
    }
    timestamp = int(time.time() * 1000) - 3200
    docs = []
    for ii, recipe in enumerate(("e2e07-store", "e2e07-deflate", "av-control")):
        m = policy.expected_manifest(recipe)
        target = recipe == "av-control"
        members = [
            x
            | {
                "scannerReply": (
                    "DETECTION"
                    if target and x["path"] == policy.AV_CONTROL_MEMBER and not gap
                    else "NO_DETECTION"
                )
            }
            for x in m["members"]
        ]
        docs.append(
            {
                "recipe": recipe,
                "originalSize": m["originalSize"],
                "originalSha256": m["originalSha256"],
                "originalReply": "NO_DETECTION",
                "manifestSha256": digest(m),
                "projectionSha256": digest(m["sheets"]),
                "sheets": 2,
                "rows": 8,
                "cells": 32,
                "members": members,
                "epoch": epoch.copy(),
                "instance": IN,
                "probeBeforeMs": timestamp + ii * 100,
                "probeAfterMs": timestamp + ii * 100 + 80,
                "elapsedMs": 91,
                "outcome": (
                    "REFUSED_CONTROL_NOT_DETECTED" if gap else "REFUSED_DETECTION"
                )
                if target
                else "OBSERVED_NO_DETECTION",
            }
        )
    negative = {
        "authority": "NONE",
        "result": "NETWORKLESS_XLSX_NEGATIVE_ONLY",
        "pythonVersion": "3.12.16",
        "expatVersion": "expat_2.9.0",
        "zlibVersion": "1.2.13",
        "decoderVersion": "libdeflate 1.23",
        "decoderSha256": "1f21f19cb8406b030cdf01b598ff399e084618e53164b56c813d8c2cd6e88aca",
        "openpyxlVersion": "3.1.5",
        "physicalTests": 14,
        "verifierTests": 7,
        "fixtureTests": 4,
        "sandboxAndFrameTests": 7,
        "guardSignals": {"file": "SIGSYS", "socket": "SIGSYS"},
        "networklessRefusal": True,
        "boundaryAccepted": 17,
        "boundaryRefused": 31,
        "boundaryAttempts": 96,
    }
    cal = {
        "size": 68,
        "sha256": "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f",
        "reply": "DETECTION",
        "signature": "Eicar-Test-Signature",
        "sessionRecipe": "av-control",
    }
    return {
        "run": RUN,
        "task": "M4.6",
        "context": "default",
        "endpoint": "unix:///var/run/docker.sock",
        "daemon": "disposable",
        "scope": "GENERATED_ONLY_XLSX_NO_DB_OR_AUTHORITY",
        "resources": resources(),
        "cleanup": "CONFIRMED",
        "retained": "shared base images, build cache, owned signature-only bind and ledger",
        "clean_client_context": "default",
        "source_commit": SHA,
        "negative": negative,
        "positive": {
            "authority": "NONE",
            "result": "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP"
            if gap
            else "REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY",
            "documents": docs,
            "calibration": cal,
        },
        "result": "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP"
        if gap
        else "PASS_REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY",
        "residual": [],
    }


def at(value, path):
    for k in path:
        value = value[k]
    return value


class StructuralPolicy(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dir = self.root / (PREFIX + "test")
        self.dir.mkdir()
        self.file = self.dir / "ledger.json"
        self.base = invented()

    def save(self, data):
        self.file.write_text(json.dumps(data), encoding="utf-8")

    def denied(self, path, val=None, remove=False):
        data = copy.deepcopy(self.base)
        dest = at(data, path[:-1])
        if remove:
            del dest[path[-1]]
        else:
            dest[path[-1]] = val
        self.save(data)
        with (
            self.subTest(path=path, remove=remove),
            self.assertRaises((ValueError, TypeError, KeyError, OSError)),
        ):
            policy.validate(self.root, SHA)

    def test_two_disjoint_results_and_no_authority(self):
        for gap in [True, False]:
            data = invented(gap)
            target = data["positive"]["documents"][-1]
            for outer in ["NO_DETECTION", "DETECTION"]:
                with self.subTest(gap=gap, outer=outer):
                    target["originalReply"] = outer
                    self.save(data)
                    out = policy.validate(self.root, SHA)
                    self.assertIs(out["decodedControlDetected"], not gap)
                    self.assertEqual(
                        out["qualification"],
                        "NOT_QUALIFIED" if gap else "COMPONENT_EVIDENCE_ONLY",
                    )
                    self.assertEqual(out["authority"], "NONE")
                    self.assertIs(out["positiveAdmission"], False)
                    self.assertIs(out["databaseProof"], False)
                    self.assertEqual(
                        [x["decodedMembers"] for x in out["documents"]], [6, 7, 7]
                    )
        r = subprocess.run(
            [sys.executable, "-I", "-B", str(CHECKER), self.root, SHA],
            capture_output=True,
            timeout=6,
            check=True,
        )
        self.assertTrue(r.stdout.startswith(b"XLSX_DRY_EVIDENCE "))
        self.assertFalse(r.stderr)

    def test_keys_are_closed_at_every_level(self):
        for path in [
            (),
            ("positive",),
            ("negative",),
            ("negative", "guardSignals"),
            ("positive", "calibration"),
            ("positive", "documents", 0),
            ("positive", "documents", 2, "epoch"),
            ("positive", "documents", 1, "members", 3),
            ("resources", 0),
            ("resources", 7),
        ]:
            obj = at(self.base, path)
            for key in list(obj):
                self.denied((*path, key), remove=True)
            self.denied((*path, "forged"), True)

    def test_missing_excess_or_resources_of_wrong_identity(self):
        rows = self.base["resources"]
        for val in [rows[:-1], [*rows, rows[0]], [*rows[:-1], rows[0]]]:
            self.denied(("resources",), val)
        for key, value in [
            ("kind", "volume"),
            ("name", PREFIX + "foreign"),
            ("name", "stdu-m46-foreign"),
            ("id", rows[4]["id"]),
            ("image", rows[0]["id"]),
            ("cleanup", "RETAINED"),
            ("request_returned", 1),
            ("exit", False),
            ("exit", 7),
        ]:
            self.denied(("resources", 7, key), value)
        for key, value in [
            ("scope", "POSITIVE"),
            ("cleanup", "PARTIAL"),
            ("residual", ["volume"]),
            ("endpoint", "tcp://localhost"),
            ("source_commit", "a" * 40),
            ("context", ""),
            ("endpoint", "unix://user@/tmp"),
            ("retained", None),
            ("run", "c" * 32),
        ]:
            self.denied((key,), value)
        self.save(self.base)
        for argument in ["f" * 40, "", SHA.upper() + "G"]:
            with self.assertRaises(ValueError):
                policy.validate(self.root, argument)

    def test_decoder_guard_implementation_versions_and_all_test_groups(self):
        for k, v in [
            ("authority", "GRANT"),
            ("result", "PASS"),
            ("pythonVersion", "3.12"),
            ("expatVersion", "2.9.0"),
            ("decoderVersion", "zlib"),
            ("decoderSha256", "f" * 64),
            ("zlibVersion", "1.3.1"),
            ("openpyxlVersion", "3"),
            ("networklessRefusal", 1),
            ("physicalTests", 13),
            ("physicalTests", 15),
            ("boundaryAccepted", 16),
            ("boundaryRefused", 30),
            ("boundaryAttempts", 95),
            ("physicalTests", True),
            ("verifierTests", 6),
            ("verifierTests", 8),
            ("fixtureTests", 3),
            ("fixtureTests", 5),
            ("sandboxAndFrameTests", 6),
            ("sandboxAndFrameTests", 8),
        ]:
            self.denied(("negative", k), v)
        self.denied(("negative", "guardSignals", "file"), "SIGTERM")
        self.denied(("negative", "guardSignals", "socket"), True)

    def test_cannot_relabel_a_coverage_gap_as_a_success_or_substitute_the_bare_control(
        self,
    ):
        d = ("positive", "documents", 2)
        for path, value in [
            (("result",), policy.DETECTED),
            (("positive", "result"), "REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY"),
            ((*d, "outcome"), "REFUSED_DETECTION"),
            ((*d, "members", 5, "scannerReply"), "DETECTION"),
            (("positive", "calibration", "sessionRecipe"), "e2e07-store"),
            (("positive", "calibration", "reply"), "NO_DETECTION"),
            (("positive", "calibration", "signature"), "unknown"),
            (("positive", "calibration", "size"), 1),
            (("positive", "calibration", "sha256"), "b" * 64),
        ]:
            self.denied(path, value)
        self.base = invented(False)
        self.denied((*d, "members", 5, "scannerReply"), "NO_DETECTION")
        self.denied((*d, "members", 0, "scannerReply"), "DETECTION")
        self.denied(("positive", "documents", 0, "originalReply"), "DETECTION")
        self.denied(
            ("positive", "documents", 1, "members", 1, "scannerReply"), "DETECTION"
        )

    def test_exact_corpus_inventory_projection_and_member_bytes(self):
        docs = self.base["positive"]["documents"]
        for change in [docs[:-1], [*docs, docs[-1]], docs[::-1]]:
            self.denied(("positive", "documents"), change)
        p = ("positive", "documents", 1)
        for k, v in [
            ("originalSize", False),
            ("originalSha256", "a" * 64),
            ("manifestSha256", "0" * 64),
            ("projectionSha256", "f" * 64),
            ("recipe", "av-control"),
            ("cells", 31),
            ("rows", "8"),
            ("sheets", True),
            ("outcome", "CLEAN"),
        ]:
            self.denied((*p, k), v)
        members = docs[1]["members"]
        for change in [
            members[::-1],
            members[:-1],
            [members[1], *members[1:]],
            [*members, members[0]],
        ]:
            self.denied((*p, "members"), change)
        for k, old in members[1].items():
            val = old + 1 if type(old) is int else "wrong"
            self.denied((*p, "members", 1, k), val)

    def test_unique_epoch_identity_current_signature_and_deadline(self):
        d = ("positive", "documents", 1)
        doc = at(self.base, d)
        for k, v in [
            ("probeBeforeMs", doc["probeBeforeMs"] - 250),
            ("probeAfterMs", doc["probeBeforeMs"]),
            ("elapsedMs", True),
            ("elapsedMs", 180001),
            ("elapsedMs", 1),
            ("instance", IN.replace(":202:", ":203:")),
            ("probeAfterMs", doc["probeBeforeMs"] + 180001),
        ]:
            self.denied((*d, k), v)
        for k, v in [
            ("fingerprint", "3" * 64),
            ("engine", "ClamAV 1"),
            ("dbVersion", "0000123"),
            ("dbDate", "1970-01-01T00:00:00.000Z"),
            ("dbDate", "2099-01-01T00:00:00.000Z"),
        ]:
            self.denied((*d, "epoch", k), v)
        epoch = doc["epoch"] | {"dbVersion": "28226"}
        epoch["fingerprint"] = digest(
            [epoch[k] for k in ("engine", "dbVersion", "dbDate")]
        )
        self.denied((*d, "epoch"), epoch)

    def test_malformed_oversize_or_duplicate_are_refused_without_printing_values(self):
        raw = json.dumps(self.base)
        for text in [
            b"{}",
            b"[",
            b"[]" * 65537,
            b"\xff",
            raw.replace('"cells": 32', '"cells": NaN', 1).encode(),
            raw.replace('"cells": 32', '"cells": 32.0', 1).encode(),
            raw.replace(
                '"authority": "NONE"', '"authority": "NONE", "authority": "NONE"', 1
            ).encode(),
            raw.encode() + b"{}",
        ]:
            self.file.write_bytes(text)
            with (
                self.subTest(size=len(text)),
                self.assertRaises((ValueError, TypeError)),
            ):
                policy.validate(self.root, SHA)
        r = subprocess.run(
            [sys.executable, "-I", "-B", str(CHECKER), self.root, SHA],
            capture_output=True,
            timeout=6,
            check=False,
        )
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(r.stderr, b"XLSX dry ledger refused\n")
        self.assertFalse(r.stdout)

    def test_symlinks_fifo_and_ambiguous_directories_are_not_evidence(self):
        self.save(self.base)
        second = self.root / (PREFIX + "other")
        second.mkdir()
        with self.assertRaises(ValueError):
            policy.validate(self.root, SHA)
        second.rmdir()
        source = self.dir / "elsewhere"
        self.file.rename(source)
        self.file.symlink_to(source)
        with self.assertRaises(OSError):
            policy.validate(self.root, SHA)
        self.file.unlink()
        os.mkfifo(self.file)
        with self.assertRaises(ValueError):
            policy.validate(self.root, SHA)
        self.file.unlink()
        source.rename(self.file)
        with tempfile.TemporaryDirectory() as external:
            moved = Path(external) / "genuine-layout"
            self.dir.rename(moved)
            self.dir.symlink_to(moved, target_is_directory=True)
            with self.assertRaises(OSError):
                policy.validate(self.root, SHA)


if __name__ == "__main__":
    unittest.main()
