"""Pure validator/ownership tests. Never call Docker or report scanner evidence."""

import copy
import hashlib
import json
import sys
import tempfile
import time
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from run import (
    PROFILE,
    Refusal,
    Trial,
    clean_client,
    decode_output,
    docker,
    main,
    validate_negative,
    validate_positive,
    validate_runtime_env,
)

sys.path.insert(0, str(PROFILE / "tests"))
from fixture import file, objects


def sha(data):
    return hashlib.sha256(data).hexdigest()


def synthetic_record():
    # Artificial record solely for testing the host-side evidence validator.
    # This never exits this unit test, is never saved and is NOT scanner proof.
    ms = int(time.time() * 1000) - 100
    instance = "12345678-1234-1234-1234-123456789abc:7:8"
    engine = "ClamAV 1.4.7"
    version = "12345"
    date = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    fingerprint = sha(
        json.dumps([engine, version, date], separators=(",", ":")).encode()
    )
    documents = []

    def sample(page, idx):
        return (
            f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td "
            f"(MX{page + 17}-{idx} | {page + idx + 1}.125 | pcs) Tj ET\n"
        ).encode()

    for pages, streams in ((2, 1), (16, 2)):
        objs, wanted = objects(pages=pages, streams=streams, text=sample)
        data = file(objs)
        members = [
            {
                "object_id": obj,
                "page": page,
                "raw_offset": data.index(raw),
                "raw_size": len(raw),
                "raw_sha256": sha(raw),
                "decoded_size": len(decoded),
                "decoded_sha256": sha(decoded),
                "scanner_reply": "NO_DETECTION",
            }
            for obj, page, raw, decoded in wanted
        ]
        documents.append(
            {
                "profile": "PDF-TEXT-1",
                "environment": "ISOLATED_SIDECAR",
                "instance": instance,
                "original_size": len(data),
                "original_sha256": sha(data),
                "original_reply": "NO_DETECTION",
                "pages": pages,
                "streams": members,
                "engine": engine,
                "db_version": version,
                "db_date": date,
                "fingerprint": fingerprint,
                "probe_before_ms": ms + 1,
                "probe_after_ms": ms + 2,
            }
        )
        ms += 3
    return {
        "authority": "NONE",
        "result": "REAL_ISOLATED_COMPONENT_ONLY",
        "before": {"instance": instance, "ms": documents[0]["probe_before_ms"] - 1},
        "after": {"instance": instance, "ms": ms + 1},
        "documents": documents,
        "separate_av_component_control": "DETECTION",
        "profile_refusals": 3,
    }


