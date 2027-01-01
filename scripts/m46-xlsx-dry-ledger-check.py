"""Verify one standalone synthetic XLSX dry run; never produce admission evidence."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[1] / "services/m46-xlsx-evaluation"
# Import ONLY the sealed fixture recipes and their expectation oracle. Do not
# trust the evaluator, the second verifier or the runtime's own validator here.
sys.path.insert(0, str(FIXTURES))
from xlsx_fixtures import (
    AV_CONTROL,
    AV_CONTROL_MEMBER,
    SEALED_DIGESTS,
    build_fixture,
    expected_manifest,
    expected_parts,
)

MAX_BYTES = 131072
RECIPES = ("e2e07-store", "e2e07-deflate", "av-control")
DETECTED = "PASS_REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY"
GAP = "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP"
PROFILE_MANIFESTS = {
    "e2e07-store": "488aecfe1ac3cb8e639de51a90b8b9a5e3eeb8591b81f6b7f779411b5d221f2d",
    "e2e07-deflate": "0c50307c85c8cbf2c6cb4b568830790deda04bab79939ae78dc1b28db80c9af2",
    "av-control": "e0f8fcd6992406e8bf04533175fd9c3426b01a966c6c15e13d73e88c88f7eae2",
}
CALIBRATION = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f"
TOP = {
    "run",
    "task",
    "context",
    "endpoint",
    "daemon",
    "scope",
    "resources",
    "cleanup",
    "retained",
    "clean_client_context",
    "source_commit",
    "negative",
    "positive",
    "result",
    "residual",
}
DOC = {
    "recipe",
    "originalSize",
    "originalSha256",
    "originalReply",
    "manifestSha256",
    "projectionSha256",
    "sheets",
    "rows",
    "cells",
    "members",
    "epoch",
    "instance",
    "probeBeforeMs",
    "probeAfterMs",
    "elapsedMs",
    "outcome",
}
SHA = re.compile(r"[0-9a-f]{40}")
HEX64 = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
RUN = re.compile(r"[0-9a-f]{32}")
INSTANCE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,10}:[0-9]{1,20}"
)
STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z")


def refuse():
    raise ValueError("XLSX dry ledger refused")


def check(ok):
    if not ok:
        refuse()


def unique(pairs):
    out = {}
    for key, value in pairs:
        check(key not in out)
        out[key] = value
    return out


def not_integer(_):
    refuse()


def matches(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None


def number(value, lower, upper):
    return type(value) is int and lower <= value <= upper


def text(value, maximum):
    return (
        type(value) is str
        and 0 < len(value) <= maximum
        and all(32 <= ord(ch) <= 126 for ch in value)
    )


def canonical(value):
    return json.dumps(
        value, ensure_ascii=True, separators=(",", ":"), sort_keys=True
    ).encode("ascii")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read_ledger(root):
    # Unique fresh host directory, never a caller-provided ledger file or log.
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    base = os.open(root, directory_flags)
    try:
        # The outer task directory is exclusively created for this invocation.
        names = os.listdir(base)
        check(
            len(names) == 1
            and re.fullmatch(r"stdu-m46-xlsx-[0-9a-f]{32}-[A-Za-z0-9_-]+", names[0])
        )
        directory = os.open(names[0], directory_flags, dir_fd=base)
        try:
            fd = os.open(
                "ledger.json",
                os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW,
                dir_fd=directory,
            )
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_BYTES)
                raw = stream.read(MAX_BYTES + 1)
                check(len(raw) == info.st_size)
        finally:
            os.close(directory)
    finally:
        os.close(base)
    data = json.loads(
        raw.decode("utf-8"),
        object_pairs_hook=unique,
        parse_float=not_integer,
        parse_constant=not_integer,
    )
    return data, names[0]


def check_resources(records, run):
    prefix = "stdu-m46-xlsx-" + run + "-"
    # One row per creation identity, including independent networkless negative
    # evaluator. No extra record, unknown image, alias, volume or residual.
    roles = {
        ("image", "clam:trial"): None,
        ("image", "evaluator:trial"): None,
        ("network", "scan"): None,
        ("network", "signatures"): None,
        ("container", "signatures"): "clam:trial",
        ("container", "scanner"): "clam:trial",
        ("container", "negative"): "evaluator:trial",
        ("container", "positive"): "evaluator:trial",
    }
    check(type(records) is list and len(records) == len(roles))
    found, ids = {}, set()
    for rec in records:
        check(type(rec) is dict)
        kind, name = rec["kind"], rec["name"]
        check(type(name) is str and name.startswith(prefix))
        ident = (kind, name[len(prefix) :])
        check(ident in roles and ident not in found)
        keys = {"kind", "name", "id", "request_returned", "cleanup"}
        if kind == "container":
            keys.add("image")
            if ident[1] in ("signatures", "negative", "positive"):
                keys.add("exit")
                check(number(rec["exit"], 0, 0))
        check(
            set(rec) == keys
            and rec["request_returned"] is True
            and rec["cleanup"] == "ABSENT"
        )
        uid = rec["id"]
        check(matches(uid, IMAGE if kind == "image" else HEX64))
        check(uid not in ids)
        ids.add(uid)
        found[ident] = rec
    check(set(found) == set(roles))
    for ident, expected_image in roles.items():
        if expected_image is not None:
            check(found[ident]["image"] == found[("image", expected_image)]["id"])


def check_epoch(epoch, before_ms, after_ms):
    check(
        type(epoch) is dict
        and set(epoch) == {"engine", "dbVersion", "dbDate", "fingerprint"}
    )
    engine, version, date = epoch["engine"], epoch["dbVersion"], epoch["dbDate"]
    check(
        engine == "ClamAV 1.4.7"
        and type(version) is str
        and re.fullmatch(r"[1-9][0-9]{0,9}", version)
    )
    check(matches(date, STAMP))
    signed = (
        int(
            datetime.strptime(date, "%Y-%m-%dT%H:%M:%S.000Z")
            .replace(tzinfo=UTC)
            .timestamp()
        )
        * 1000
    )
    check(signed <= before_ms < after_ms <= signed + 86400000)
    check(epoch["fingerprint"] == sha(canonical([engine, version, date])))


def check_negative(obj):
    fixed = {
        "authority": "NONE",
        "result": "NETWORKLESS_XLSX_NEGATIVE_ONLY",
        "pythonVersion": "3.12.16",
        "expatVersion": "expat_2.9.0",
        "zlibVersion": "1.2.13",
        "decoderVersion": "libdeflate 1.23",
        "decoderSha256": "1f21f19cb8406b030cdf01b598ff399e084618e53164b56c813d8c2cd6e88aca",
        "openpyxlVersion": "3.1.5",
        "guardSignals": {"file": "SIGSYS", "socket": "SIGSYS"},
        "networklessRefusal": True,
        "boundaryAccepted": 17,
        "boundaryRefused": 31,
        "boundaryAttempts": 96,
        "physicalTests": 14,
        "verifierTests": 7,
        "fixtureTests": 4,
        "sandboxAndFrameTests": 7,
    }
    # Exact suite sizes from this reviewed revision. A lower or higher count
    # requires explicit review; a boolean is never an integer stand-in.
    check(type(obj) is dict and canonical(obj) == canonical(fixed))


def check_documents(obj, now_ms, result):
    check(
        type(obj) is dict
        and set(obj) == {"authority", "result", "documents", "calibration"}
    )
    check(result in (DETECTED, GAP))
    gap = result == GAP
    check(
        obj["authority"] == "NONE"
        and obj["result"] == (GAP if gap else "REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY")
    )
    calibration = obj["calibration"]
    check(
        type(calibration) is dict
        and set(calibration)
        == {"size", "sha256", "reply", "signature", "sessionRecipe"}
    )
    check(number(calibration["size"], 68, 68) and len(AV_CONTROL.encode("ascii")) == 68)
    check(calibration["sha256"] == CALIBRATION == sha(AV_CONTROL.encode("ascii")))
    check(
        calibration["sessionRecipe"] == "av-control"
        and calibration["reply"] == "DETECTION"
    )
    check(calibration["signature"] in {"Win.Test.EICAR_HDB-1", "Eicar-Test-Signature"})
    docs = obj["documents"]
    check(type(docs) is list and len(docs) == len(RECIPES))
    epoch = instance = previous_end = None
    summary = []
    for doc, recipe in zip(docs, RECIPES, strict=True):
        check(type(doc) is dict and set(doc) == DOC and doc["recipe"] == recipe)
        before, after = doc["probeBeforeMs"], doc["probeAfterMs"]
        check(number(before, now_ms - 3600000, now_ms))
        check(number(after, before + 1, min(now_ms, before + 180000)))
        check(
            number(doc["elapsedMs"], 1, 180000)
            and after - before <= doc["elapsedMs"] + 1
        )
        check(matches(doc["instance"], INSTANCE))
        check_epoch(doc["epoch"], before, after)
        if epoch is not None:
            check(
                doc["epoch"] == epoch
                and doc["instance"] == instance
                and before >= previous_end
            )
        epoch, instance, previous_end = doc["epoch"], doc["instance"], after

        # Regenerate sealed bytes, physical inventory and lexical projections
        # independently; compare canonical encodings, including JSON types.
        data = build_fixture(recipe)
        wanted = expected_manifest(recipe)
        pinned_sha, pinned_size = SEALED_DIGESTS[recipe]
        check((sha(data), len(data)) == (pinned_sha, pinned_size))
        check(
            number(doc["originalSize"], pinned_size, pinned_size)
            and doc["originalSha256"] == pinned_sha
        )
        check(
            wanted["originalSize"] == pinned_size
            and wanted["originalSha256"] == pinned_sha
        )
        check(
            doc["manifestSha256"] == sha(canonical(wanted)) == PROFILE_MANIFESTS[recipe]
        )
        sheets = wanted["sheets"]
        rows = [row for sheet in sheets for row in sheet["rows"]]
        cells = sum(len(row["cells"]) for row in rows)
        check(doc["projectionSha256"] == sha(canonical(sheets)))
        check(
            canonical([doc["sheets"], doc["rows"], doc["cells"]])
            == canonical([len(sheets), len(rows), cells])
        )

        control = recipe == "av-control"
        if control:
            check(
                doc["outcome"]
                == ("REFUSED_CONTROL_NOT_DETECTED" if gap else "REFUSED_DETECTION")
            )
        else:
            check(doc["outcome"] == "OBSERVED_NO_DETECTION")
        allowed_original_replies = (
            ("NO_DETECTION", "DETECTION") if control else ("NO_DETECTION",)
        )
        check(doc["originalReply"] in allowed_original_replies)
        listed = doc["members"]
        parts = expected_parts(recipe)
        check(
            type(listed) is list and len(listed) == len(wanted["members"]) == len(parts)
        )
        detections = 0
        for obs, member, (path, decoded) in zip(
            listed, wanted["members"], parts, strict=True
        ):
            check(type(obs) is dict and set(obs) == set(member) | {"scannerReply"})
            observed = {k: obs[k] for k in member}
            check(canonical(observed) == canonical(member))
            check(
                member["path"] == path
                and (sha(decoded), len(decoded))
                == (member["decodedSha256"], member["decodedSize"])
            )
            start = member["dataOffset"]
            packed = data[start : start + member["packedSize"]]
            check(
                len(packed) == member["packedSize"]
                and sha(packed) == member["packedSha256"]
            )
            target = control and path == AV_CONTROL_MEMBER
            if target:
                check(member["method"] == 8)
                check(
                    (path, len(decoded), sha(decoded))
                    == (
                        "xl/worksheets/sheet2.xml",
                        1164,
                        "2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342",
                    )
                )
            expect_detected = target and not gap
            check(
                obs["scannerReply"]
                == ("DETECTION" if expect_detected else "NO_DETECTION")
            )
            detections += int(expect_detected)
        check(detections == int(control and not gap))
        summary.append(
            {
                "recipe": recipe,
                "originalSha256": pinned_sha,
                "originalSize": pinned_size,
                "originalReply": doc["originalReply"],
                "decodedMembers": len(listed),
                "decodedDetections": detections,
                "manifestSha256": doc["manifestSha256"],
                "projectionSha256": doc["projectionSha256"],
                "sheets": len(sheets),
                "rows": len(rows),
                "cells": cells,
                "outcome": doc["outcome"],
                "elapsedMs": doc["elapsedMs"],
            }
        )
    return summary, epoch, instance


def validate(root, commit):
    check(matches(commit, SHA))
    obj, dirname = read_ledger(root)
    check(
        type(obj) is dict
        and set(obj) == TOP
        and obj["task"] == "M4.6"
        and matches(obj["run"], RUN)
    )
    check(dirname.startswith("stdu-m46-xlsx-" + obj["run"] + "-"))
    check(
        obj["source_commit"] == commit
        and obj["scope"] == "GENERATED_ONLY_XLSX_NO_DB_OR_AUTHORITY"
    )
    check(obj["cleanup"] == "CONFIRMED" and obj["residual"] == [])
    check(
        text(obj["context"], 128)
        and text(obj["clean_client_context"], 128)
        and text(obj["daemon"], 256)
    )
    check(
        text(obj["endpoint"], 256)
        and obj["endpoint"].startswith("unix:///")
        and "@" not in obj["endpoint"]
    )
    check(
        obj["retained"]
        == "shared base images, build cache, owned signature-only bind and ledger"
    )
    check_resources(obj["resources"], obj["run"])
    check_negative(obj["negative"])
    result = obj["result"]
    summary, epoch, instance = check_documents(
        obj["positive"], int(time.time() * 1000), result
    )
    # This gate measures a real, reproducible component result, not a document
    # verdict. A proved coverage gap is a safety refusal, NEVER qualification.
    return {
        "source_commit": commit,
        "run": obj["run"],
        "result": result,
        "decodedControlDetected": result == DETECTED,
        "qualification": "NOT_QUALIFIED"
        if result == GAP
        else "COMPONENT_EVIDENCE_ONLY",
        "authority": "NONE",
        "positiveAdmission": False,
        "databaseProof": False,
        "cleanup": "CONFIRMED",
        "resources": len(obj["resources"]),
        "epoch": epoch,
        "instance": instance,
        "documents": summary,
        "calibration": obj["positive"]["calibration"],
        "pinnedTests": obj["negative"],
    }


if __name__ == "__main__":
    try:
        check(len(sys.argv) == 3)
        print(
            "XLSX_DRY_EVIDENCE "
            + canonical(validate(Path(sys.argv[1]), sys.argv[2])).decode("ascii")
        )
    except (
        OSError,
        ValueError,
        UnicodeError,
        TypeError,
        RecursionError,
        KeyError,
        OverflowError,
    ):
        print("XLSX dry ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
