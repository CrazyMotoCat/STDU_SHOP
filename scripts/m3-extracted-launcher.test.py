"""Offline controls for M3 evidence semantics. These do not exercise Docker, AV or DB."""

import base64
import copy
import importlib.util
import subprocess
import sys
import unittest
from itertools import permutations
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
spec = importlib.util.spec_from_file_location(
    "m3_trial", Path(__file__).with_name("m3-extracted-owned-run.py")
)
m3 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m3)


class FormatProofTest(unittest.TestCase):
    def recorded(self, fmt):
        run = uuid4().hex
        candidate = "1" * 40
        project = "stdu-m46-" + run
        role_by_service = m3.IMAGE_ROLES_BY_FORMAT[fmt]
        roles = sorted(set(role_by_service.values()))
        images = {
            f"{project}-{role}:trial": f"sha256:{index:064x}"
            for index, role in enumerate(roles, 1)
        }
        shared = {
            name: f"sha256:{index:064x}"
            for index, name in enumerate(m3.SHARED_IMAGES.values(), 101)
        }
        image = images[f"{project}-browser:trial"]
        containers = {
            name: {
                "id": f"{index:064x}",
                "image_id": shared[m3.SHARED_IMAGES[name]]
                if name in m3.SHARED_IMAGES
                else images[f"{project}-{role_by_service[name]}:trial"],
            }
            for index, name in enumerate(
                sorted(m3.SERVICES_BY_FORMAT[fmt] | {m3.OBSERVER}), 201
            )
        }
        networks = {
            name: f"{index:064x}"
            for index, name in enumerate(sorted(m3.NETWORKS_BY_FORMAT[fmt]), 301)
        }
        fixture = {
            k: str(uuid4()) for k in ("inquiryId", "documentId", "runId", "planId")
        }
        fixture.update(
            format=fmt,
            offers=[
                {"id": str(uuid4()), "revisionId": str(uuid4()), "currency": c}
                for c in ("CNY", "RUB")
            ],
        )
        return {
            "source_commit": candidate,
            "task": m3.TASK,
            "format": fmt,
            "run": run,
            "project": project,
            "daemon": "disposable-example",
            "endpoint": "unix:///example",
            "marker": f"M3_FILE_RUNTIME_PASS:{fmt}:{candidate}",
            "result": "GENUINE_SYNTHETIC_END_TO_END",
            "cleanup": "CONFIRMED",
            "residual": [],
            "volumes": [],
            "retained": "shared bases",
            "observer_blob": "3" * 40,
            "prep_blob": "4" * 40,
            "observer_image": image,
            "source_receipt": list(m3.SOURCES[fmt]),
            "pre_business_sha256": "5" * 64,
            "post_business_sha256": "5" * 64,
            "containers": containers,
            "networks": networks,
            "images": images,
            "shared_images": shared,
            "fixture": fixture,
            "browser": {
                "format": fmt,
                "ordinal": m3.SOURCES[fmt][3],
                "offers": 2,
                "currencies": ["CNY", "RUB"],
                "businessWrites": 0,
            },
        }

    def verify(self, value, fmt):
        def source(args, **_):
            return {
                f"{'1' * 40}:{m3.FILE}": "3" * 40,
                f"{'1' * 40}:{m3.PREP}": "4" * 40,
            }[args[-1]]

        with patch.object(subprocess, "check_output", side_effect=source):
            return m3.verify(value, fmt, "1" * 40)

    def test_strict_positive_shape_for_both_formats(self):
        for fmt in ("csv", "pdf"):
            with self.subTest(fmt=fmt):
                self.assertTrue(self.verify(self.recorded(fmt), fmt))

    def test_integrated_claim_needs_matching_revision_source_db_browser_and_cleanup(
        self,
    ):
        original = self.recorded("csv")
        for field, val in [
            ("cleanup", "BLOCKED"),
            ("residual", ["leftover"]),
            ("volumes", ["unexpected"]),
            ("result", "CONTROLLED"),
            ("marker", None),
            ("source_commit", "e" * 40),
            ("source_receipt", list(m3.SOURCES["pdf"])),
            ("post_business_sha256", "8" * 64),
            ("observer_blob", "9" * 40),
            ("prep_blob", "9" * 40),
            ("observer_image", "sha256:" + "a" * 64),
        ]:
            with self.subTest(field=field):
                value = copy.deepcopy(original)
                value[field] = val
                with self.assertRaises(m3.Error):
                    self.verify(value, "csv")
        for field, val in [
            ("format", "pdf"),
            ("businessWrites", False),
            ("offers", 1),
            ("currencies", ["RUB", "CNY"]),
        ]:
            with self.subTest(browser_field=field):
                value = copy.deepcopy(original)
                value["browser"][field] = val
                with self.assertRaises(m3.Error):
                    self.verify(value, "csv")

    def test_exact_format_resource_inventory(self):
        # Ordinary regression checks for accidentally incomplete or inconsistent
        # diagnostics; only synthetic offline receipts, no daemon interactions.
        for fmt in ("csv", "pdf"):
            full = self.recorded(fmt)
            for group in ("containers", "networks", "images", "shared_images"):
                for key in full[group]:
                    with self.subTest(format=fmt, missing=(group, key)):
                        value = copy.deepcopy(full)
                        value[group].pop(key)
                        with self.assertRaises(m3.Error):
                            self.verify(value, fmt)
            for key, change in (
                (
                    "containers",
                    lambda v: v["m46-parser"].update(id=v["m46-postgres"]["id"]),
                ),
                (
                    "containers",
                    lambda v: v["m46-parser"].update(image_id=v["m46-api"]["image_id"]),
                ),
                ("containers", lambda v: v["m46-api"].update(id="not-an-id")),
                ("networks", lambda v: v.update({"m46-web": v["m46-db"]})),
                ("networks", lambda v: v.update({"m46-web": "no-network-id"})),
                ("images", lambda v: v.update({next(iter(v)): v[next(reversed(v))]})),
                (
                    "shared_images",
                    lambda v: v.update({next(iter(v)): "invalid-shared-id"}),
                ),
            ):
                with self.subTest(
                    format=fmt, identity=key, change=change.__code__.co_firstlineno
                ):
                    value = copy.deepcopy(full)
                    change(value[key])
                    with self.assertRaises(m3.Error):
                        self.verify(value, fmt)
            # Different format cannot share a resource manifest; extra resources
            # are also rejected rather than ignored.
            other = self.recorded("pdf" if fmt == "csv" else "csv")
            for group in ("containers", "networks", "images"):
                with self.subTest(format=fmt, wrong_format=group):
                    value = copy.deepcopy(full)
                    value[group] = other[group]
                    with self.assertRaises(m3.Error):
                        self.verify(value, fmt)
            for group in ("containers", "networks", "images", "shared_images"):
                with self.subTest(format=fmt, extra=group):
                    value = copy.deepcopy(full)
                    value[group]["unexpected"] = next(iter(value[group].values()))
                    with self.assertRaises(m3.Error):
                        self.verify(value, fmt)


