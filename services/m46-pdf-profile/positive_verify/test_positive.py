"""Pure positive-claim binding and actual process isolation controls only.

Artificial observations in these tests are never scanner or DB authority.
"""

import dataclasses
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import MagicMock, patch

from pdf_text_one.frame import Refused
from verifier.evidence import canonical, serialize_candidate
from verifier.fixtures import SHAPES
from verifier.test_evidence import AT, artificial_observation, metadata

from .evidence import (
    CANDIDATE_SCHEMA,
    LEASE_SCHEMA,
    MODE,
    parse_positive,
    positive_scope,
    serialize_positive,
    sha,
    validate_output,
)
from .parent import child, connect, run

SCOPE = {
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_ISOLATED_SCAN": "v1",
    "M46_PDF_POSITIVE": MODE,
}


def snapshot(fixture=None):
    m = metadata(fixture) if fixture is not None else metadata()
    return canonical({**m, "schema": LEASE_SCHEMA})


def rehash(m):
    body = {k: v for k, v in m.items() if k != "body_sha256"}
    return canonical({**body, "body_sha256": sha(canonical(body))}) + b"\n"


class PositiveBinding(unittest.TestCase):
    def test_exact_positive_only_snapshot_and_both_manifests(self):
        for fixture in SHAPES:
            raw = snapshot(fixture)
            meta = parse_positive(raw, AT)
            obs = artificial_observation(meta)
            result = serialize_positive(raw, obs, AT, AT + 11)
            value = json.loads(result)
            self.assertEqual(value["schema"], CANDIDATE_SCHEMA)
            self.assertEqual(value["authority"], "NONE")
            self.assertEqual(canonical(value["lease_snapshot"]), raw)
            self.assertEqual(
                value["manifest"]["streams"],
                [dataclasses.asdict(x) for x in obs.streams],
            )
            self.assertEqual(validate_output(result + b"\n", raw), result.decode())
            self.assertNotIn(b"QUANTITY", result)
            # Old component output, even exact same observation/hash, never qualifies.
            with self.assertRaises(Refused):
                validate_output(
                    serialize_candidate(meta, obs, AT, AT + 11) + b"\n", raw
                )

    def test_wrong_schema_scope_types_freshness_or_noncanonical_rejected(self):
        raw = snapshot()
        original = json.loads(raw)
        for changed in (
            metadata(),
            original | {"negative_generation": 1},
            original | {"storage_key": "fake"},
            original | {"lease_token": "fake"},
            original | {"source_sha256": "0" * 64},
            original | {"corpus_generation": True},
            original | {"health_epoch": 0},
            original | {"snapshot_ms": AT - 5001},
            original | {"scanner_instance": "fake"},
        ):
            with self.assertRaises(Refused):
                parse_positive(canonical(changed), AT)
        for invalid in (b" " + raw, raw[:-1] + b',"job_version":2}', raw + b"{}"):
            with self.assertRaises(Refused):
                parse_positive(invalid, AT)

    def test_candidate_exact_positive_snapshot_and_authority_none(self):
        raw = snapshot()
        value = json.loads(
            serialize_positive(
                raw, artificial_observation(parse_positive(raw, AT)), AT, AT + 11
            )
        )
        for modified in (
            value | {"authority": "CLEAN"},
            value | {"observed_environment": "NATIVE_SYNTHETIC_ONLY"},
            value | {"schema": "m46-pdf-observation-candidate-v1"},
            value | {"extra": 1},
            value | {"lease_snapshot": metadata()},
            value | {"lease_snapshot": json.loads(raw) | {"job_version": 3}},
            value | {"manifest_sha256": "0" * 64},
        ):
            with self.assertRaises(Refused):
                validate_output(rehash(modified), raw)
        with self.assertRaises(Refused):
            validate_output(rehash(value), snapshot(next(reversed(SHAPES))))

    def test_actual_scope_no_dry_or_ambient_pg_before_connect(self):
        for bad in (
            "PGHOSTADDR",
            "PGSERVICE",
            "PGOPTIONS",
            "M46_PDF_DB_DRY",
            "M46_PDF_DB_VERIFIER_DATABASE_URL",
            "M46_HANDOFF_ISOLATED",
            "M46_WORKER_DATABASE_URL",
            "STAFF_DATABASE_URL",
            "DATABASE_URL",
            "HTTPS_PROXY",
            "GITHUB_TOKEN",
            "POSTGRES_PASSWORD",
        ):
            with (
                patch.dict(os.environ, SCOPE | {bad: "fake"}, clear=True),
                patch("positive_verify.parent.seal_parent") as seal,
            ):
                with self.assertRaises(Refused):
                    connect()
                seal.assert_not_called()
        with patch.dict(
            os.environ, SCOPE | {"M46_PDF_EVALUATION": "PDF-TEXT-1"}, clear=True
        ):
            positive_scope(child=True)
            with self.assertRaises(Refused):
                positive_scope()

    def test_child_sanitized_exact_environment_fds_and_owned_path(self):
        with (
            patch.dict(
                os.environ,
                {
                    "M46_PDF_POS_VERIFIER_DATABASE_URL": "fake",
                    "PGHOSTADDR": "fake",
                    "GITHUB_TOKEN": "fake",
                },
                clear=True,
            ),
            patch(
                "positive_verify.parent.subprocess.Popen", side_effect=OSError
            ) as popen,
        ):
            with self.assertRaises(OSError):
                child(b"{}", time.monotonic() + 2, Event())
            kwargs = popen.call_args.kwargs
            self.assertEqual(
                kwargs["env"],
                SCOPE
                | {"M46_PDF_EVALUATION": "PDF-TEXT-1", "LANG": "C.UTF-8", "TZ": "UTC"},
            )
            self.assertTrue(kwargs["close_fds"])
            argv = popen.call_args.args[0]
            self.assertEqual(argv[1:3], ["-I", "-B"])
            self.assertTrue(argv[-1].endswith("/positive_verify/observer_child.py"))

    def test_actual_parent_seal_denies_same_uid_proc_access(self):
        source = str(Path(__file__).resolve().parents[1])
        check = (
            "import os,sys; p=os.getppid(); f=sys.argv[1]; "
            "paths=[f'/proc/{p}/environ',f'/proc/{p}/fd/{f}'];\n"
            "for name in paths:\n try:\n  with open(name,'rb'): pass\n except PermissionError: pass\n else: raise SystemExit(1)\n"
        )
        script = (
            "import os,subprocess,sys; sys.path.insert(0," + repr(source) + "); "
            "from positive_verify.parent import seal_parent; seal_parent(); "
            "f=os.open('/dev/null',os.O_RDONLY); "
            "subprocess.run([sys.executable,'-I','-B','-c',"
            + repr(check)
            + ",str(f)],check=True,timeout=3,close_fds=True); os.close(f)"
        )
        subprocess.run(
            [sys.executable, "-I", "-B", "-c", script],
            check=True,
            timeout=5,
            env={
                "LANG": "C.UTF-8",
                "TZ": "UTC",
                "SYNTHETIC_PROOF_MARKER": "not-a-credential",
            },
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    def test_parent_only_two_scoped_sql_operations_and_no_write_on_mismatch(self):
        raw = snapshot()
        doc = json.loads(raw)["document_id"]
        candidate = serialize_positive(
            raw, artificial_observation(parse_positive(raw, AT)), AT, AT + 11
        ).decode()
        for valid in (True, False):
            conn = MagicMock()
            cur = conn.cursor.return_value.__enter__.return_value
            cur.fetchone.side_effect = [
                (raw.decode(), bytes.fromhex(sha(raw)) if valid else b"0" * 32),
                None,
                (True,),
            ]
            with (
                patch.dict(os.environ, SCOPE, clear=True),
                patch("positive_verify.parent.connect", return_value=conn),
                patch("positive_verify.parent.now_ms", return_value=AT),
                patch(
                    "positive_verify.parent.child", return_value=candidate
                ) as observe,
            ):
                if valid:
                    self.assertEqual(
                        run(doc, Event()), "PDF_POSITIVE_VERIFIER_RECORDED"
                    )
                    self.assertEqual(
                        cur.execute.call_args_list[1].args,
                        (
                            "SELECT m46.pdf_positive_record_verifier(%s::text)",
                            (candidate,),
                        ),
                    )
                    self.assertEqual(cur.execute.call_count, 2)
                    observe.assert_called_once()
                else:
                    with self.assertRaises(Refused):
                        run(doc, Event())
                    self.assertEqual(cur.execute.call_count, 1)
                    observe.assert_not_called()
                self.assertEqual(
                    cur.execute.call_args_list[0].args,
                    ("SELECT * FROM m46.pdf_positive_snapshot(%s::uuid)", (doc,)),
                )
                conn.close.assert_called_once()

    def test_cancel_during_inert_record_never_reports_success(self):
        raw = snapshot()
        doc = json.loads(raw)["document_id"]
        candidate = serialize_positive(
            raw, artificial_observation(parse_positive(raw, AT)), AT, AT + 11
        ).decode()
        conn = MagicMock()
        cur = conn.cursor.return_value.__enter__.return_value
        cur.fetchone.side_effect = [
            (raw.decode(), bytes.fromhex(sha(raw))),
            None,
            (True,),
        ]
        cancelled = Event()

        def execute(query, _args):
            if "record_verifier" in query:
                cancelled.set()

        cur.execute.side_effect = execute
        with (
            patch.dict(os.environ, SCOPE, clear=True),
            patch("positive_verify.parent.connect", return_value=conn),
            patch("positive_verify.parent.now_ms", return_value=AT),
            patch("positive_verify.parent.child", return_value=candidate),
            self.assertRaises(Refused),
        ):
            run(doc, cancelled)
        self.assertEqual(cur.execute.call_count, 2)
        conn.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
