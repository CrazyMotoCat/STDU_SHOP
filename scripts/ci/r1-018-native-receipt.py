"""Verify native synthetic R1-018 and CAT-03 closed-current receipts, not release authority."""

import json
import re
import sys
from pathlib import Path

CONTENT = (
    "C18-06: actual auth cookies, all seven staff operations and permission intersections, Origin/CSRF, revoked and forced sessions",
    "C18-07/08: strict slug, DTO/errors, nested and escaped duplicate keys, numeric grammar, exact body and JSONB limits",
    "C18-09/10/12/16: all four template lifecycles, saved preview, immutable published pointer, withdrawal, old draft unavailable, audience separation",
    "C18-11: four real concurrent HTTP CAS pairs blocked at PostgreSQL page root; exactly one commit",
    "C18-11: already-guarded request denied after real permission change during page lock wait",
    "C18-11-TZ: real expiry after page and final audit lock waits; verify actual DB epoch and full rollback",
    "C18-11: forced actual audit INSERT failure rolls back create/save/publish/withdraw independently",
    "C18-13: standard panel uses current public catalog visibility, explicit engineering proof, archived product unavailable without slug leakage",
    "C18-16: corrupt published snapshot fails closed even when structurally valid draft data survives DB CHECK",
    "C18-14: 101+ actual published pages, stable same-order tie and cross-scope cursor rejection, no draft/withdrawn leakage",
    "C18-14-TZ/15: actual audit µs and UUID tie keyset, ACL and old projection before pagination",
)
BROWSER = ("actual production Next + Nest + PostgreSQL staff content acceptance",)
CAT03 = (
    "Stage C current remains closed: upload creates no typed asset or audit SUCCESS, closed HEAD and strict JSON",
    "actual session revocation denies the next typed staff request",
)
NOT_SCHEDULED = (
    "exact upload and replay, no fabricated eligibility or cross-product bytes, role and HEAD boundary",
    "success audit outage rolls back owned staged bytes and all admission rows",
    "quarantined draft binding is revision-specific and cannot be published through V1 or V2",
    "actual scanner broker admits exact synthetic bytes; publish GET/HEAD and terminal revoke",
    "DOC-04 explicit synthetic restart ledger recovery uses actual DB proof and preserves uncertain bytes",
)
KINDS = ("SERVICE", "PANEL", "ARTICLE", "CASE")
BROWSER_CHECKS = (
    "real login via Nest/staff session, mobile width 360",
    *(
        f"360 real create + protected preview {kind}; anonymous unpublished 404"
        for kind in KINDS
    ),
    "anonymous protected preview denied and writer cannot publish",
    "real publisher login, desktop 1280",
    *(
        f"1280 actual publisher read-only {kind}; exact publish pointer, anonymous 200, private projection and audit"
        for kind in KINDS
    ),
    "actual save retains old public revision; real independent writer 409 and explicit local recovery",
    "actual withdraw clears published and draft pointers, public 404, immutable decisions and audit",
    "actual reader role cannot write or publish, direct HTTP 403",
    "public list excludes withdrawn; remaining template projections 200; no browser storage",
)
FILES = {
    "content": ("content-runtime.test.ts", CONTENT, ()),
    "content-browser": ("content-browser-runtime.test.ts", BROWSER, ()),
    "cat03-closed-current": ("cat03-api-http.test.ts", CAT03, NOT_SCHEDULED),
}
SHA = re.compile(r"[a-f0-9]{40}")
ID = re.compile(r"[a-f0-9]{16}")
UUID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique_object(items):
    result = {}
    for key, value in items:
        require(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def receipt(directory, relative):
    path = directory / relative
    require(
        path.is_file() and path.resolve() == path, "missing or non-owned receipt path"
    )
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_object)


