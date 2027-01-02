"""Invented observations and pipe inputs test policy, never provide scanner evidence."""

import copy
import importlib.util
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
CHECKER = ROOT / "scripts/m46-xlsx-literal-ledger-check.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    out = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(out)
    return out


ck = load("literal_test_ledger", CHECKER)
runner = load("literal_test_host", ROOT / "services/m46-xlsx-evaluation/hosted/literal_run.py")
sha = "a" * 40
runid = "f" * 32
prefix = ck.PREFIX + runid + "-"
signame = "Eicar-Test-Signature"


def invented(hit=True):
    """Source-generated ledger, no network/ClamAV/Docker."""
    now = datetime.now(UTC)
    date = (now - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    engine = "ClamAV 1.4.7"
    version = "28225"
    epoch = {
        "engine": engine,
        "dbVersion": version,
        "dbDate": date,
        "fingerprint": ck.sha(ck.canonical([engine, version, date])),
    }
    base_ms = int(time.time() * 1000) - 2000
    docs = []
    for k, recipe in enumerate(ck.dry.RECIPES):
        man, parts = ck.dry.expected_manifest(recipe), ck.dry.expected_parts(recipe)
        occ = ck.source_occurrences(recipe, man, parts)
        seq = 4
        members = []
        for m in man["members"]:
            members.append(
                {
                    **{x: m[x] for x in ("index", "path", "decodedSize", "decodedSha256")},
                    "streamId": seq,
                    "scannerReply": "NO_DETECTION",
                    "signature": None,
                }
            )
            seq += 1
        obs = []
        for o in occ:
            detected = bool(hit and k == 2 and o["ordinal"] == 32)
            obs.append(
                {
                    **o,
                    "streamId": seq,
                    "scannerReply": "DETECTION" if detected else "NO_DETECTION",
                    "signature": signame if detected else None,
                }
            )
            seq += 1
        docs.append(
            {
                "recipe": recipe,
                "originalSize": man["originalSize"],
                "originalSha256": man["originalSha256"],
                "originalReply": "NO_DETECTION",
                "originalSignature": None,
                "originalStreamId": 3,
                "manifestSha256": ck.sha(ck.canonical(man)),
                "projectionSha256": ck.sha(ck.canonical(man["sheets"])),
                "occurrenceInventorySha256": ck.sha(ck.canonical(occ)),
                "members": members,
                "occurrences": obs,
                "literalBytes": 239 if k == 2 else 183,
                "endVersionId": seq + int(k == 2),
                "epoch": epoch.copy(),
                "instance": "ada00000-0000-0000-0000-000000000022:100:111",
                "probeBeforeMs": base_ms + k * 100,
                "probeAfterMs": base_ms + k * 100 + 80,
                "elapsedMs": 91,
                "outcome": (
                    "REFUSED_LITERAL_DETECTION" if hit else "REFUSED_CONTROL_LITERAL_NOT_DETECTED"
                )
                if k == 2
                else "OBSERVED_NO_DETECTION",
            }
        )
    result = ck.OBSERVED if hit else ck.GAP
    pos = {
        "profile": ck.PROFILE,
        **ck.FLAGS,
        "result": result,
        "documents": docs,
        "calibration": {
            "size": 68,
            "sha256": ck.dry.CALIBRATION,
            "streamId": 43,
            "reply": "DETECTION",
            "signature": signame,
            "sessionRecipe": "av-control",
        },
    }
    neg = {
        "profile": ck.PROFILE,
        **ck.FLAGS,
        "result": "NETWORKLESS_XLSX_LITERAL_TESTS_ONLY",
        "guardSignals": {"file": "SIGSYS", "socket": "SIGSYS"},
        "networklessRefusal": True,
        "independentTests": 6,
        "boundedTests": 6,
        "observerTests": 8,
    }
    roles = [
        ("image", "clam:trial"),
        ("image", "profile:trial"),
        ("image", "evaluator:trial"),
        ("network", "scan"),
        ("network", "signatures"),
        ("container", "signatures"),
        ("container", "scanner"),
        ("container", "negative"),
        ("container", "positive"),
    ]
    resources = []
    for i, (kind, role) in enumerate(roles, 1):
        ident = ("sha256:" if kind == "image" else "") + format(i, "064x")
        row = {
            "kind": kind,
            "name": prefix + role,
            "id": ident,
            "request_returned": True,
            "cleanup": "ABSENT",
        }
        if kind == "container":
            row["image"] = resources[0 if role in ("scanner", "signatures") else 2]["id"]
            if role != "scanner":
                row["exit"] = 0
        resources.append(row)
    return {
        "run": runid,
        "task": "M4.6",
        "context": "default",
        "endpoint": "unix:///var/run/docker.sock",
        "daemon": "disposable",
        "scope": ck.SCOPE,
        "resources": resources,
        "cleanup": "CONFIRMED",
        "retained": "shared base images, build cache, owned signature-only bind and ledger",
        "clean_client_context": "default",
        "source_commit": sha,
        "negative": neg,
        "positive": pos,
        "result": result,
        "residual": [],
    }


class Policy(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / (prefix + "test")
        self.folder.mkdir()
        self.file = self.folder / "ledger.json"
        self.base = invented()

    def save(self, data):
        self.file.write_bytes(ck.canonical(data))

    def reject(self, obj):
        self.save(obj)
        with self.assertRaises((ValueError, KeyError, TypeError, OSError)):
            ck.validate(self.root, sha)

    def wrong(self, location, value):
        obj = copy.deepcopy(self.base)
        target = obj
        for key in location[:-1]:
            target = target[key]
        target[location[-1]] = value
        with self.subTest(path=location):
            self.reject(obj)

    def test_exact_revisions_and_control_results(self):
        for hit in (True, False):
            obj = invented(hit)
            for original, member in ((False, False), (False, True), (True, False), (True, True)):
                target = obj["positive"]["documents"][-1]
                target["originalReply"] = "DETECTION" if original else "NO_DETECTION"
                target["originalSignature"] = signame if original else None
                m = target["members"][5]
                m["scannerReply"] = "DETECTION" if member else "NO_DETECTION"
                m["signature"] = signame if member else None
                self.save(obj)
                out = ck.validate(self.root, sha)
                self.assertEqual(out["mappedLiteralDetected"], hit)
                self.assertEqual(out["positiveAdmission"], False)
                self.assertEqual(out["databaseProof"], False)
                self.assertEqual(out["resources"], 9)
                self.assertEqual([x["members"] for x in out["documents"]], [6, 7, 7])
                self.assertEqual([x["occurrences"] for x in out["documents"]], [32] * 3)
                docs = out["documents"]
                self.assertEqual([d["endVersionId"] for d in docs], [42, 43, 44])
                self.assertEqual(
                    [d["occurrenceInventorySha256"] for d in docs],
                    [ck.INVENTORIES[recipe] for recipe in ck.dry.RECIPES],
                )
                self.assertTrue(all("mappedControl" not in d for d in docs[:2]))
                self.assertEqual(
                    docs[-1]["mappedControl"],
                    {
                        "sheet": "Panel B",
                        "cell": "E20",
                        "streamId": 42,
                        "scannerReply": "DETECTION" if hit else "NO_DETECTION",
                        "signature": signame if hit else None,
                    },
                )
                self.assertEqual(out["calibration"]["streamId"], 43)
            proc = subprocess.run(
                [sys.executable, "-I", "-B", CHECKER, self.root, sha],
                capture_output=True,
                timeout=10,
            )
            self.assertEqual(proc.returncode, 0 if hit else 1)
            self.assertTrue(proc.stdout.startswith(b"XLSX_LITERAL_EVIDENCE "))
            self.assertNotIn(ck.dry.AV_CONTROL.encode(), proc.stdout)
            self.assertFalse(proc.stderr)

    def test_exact_bounded_occurrences_and_no_calibration_substitution(self):
        loc = ("positive", "documents", 2)
        for key, val in [
            ("ordinal", 31),
            ("ordinal", True),
            ("cell", "E19"),
            ("sheetId", 1),
            ("worksheetMemberIndex", 4),
            ("literalMemberPath", "xl/sharedStrings.xml"),
            ("kind", "shared"),
            ("cellStart", 999),
            ("cellEnd", 1000),
            ("tokenStart", 1000),
            ("tokenEnd", 1045),
            ("literalStart", 0),
            ("literalEnd", 68),
            ("literalSize", 0),
            ("literalSha256", "f" * 64),
            ("streamId", 43),
            ("signature", "OTHER"),
            ("signature", "Win.Test.EICAR_HDB-1"),
            ("scannerReply", "NO_DETECTION"),
            ("extra", True),
        ]:
            self.wrong((*loc, "occurrences", 31, key), val)
        target = self.base["positive"]["documents"][2]["occurrences"]
        for val in (target[:-1], [*target, target[-1]], [*target[:-2], target[-1], target[-2]]):
            self.wrong((*loc, "occurrences"), val)
        for key, val in (
            ("sessionRecipe", "e2e07-store"),
            ("size", True),
            ("signature", None),
            ("streamId", 42),
            ("reply", "NO_DETECTION"),
        ):
            self.wrong(("positive", "calibration", key), val)
        obj = invented(False)
        obj["result"] = obj["positive"]["result"] = ck.OBSERVED
        obj["positive"]["documents"][-1]["outcome"] = "REFUSED_LITERAL_DETECTION"
        self.reject(obj)

    def test_exact_members_flow_and_downgrade(self):
        loc = ("positive", "documents", 0)
        for path, val in [
            ((*loc, "members", 0, "streamId"), 3),
            ((*loc, "members", 1, "index"), True),
            ((*loc, "members", 0, "decodedSize"), 0),
            ((*loc, "members", 0, "scannerReply"), "DETECTION"),
            ((*loc, "members", 0, "signature"), signame),
            ((*loc, "originalReply"), "DETECTION"),
            ((*loc, "originalStreamId"), 2),
            ((*loc, "endVersionId"), 43),
            ((*loc, "literalBytes"), 239),
            ((*loc, "occurrenceInventorySha256"), "b" * 64),
            ((*loc, "originalSize"), 0),
            ((*loc, "originalSha256"), "a" * 64),
            (("positive", "documents", 2, "endVersionId"), 43),
            (
                ("positive", "documents", 2, "occurrenceInventorySha256"),
                ck.INVENTORIES["e2e07-deflate"],
            ),
            (
                ("positive", "documents", 2, "occurrences", 31, "sheetPath"),
                "xl/worksheets/sheet1.xml",
            ),
            (("positive", "documents", 1, "occurrences", 9, "streamId"), 6),
            (("positive", "documents", 1, "occurrences", 9, "literalStart"), 130),
            (("positive", "authority"), "PERMITTED"),
            (("positive", "profile"), "XLSX-TEXT-1"),
            (("positive", "positiveAdmission"), 0),
            (("positive", "databaseProof"), True),
            (("negative", "observerTests"), 0),
            (("negative", "guardSignals", "file"), "SIGTERM"),
            (("negative", "networklessRefusal"), 1),
        ]:
            self.wrong(path, val)

    def test_epoch_cleanup_scope_identities_and_windows(self):
        # Even if rounded elapsedMs appears 1 ms shorter, a full 180-second
        # observed window is not strictly inside the deadline.
        boundary = copy.deepcopy(self.base)
        first = boundary["positive"]["documents"][0]
        first["elapsedMs"] = 179999
        first["probeBeforeMs"] = first["probeAfterMs"] - 180000
        self.reject(boundary)
        first["probeBeforeMs"] += 1
        self.save(boundary)
        self.assertTrue(ck.validate(self.root, sha)["mappedLiteralDetected"])
        loc = ("positive", "documents", 0)
        doc = self.base["positive"]["documents"][0]
        for path, val in [
            ((*loc, "epoch", "dbVersion"), "100"),
            ((*loc, "epoch", "dbDate"), "2020-01-01T00:00:00.000Z"),
            ((*loc, "probeAfterMs"), doc["probeBeforeMs"]),
            ((*loc, "elapsedMs"), 180000),
            (("positive", "documents", 1, "probeBeforeMs"), doc["probeBeforeMs"]),
            (("positive", "documents", 1, "instance"), doc["instance"] + "1"),
            (("scope",), "old"),
            (("source_commit",), "0" * 40),
            (("cleanup",), "NOT_VERIFIED"),
            (("residual",), ["x"]),
            (("resources",), self.base["resources"][:-1]),
            (("resources", 2, "id"), self.base["resources"][1]["id"]),
            (("resources", 8, "image"), self.base["resources"][0]["id"]),
            (("resources", 8, "request_returned"), 1),
            (("resources", 8, "exit"), False),
            (("resources", 8, "cleanup"), "PRESENT"),
        ]:
            self.wrong(path, val)

    def test_reject_symlinks_nonregular_extra_and_json_ambiguity(self):
        raw = ck.canonical(self.base)
        for invalid in [
            raw[:-1] + b',"cleanup":"CONFIRMED"}',
            raw.replace(b'"ordinal":1,', b'"ordinal":1.0,', 1),
            b" " * (ck.LIMIT + 1),
            b"[]",
            b"",
        ]:
            self.file.write_bytes(invalid)
            with self.assertRaises((ValueError, TypeError)):
                ck.validate(self.root, sha)
        self.file.unlink()
        self.file.symlink_to(self.folder / "other")
        with self.assertRaises(OSError):
            ck.validate(self.root, sha)
        self.file.unlink()
        os.mkfifo(self.file)
        with self.assertRaises(ValueError):
            ck.validate(self.root, sha)
        self.file.unlink()
        self.save(self.base)
        (self.root / "unexpected").mkdir()
        with self.assertRaises(ValueError):
            ck.validate(self.root, sha)

    def test_closed_shape_required_throughout(self):
        for path in [
            (),
            ("negative",),
            ("positive",),
            ("positive", "calibration"),
            ("positive", "documents", 1),
            ("positive", "documents", 1, "epoch"),
            ("positive", "documents", 0, "members", 1),
            ("positive", "documents", 2, "occurrences", 31),
            ("resources", 5),
            ("negative", "guardSignals"),
        ]:
            obj = copy.deepcopy(self.base)
            node = obj
            for key in path:
                node = node[key]
            for k in tuple(node):
                saved = node.pop(k)
                self.reject(obj)
                node[k] = saved
            node["unknown"] = None
            self.reject(obj)

    def test_larger_than_original_dry_limit_and_bounded_raw_input(self):
        pos = ck.canonical(self.base["positive"])
        self.assertTrue(65536 < len(pos) < ck.OBSERVATION_LIMIT)
        for n in [len(pos), ck.OBSERVATION_LIMIT]:
            with tempfile.TemporaryFile() as f:
                padded = pos.ljust(n, b" ")
                f.write(padded)
                f.seek(0)
                data = runner._read_stream(f, time.monotonic() + 2)
                self.assertEqual(data, padded)
                self.assertEqual(ck.decode(data), self.base["positive"])
        with tempfile.TemporaryFile() as f:
            f.write(pos.ljust(ck.OBSERVATION_LIMIT + 1, b" "))
            f.seek(0)
            with self.assertRaises(runner.host.Refusal):
                runner._read_stream(f, time.monotonic() + 2)
        r, w = os.pipe()
        with os.fdopen(r, "rb") as reader, os.fdopen(w, "wb"):
            with self.assertRaises(runner.host.Refusal):
                runner._read_stream(reader, time.monotonic() + 0.02)

    def test_evidence_reader_requires_identity_and_never_uses_unbounded_command(self):
        with patch.object(runner.subprocess, "Popen", side_effect=AssertionError):
            with self.assertRaises(runner.host.Refusal):
                runner.evidence("by-name")


if __name__ == "__main__":
    unittest.main()