class FixtureHashWireTest(unittest.TestCase):
    # Representative encoding from the normal pinned argon2 library: exact
    # generated lengths and m,p,t order; bytes are inert synthetic constants.
    def encoded(self, params, offset=0):
        salt = base64.b64encode(bytes(range(offset, offset + 16))).decode().rstrip("=")
        digest = (
            base64.b64encode(bytes(range(offset, offset + 32))).decode().rstrip("=")
        )
        return f"$argon2id$v=19${params}${salt}${digest}"

    def test_normal_pinned_library_parameter_order(self):
        for parts in permutations(("m=65536", "p=1", "t=3")):
            order = ",".join(parts)
            with self.subTest(order=order):
                values = {
                    "reader": self.encoded(order),
                    "writer": self.encoded(order, 2),
                }
                trial = Mock(spec=["assert_target", "sql"])
                with patch.object(m3, "prep", return_value=values):
                    # No database/auth calls: check only that the ordinary synthetic
                    # result reaches the existing fixture SQL binding stage.
                    result = m3.identities(trial)
                self.assertEqual(len(result), 2)
                trial.sql.assert_called_once()

    def test_only_exact_generated_fixture_profile(self):
        ordinary = self.encoded("m=65536,p=1,t=3")
        for profile in (
            "m=65536,m=65536,t=3",
            "m=65536,p=1,t=3,t=3",
            "m=65536,p=1",
            "m=65536,p=1,t=4",
            "m=65536,p=2,t=3",
            "m=65535,p=1,t=3",
        ):
            with self.subTest(profile=profile):
                trial = Mock(spec=["assert_target", "sql"])
                with (
                    patch.object(
                        m3,
                        "prep",
                        return_value={
                            "reader": self.encoded(profile),
                            "writer": ordinary,
                        },
                    ),
                    self.assertRaises(m3.Error),
                ):
                    m3.identities(trial)
                trial.sql.assert_not_called()
        for invalid in (
            # Keep length/alphabet and alter only the unused low bits of the
            # final symbol. Canonical encoding is required even in test data.
            ordinary[:-1] + "9",
            ordinary + "=",
            ordinary.rsplit("$", 1)[0] + "$abc",
            ordinary.replace("argon2id", "argon2i"),
            ordinary.replace("v=19", "v=16"),
        ):
            trial = Mock(spec=["assert_target", "sql"])
            with (
                patch.object(
                    m3, "prep", return_value={"reader": invalid, "writer": ordinary}
                ),
                self.assertRaises(m3.Error),
            ):
                m3.identities(trial)
            trial.sql.assert_not_called()


if __name__ == "__main__":
    unittest.main()