def check_suite(directory, name, summary):
    file, passed, not_scheduled = FILES[name]
    require(
        summary
        == {
            "status": "PASS",
            "passed": len(passed),
            "failed": 0,
            "filteredOrPending": len(not_scheduled),
        },
        "suite summary mismatch: " + name,
    )
    data = receipt(directory, name + ".vitest.json")
    counts = {
        "numTotalTests": len(passed) + len(not_scheduled),
        "numPassedTests": len(passed),
        "numPendingTests": len(not_scheduled),
        "numFailedTests": 0,
        "numTodoTests": 0,
        "numFailedTestSuites": 0,
    }
    require(
        data.get("success") is True
        and all(type(data.get(k)) is int and data[k] == v for k, v in counts.items()),
        "incomplete actual test totals: " + name,
    )
    results = data["testResults"]
    require(
        len(results) == 1
        and results[0]["name"].endswith("/apps/api/test/" + file)
        and results[0]["status"] == "passed",
        "wrong actual test file: " + name,
    )
    expected = {
        **{title: "passed" for title in passed},
        **{title: "skipped" for title in not_scheduled},
    }
    observed = {}
    for case in results[0]["assertionResults"]:
        title = case["title"]
        require(title not in observed, "duplicate case: " + name)
        observed[title] = case["status"]
    require(observed == expected, "wrong executed/skipped profile cases: " + name)


def verify(directory, sha, tree):
    directory = Path(directory).resolve(strict=True)
    require(SHA.fullmatch(sha) and SHA.fullmatch(tree), "invalid exact source identity")
    summary = receipt(directory, "summary.json")
    require(
        summary.get("sourceCommit") == sha and summary.get("sourceTree") == tree,
        "wrong tested source",
    )
    require(
        summary.get("native") is True
        and summary.get("dockerUsed") is False
        and summary.get("dbTimezone") == "UTC",
        "incorrect native profile",
    )
    require(
        summary.get("cleaned") is True
        and summary.get("loopbackPortsReleased") is True
        and not any(
            k in summary
            for k in ("runnerFailure", "cleanupErrors", "retainedOwnedDirectory")
        ),
        "owned cleanup not confirmed",
    )
    require(
        set(summary["suites"]) == set(FILES) and set(summary["profiles"]) == set(FILES),
        "incomplete or unexpected suite/profile inventory",
    )
    ids = set()
    for name in FILES:
        check_suite(directory, name, summary["suites"][name])
        profile = summary["profiles"][name]
        ident = profile["runId"]
        require(
            ID.fullmatch(ident) and ident not in ids, "non-unique owned lab identity"
        )
        ids.add(ident)
        cat03 = name == "cat03-closed-current"
        expected = {
            "runId": ident,
            "zone": "Asia/Vladivostok" if name == "content" else "UTC",
            "database": ("stdu_cat03_test_" if cat03 else "stdu_r1_018_test_") + ident,
        }
        if cat03:
            expected.update(policy="INACTIVE", authority="NONE")
        require(profile == expected, "wrong isolated DB/policy profile: " + name)
    browser = receipt(directory, "content-browser/browser-checks.json")
    cleanup = receipt(directory, "content-browser/browser-cleanup.json")
    require(
        browser.get("syntheticOnly") is True
        and browser.get("checks") == list(BROWSER_CHECKS),
        "actual browser path incomplete",
    )
    rows = browser["rows"]
    require(
        [row["kind"] for row in rows] == list(KINDS),
        "four actual template paths required",
    )
    id_set = set()
    for row in rows:
        require(
            row["slug"]
            == "qa-browser-"
            + row["kind"].lower()
            + "-"
            + summary["profiles"]["content-browser"]["runId"],
            "browser receipt from another lab",
        )
        for field in ("created", "published", "publishRequest"):
            value = row[field]
            require(
                UUID.fullmatch(value) and value not in id_set,
                "missing or ambiguous browser identity",
            )
            id_set.add(value)
    for key in ("nextPort", "actualApiPort"):
        require(
            type(browser.get(key)) is int
            and 1024 < browser[key] < 65536
            and cleanup.get(key) == browser[key],
            "incorrect browser cleanup port identity",
        )
    require(
        browser["nextPort"] != browser["actualApiPort"]
        and 3000 not in (browser["nextPort"], browser["actualApiPort"]),
        "overlapping browser service identity",
    )
    require(
        all(cleanup.get(key) is True for key in ("proxy", "next", "nest"))
        and cleanup.get("cleanupErrors") == [],
        "browser cleanup not confirmed",
    )


if __name__ == "__main__":
    verify(*sys.argv[1:])
    print(
        f"R1_018_NATIVE_PASS:{sys.argv[2]}:HTTP=11/11:BROWSER=1/1:CAT03_CLOSED=2/2 (5 admitted cases NOT SCHEDULED):CLEANUP=CONFIRMED:AUTHORITY=NONE"
    )
