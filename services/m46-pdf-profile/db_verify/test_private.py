"""Pure private transport/IPC control tests, never a scanner result."""

import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch

from pdf_text_one.frame import Refused
from verifier.evidence import canonical

from .parent import child, connect, validate_output
from .transport import fixed_address


class Boundary(unittest.TestCase):
    def test_only_fixed_resolver_literal_and_private_address(self):
        for result in (
            b"172.21.0.2\n",
            b"127.0.0.1\n",
            b"8.8.8.8\n",
            b"172.21.0.2\n172.21.0.3\n",
        ):
            with patch(
                "db_verify.transport.subprocess.run",
                return_value=subprocess.CompletedProcess([], 0, result, b""),
            ) as proc:
                if result == b"172.21.0.2\n":
                    self.assertEqual(
                        fixed_address(time.monotonic() + 2, None), "172.21.0.2"
                    )
                    argv = proc.call_args.args[0]
                    self.assertIn("getaddrinfo('m46-clamd',3310", argv[-1])
                    self.assertEqual(
                        proc.call_args.kwargs["env"], {"LANG": "C.UTF-8", "TZ": "UTC"}
                    )
                else:
                    with self.assertRaises(Refused):
                        fixed_address(time.monotonic() + 2, None)

    def test_ambient_libpq_config_refused_before_any_connect(self):
        scope = {
            "APP_ENV": "development",
            "NODE_ENV": "test",
            "M46_ISOLATED_SCAN": "v1",
            "M46_PDF_DB_DRY": "synthetic-observation-only",
        }
        for name in (
            "PGHOSTADDR",
            "PGSERVICE",
            "PGOPTIONS",
            "PGPASSFILE",
            "PGSSLCERT",
            "PGDATABASE",
        ):
            with (
                patch.dict(os.environ, scope | {name: "untrusted"}, clear=True),
                patch("db_verify.parent.seal_parent") as seal,
            ):
                with self.assertRaises(Refused):
                    connect()
                seal.assert_not_called()

    def test_parent_dumpable_seal_blocks_same_uid_proc_access(self):
        # Never change dumpability of the test runner itself. A separate
        # nonprivileged process seals itself, then its actual child tries
        # to read initial environment and a known harmless inherited FD.
        source = str(Path(__file__).resolve().parents[1])
        check = (
            "import os,sys; p=os.getppid(); f=sys.argv[1]; "
            "paths=[f'/proc/{p}/environ',f'/proc/{p}/fd/{f}'];\n"
            "for name in paths:\n try:\n  with open(name,'rb'): pass\n except PermissionError: pass\n else: raise SystemExit(1)\n"
        )
        script = (
            "import os,subprocess,sys; sys.path.insert(0," + repr(source) + "); "
            "from db_verify.parent import seal_parent; seal_parent(); "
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

    def test_child_does_not_inherit_db_or_worker_credentials(self):
        env = {
            "M46_PDF_DB_VERIFIER_DATABASE_URL": "untrusted",
            "M46_WORKER_DATABASE_URL": "untrusted",
            "GITHUB_TOKEN": "untrusted",
            "HTTP_PROXY": "untrusted",
        }
        with (
            patch.dict(os.environ, env, clear=True),
            patch("db_verify.parent.subprocess.Popen", side_effect=OSError) as proc,
        ):
            with self.assertRaises(OSError):
                child(b"{}", time.monotonic() + 2, Event())
            args = proc.call_args.kwargs
            self.assertTrue(args["close_fds"])
            self.assertEqual(
                set(args["env"]),
                {
                    "APP_ENV",
                    "NODE_ENV",
                    "M46_PDF_DB_DRY",
                    "M46_PDF_EVALUATION",
                    "M46_PDF_VERIFIER_ADAPTER",
                    "LANG",
                    "TZ",
                },
            )
            self.assertEqual(proc.call_args.args[0][1:3], ["-I", "-B"])

    def test_output_must_be_exact_non_authority_and_snapshot_bound(self):
        import hashlib

        def digest(data):
            return hashlib.sha256(data).hexdigest()

        snapshot = {"fixture_id": "test-only"}
        manifest = {"members": []}
        body = {
            "schema": "m46-pdf-observation-candidate-v1",
            "authority": "NONE",
            "requires_db_reread": True,
            "observed_environment": "ISOLATED_SIDECAR",
            "lease_snapshot": snapshot,
            "manifest": manifest,
            "manifest_sha256": digest(canonical(manifest)),
        }
        record = {**body, "body_sha256": digest(canonical(body))}
        raw = canonical(record) + b"\n"
        self.assertEqual(json.loads(validate_output(raw, canonical(snapshot))), record)
        for bad in (
            raw[:-1],
            raw + b"{}",
            canonical({**record, "authority": "CLEAN"}) + b"\n",
            canonical({**record, "observed_environment": "NATIVE_SYNTHETIC_ONLY"})
            + b"\n",
            canonical({**record, "body_sha256": "00" * 32}) + b"\n",
            raw[:-2] + b',"authority":"NONE"}\n',
        ):
            with self.assertRaises(Refused):
                validate_output(bad, canonical(snapshot))
        with self.assertRaises(Refused):
            validate_output(raw, b"{}")


if __name__ == "__main__":
    unittest.main()
