"""Receipt shape regression controls; these mock fixtures are NOT runtime evidence."""

import copy
import json
import runpy
import tempfile
import unittest
from pathlib import Path

MODULE = runpy.run_path(str(Path(__file__).with_name("r1-018-native-receipt.py")))
SHA = "2" * 40
TREE = "3" * 40


def fixture():
    docs = {}
    summary = {
        "sourceCommit": SHA,
        "sourceTree": TREE,
        "native": True,
        "dockerUsed": False,
        "dbTimezone": "UTC",
        "loopbackPortsReleased": True,
        "cleaned": True,
        "suites": {},
        "profiles": {},
    }
    for i, (name, (file, passed, not_scheduled)) in enumerate(
        MODULE["FILES"].items(), 1
    ):
        ident = str(i) * 16
        cat03 = name == "cat03-closed-current"
        profile = {
            "runId": ident,
            "zone": "Asia/Vladivostok" if name == "content" else "UTC",
            "database": ("stdu_cat03_test_" if cat03 else "stdu_r1_018_test_") + ident,
        }
        if cat03:
            profile.update(policy="INACTIVE", authority="NONE")
        summary["profiles"][name] = profile
        summary["suites"][name] = {
            "status": "PASS",
            "passed": len(passed),
            "failed": 0,
            "filteredOrPending": len(not_scheduled),
        }
        docs[name + ".vitest.json"] = {
            "success": True,
            "numTotalTests": len(passed) + len(not_scheduled),
            "numPassedTests": len(passed),
            "numPendingTests": len(not_scheduled),
            "numFailedTests": 0,
            "numTodoTests": 0,
            "numFailedTestSuites": 0,
            "testResults": [
                {
                    "name": "/synthetic/apps/api/test/" + file,
                    "status": "passed",
                    "assertionResults": [
                        {"title": title, "status": "passed"} for title in passed
                    ]
                    + [
                        {"title": title, "status": "skipped"} for title in not_scheduled
                    ],
                }
            ],
        }
    docs["summary.json"] = summary
    docs["content-browser/browser-checks.json"] = {
        "syntheticOnly": True,
        "checks": list(MODULE["BROWSER_CHECKS"]),
        "rows": [
            {
                "kind": kind,
                "slug": f"qa-browser-{kind.lower()}-{'2' * 16}",
                **{
                    field: f"{i * 3 + j:08x}-0000-4000-8000-000000000001"
                    for j, field in enumerate(
                        ("created", "published", "publishRequest")
                    )
                },
            }
            for i, kind in enumerate(MODULE["KINDS"], 1)
        ],
        "nextPort": 32101,
        "actualApiPort": 32102,
    }
    docs["content-browser/browser-cleanup.json"] = {
        "proxy": True,
        "next": True,
        "nest": True,
        "cleanupErrors": [],
        "nextPort": 32101,
        "actualApiPort": 32102,
    }
    return docs


class RequiredReceipts(unittest.TestCase):
    def verify(self, docs):
        with tempfile.TemporaryDirectory() as path:
            for relative, value in docs.items():
                file = Path(path) / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(json.dumps(value), encoding="utf-8")
            MODULE["verify"](path, SHA, TREE)

    def test_exact_profile_and_cases(self):
        self.verify(fixture())

    def test_fail_closed_missing_wrong_or_merely_claimed_receipts(self):
        mutations = [
            lambda d: d.pop("content-browser/browser-cleanup.json"),
            lambda d: d["summary.json"].update(sourceCommit="1" * 40),
            lambda d: d["summary.json"].update(sourceTree="1" * 40),
            lambda d: d["summary.json"].update(cleaned=False),
            lambda d: d["summary.json"].update(loopbackPortsReleased=False),
            lambda d: d["summary.json"].update(retainedOwnedDirectory="retained"),
            lambda d: d["summary.json"]["profiles"]["cat03-closed-current"].update(
                policy="ACTIVE"
            ),
            lambda d: d["summary.json"]["profiles"]["cat03-closed-current"].update(
                authority="PASSPORT"
            ),
            lambda d: d["summary.json"]["profiles"]["content-browser"].update(
                runId="1" * 16
            ),
            lambda d: d["content.vitest.json"].update(numPendingTests=1),
            lambda d: d["content.vitest.json"]["testResults"][0][
                "assertionResults"
            ].pop(),
            lambda d: d["content.vitest.json"]["testResults"][0]["assertionResults"][
                0
            ].update(status="pending"),
            lambda d: d["cat03-closed-current.vitest.json"]["testResults"][0][
                "assertionResults"
            ][2].update(status="passed"),
            lambda d: d["cat03-closed-current.vitest.json"]["testResults"][0][
                "assertionResults"
            ][2].update(status="pending"),
            lambda d: d["cat03-closed-current.vitest.json"]["testResults"][0][
                "assertionResults"
            ][0].update(status="pending"),
            lambda d: d["content-browser.vitest.json"]["testResults"][0].update(
                name="/mock.ts"
            ),
            lambda d: d["content-browser/browser-checks.json"]["checks"].pop(),
            lambda d: d["content-browser/browser-checks.json"]["rows"][0].update(
                slug="qa-other"
            ),
            lambda d: d["content-browser/browser-cleanup.json"].update(nest=False),
            lambda d: d["content-browser/browser-cleanup.json"].update(
                actualApiPort=32103
            ),
        ]
        for mutate in mutations:
            with self.subTest(mutation=mutate.__code__.co_firstlineno):
                docs = copy.deepcopy(fixture())
                mutate(docs)
                with self.assertRaises((ValueError, KeyError)):
                    self.verify(docs)


if __name__ == "__main__":
    unittest.main()