class HostChecks(unittest.TestCase):
    def test_receipt_rejects_missing_or_changed_members(self):
        value = synthetic_record()
        validate_positive(value)
        for change in (
            "missing",
            "changed",
            "reordered",
            "instance",
            "native",
            "control",
        ):
            bad = copy.deepcopy(value)
            if change == "missing":
                bad["documents"][1]["streams"].pop()
            elif change == "changed":
                bad["documents"][0]["streams"][0]["decoded_sha256"] = "0" * 64
            elif change == "reordered":
                bad["documents"][1]["streams"].reverse()
            elif change == "instance":
                bad["documents"][1]["instance"] += ":0"
            elif change == "native":
                bad["documents"][0]["environment"] = "NATIVE_SYNTHETIC_ONLY"
            else:
                bad["separate_av_component_control"] = "NO_DETECTION"
            with self.subTest(change=change), self.assertRaises(Refusal):
                validate_positive(bad)

    def test_duplicate_and_authority_fields_refused(self):
        for bad in ('{"authority":"NONE","authority":"NONE"}', '{"authority":"CLEAN"}'):
            with self.assertRaises(Refusal):
                decode_output(bad)

    def test_identity_refuses_foreign_label_or_changed_id(self):
        tr = Trial.__new__(Trial)
        tr.id = "own"
        record = {
            "kind": "container",
            "name": "unique",
            "image": "sha256:" + "a" * 64,
            "id": "b" * 64,
        }
        obj = {
            "Id": "b" * 64,
            "Name": "/unique",
            "Image": record["image"],
            "Config": {"Labels": {"com.stdu.run": "own", "com.stdu.task": "M4.6"}},
        }
        tr.own(record, obj)
        foreign = copy.deepcopy(obj)
        foreign["Config"]["Labels"]["com.stdu.run"] = "foreign"
        changed = copy.deepcopy(obj)
        changed["Id"] = "c" * 64
        for bad in (foreign, changed):
            with self.assertRaises(Refusal):
                tr.own(record, bad)

    def _cleanup_trial(self, record):
        trial = Trial.__new__(Trial)
        trial.id = "own"
        trial.records = [record]
        trial.ledger = {}
        return trial

    def test_unconfirmed_creation_and_foreign_resource_never_removed(self):
        for foreign in (False, True):
            tr = self._cleanup_trial({"kind": "network", "name": "unique"})
            obj = {
                "Id": "b" * 64,
                "Name": "unique",
                "Labels": {"com.stdu.run": "not-own", "com.stdu.task": "M4.6"},
            }
            with (
                patch.object(tr, "verify_target"),
                patch.object(tr, "save"),
                patch.object(
                    tr, "by_name", return_value={"b" * 64} if foreign else set()
                ),
                patch("run.inspect", return_value=obj),
                patch("run.docker") as cmd,
            ):
                with self.assertRaisesRegex(Refusal, "cleanup incomplete"):
                    tr.cleanup()
                cmd.assert_not_called()
                self.assertEqual(tr.ledger["cleanup"], "BLOCKED")
                self.assertEqual(len(tr.ledger["residual"]), 1)

    def test_cleanup_exact_identity_and_confirmed_absence(self):
        ident = "b" * 64
        tr = self._cleanup_trial(
            {"kind": "network", "name": "unique", "id": ident, "request_returned": True}
        )
        obj = {
            "Id": ident,
            "Name": "unique",
            "Labels": {"com.stdu.run": "own", "com.stdu.task": "M4.6"},
            "Containers": {},
        }
        with (
            patch.object(tr, "verify_target"),
            patch.object(tr, "save"),
            patch.object(tr, "by_name", side_effect=[{ident}, set()]),
            patch.object(tr, "ids", return_value=set()),
            patch("run.inspect", return_value=obj),
            patch("run.docker") as cmd,
        ):
            tr.cleanup()
            cmd.assert_called_once_with("network", "rm", ident)
            self.assertEqual(tr.ledger["cleanup"], "CONFIRMED")

    def test_exact_environment_rejects_proxies_credentials_duplicates_and_unknown_keys(
        self,
    ):
        image = ["PATH=/usr/bin", "TZ=UTC", "GPG_KEY=public-fingerprint"]
        override = {"TZ": "UTC", "NODE_ENV": "test"}
        expected = image + ["NODE_ENV=test"]
        validate_runtime_env(image, override, expected)
        for actual in (
            expected + ["HTTP_PROXY=arbitrary"],
            expected + ["SECRET_TOKEN=arbitrary"],
            expected + ["EXTRA=arbitrary"],
            expected + ["TZ=UTC"],
            expected[:-1],
            [
                x.replace(
                    "GPG_KEY=public-fingerprint",
                    "GPG_KEY=https://user:pass@example.invalid",
                )
                for x in expected
            ],
        ):
            with self.assertRaises(Refusal):
                validate_runtime_env(image, override, actual)
        with self.assertRaises(Refusal):
            validate_runtime_env(
                image + ["M46_PDF_EVALUATION=PDF-TEXT-1"], override, expected
            )
        with self.assertRaises(Refusal):
            validate_runtime_env(image + ["HTTPS_PROXY=arbitrary"], override, expected)

    def test_clean_docker_client_drops_inherited_environment_and_config(self):
        with (
            tempfile.TemporaryDirectory() as d,
            patch.dict(
                "os.environ",
                {
                    "HTTP_PROXY": "arbitrary",
                    "DOCKER_CONFIG": "/untrusted",
                    "DOCKER_AUTH_CONFIG": "arbitrary",
                    "DOCKER_CONTEXT": "foreign",
                    "SECRET_TOKEN": "arbitrary",
                },
                clear=True,
            ),
            patch("run._DOCKER_BIN", "/usr/bin/docker"),
        ):
            env = clean_client(Path(d), ["disposable", "unix:///own.sock", "daemon-id"])
            self.assertEqual(
                set(env), {"PATH", "HOME", "DOCKER_CONFIG", "DOCKER_HOST", "LANG", "TZ"}
            )
            self.assertEqual(env["DOCKER_HOST"], "unix:///own.sock")
            self.assertEqual(
                (Path(env["DOCKER_CONFIG"]) / "config.json").read_text(), "{}\n"
            )
            self.assertNotEqual(env["DOCKER_CONFIG"], "/untrusted")
            with (
                patch("run._CLIENT_ENV", env),
                patch("run.call", return_value=b"actual") as run,
            ):
                self.assertEqual(docker("info"), "actual")
                run.assert_called_once_with(
                    ["/usr/bin/docker", "info"], timeout=15, env=env
                )

    def test_pinned_negative_requires_all_groups_and_exact_versions(self):
        # Synthetic validator input is never accepted as an actual scanner observation.
        record = {
            "authority": "NONE",
            "result": "NETWORKLESS_NEGATIVE_ONLY",
            "python_version": "3.12.16",
            "pikepdf_version": "10.19.0",
            "libqpdf_version": "12.4.4",
            "functional_tests": 22,
            "verifier_tests": 10,
            "host_policy_tests": 9,
            "networkless_refusal": True,
            "structural_refusals": 2,
        }
        validate_negative(record)
        for key, val in (
            ("python_version", "3.12.15"),
            ("pikepdf_version", "10.19.1"),
            ("libqpdf_version", "12.4.5"),
            ("functional_tests", 21),
            ("verifier_tests", 9),
            ("host_policy_tests", 8),
            ("networkless_refusal", False),
            ("authority", "CLEAN"),
        ):
            with self.subTest(key=key), self.assertRaises(Refusal):
                validate_negative(record | {key: val})
        for key in ("python_version", "verifier_tests", "host_policy_tests"):
            with self.assertRaises(Refusal):
                validate_negative({k: v for k, v in record.items() if k != key})

    def test_requires_disposable_host_before_docker_and_no_arguments(self):
        with (
            patch.dict("os.environ", {}, clear=True),
            patch("run.endpoint") as endpoint,
        ):
            with self.assertRaises(Refusal):
                Trial()
            endpoint.assert_not_called()
        with (
            patch.object(sys, "argv", ["run.py", "arbitrary"]),
            patch("run.Trial") as tr,
            patch("signal.signal"),
        ):
            self.assertEqual(main(), 1)
            tr.assert_not_called()


if __name__ == "__main__":
    unittest.main()
