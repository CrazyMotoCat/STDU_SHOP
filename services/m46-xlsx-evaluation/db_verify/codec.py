"""Closed canonical DB challenge and verifier evidence ABI, metadata only."""

from __future__ import annotations

import json
import re
import time
from datetime import UTC, datetime

from db_verify.oracle import canonical, seed, sha

PROFILE = "XLSX-TEXT-1-LITERAL-1"
MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
LOGIN = "stdu_m46_xlsx_verifier_test"
SCHEMA = "m46-xlsx-literal-db-dry-verifier-v1"
SNAPSHOT_SCHEMA = "m46-xlsx-literal-verifier-lease-input-v1"
INSTALLATION_SCHEMA = "m46-xlsx-literal-db-dry-installation-v1"
MAX_INPUT = 4096
MAX_OUTPUT = 96 * 1024
KEYS = frozenset(
    "schema status fixture_id profile policy job_id job_version inquiry_id document_id "
    "lease_hash lease_expires_ms snapshot_ms source_sha256 source_size declared_mime "
    "detected_mime extension corpus_generation health_epoch health_observed_ms scanner_instance "
    "scanner_engine scanner_db_version scanner_db_date scanner_fingerprint installation_run "
    "mode claim_request upload_intent_id claimed_ms deadline_ms negative_generation "
    "manifest_sha256 projection_sha256 occurrence_inventory_sha256".split()
)
DOC_KEYS = frozenset(
    "recipe originalSize originalSha256 originalReply originalSignature originalStreamId "
    "manifestSha256 projectionSha256 occurrenceInventorySha256 members occurrences literalBytes "
    "endVersionId epoch instance probeBeforeMs probeAfterMs outcome elapsedMs "
    "pingId startVersionId terminalEof".split()
)
ENVELOPE_KEYS = frozenset(
    (
        "schema authority producer snapshot snapshotSha256 document calibration "
        "startedAtMs endedAtMs bodySha256"
    ).split()
)
CAL_KEYS = frozenset("size sha256 streamId reply signature sessionRecipe".split())
CAL_DIGEST = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f"
SIGNATURES = {"Eicar-Test-Signature", "Win.Test.EICAR_HDB-1"}
CONTROL_PATH = "xl/worksheets/sheet2.xml"
UUID_PATTERN = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\Z"
)
HEX = re.compile(r"[a-f0-9]{64}\Z")
VERSION = re.compile(r"[1-9][0-9]{0,9}\Z")
DATE = re.compile(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z\Z")
INSTANCE = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]{1,10}:[0-9]{1,20}\Z"
)


class Refused(ValueError):
    pass


def need(ok):
    if not ok:
        raise Refused("XLSX_DB_DRY_REFUSED")


def integer(value, low=0, high=2**53 - 1):
    return type(value) is int and low <= value <= high


def matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def now_ms():
    return time.time_ns() // 1_000_000


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result)
        result[key] = value
    return result


def _refuse(_):
    raise Refused("XLSX_DB_DRY_REFUSED")


def _integer(text):
    need(len(text) <= 16)
    value = int(text)
    need(integer(value))
    return value


def decode(raw, limit):
    """Check transport bounds/depth before JSON parsing; no noncanonical numbers."""
    need(type(raw) is bytes and 0 < len(raw) <= limit and raw.isascii())
    depth = 0
    quoted = escaped = False
    try:
        for c in raw:
            if quoted:
                if escaped:
                    escaped = False
                elif c == 92:
                    escaped = True
                elif c == 34:
                    quoted = False
            elif c == 34:
                quoted = True
            elif c in (123, 91):
                depth += 1
                need(depth <= 16)
            elif c in (125, 93):
                depth -= 1
                need(depth >= 0)
        need(depth == 0 and not quoted)
        result = json.loads(
            raw,
            object_pairs_hook=_pairs,
            parse_int=_integer,
            parse_float=_refuse,
            parse_constant=_refuse,
        )
        need(type(result) is dict and canonical(result) == raw)
        return result
    except (ValueError, TypeError, RecursionError, UnicodeError, OverflowError):
        raise Refused("XLSX_DB_DRY_REFUSED") from None


def _epoch(s, at_ms):
    eng, ver, date, finger = (
        s[k]
        for k in ("scanner_engine", "scanner_db_version", "scanner_db_date", "scanner_fingerprint")
    )
    need(
        eng == "ClamAV 1.4.7"
        and matches(VERSION, ver)
        and matches(DATE, date)
        and matches(HEX, finger)
        and finger == sha(canonical([eng, ver, date]))
    )
    stamp = (
        int(datetime.strptime(date, "%Y-%m-%dT%H:%M:%S.000Z").replace(tzinfo=UTC).timestamp())
        * 1000
    )
    need(0 <= at_ms - stamp <= 86_400_000)
    return {"engine": eng, "dbVersion": ver, "dbDate": date, "fingerprint": finger}


def parse_snapshot(raw, at_ms, expected_run, mode="GENUINE"):
    s = decode(raw, MAX_INPUT)
    need(
        set(s) == KEYS
        and s["schema"] == SNAPSHOT_SCHEMA
        and s["status"] == "LEASED"
        and s["profile"] == PROFILE
        and s["policy"] == "spec-processing-v1"
        and mode in ("GENUINE", "CONTROLLED")
        and s["mode"] == mode
        and s["installation_run"] == expected_run
        and s["detected_mime"] == s["declared_mime"] == MIME
        and s["extension"] == ".xlsx"
    )
    for key in (
        "installation_run",
        "document_id",
        "job_id",
        "inquiry_id",
        "claim_request",
        "upload_intent_id",
    ):
        need(matches(UUID_PATTERN, s[key]))
    for key in (
        "lease_hash",
        "source_sha256",
        "manifest_sha256",
        "projection_sha256",
        "occurrence_inventory_sha256",
        "scanner_fingerprint",
    ):
        need(matches(HEX, s[key]))
    for key in (
        "claimed_ms",
        "deadline_ms",
        "lease_expires_ms",
        "snapshot_ms",
        "health_observed_ms",
        "health_epoch",
        "job_version",
        "corpus_generation",
        "negative_generation",
        "source_size",
    ):
        need(integer(s[key], 1))
    need(
        integer(at_ms)
        and s["claimed_ms"] <= s["snapshot_ms"] <= at_ms
        and 0 <= at_ms - s["snapshot_ms"] <= 5000
        and 0 <= at_ms - s["health_observed_ms"] < 10000
        and s["health_observed_ms"] <= s["snapshot_ms"]
        and s["lease_expires_ms"] - s["claimed_ms"] == 240000
        and at_ms < s["deadline_ms"] == min(s["claimed_ms"] + 180000, s["lease_expires_ms"] - 60000)
        and matches(INSTANCE, s["scanner_instance"])
    )
    _epoch(s, at_ms)
    oracle = seed(s["fixture_id"])
    for key, field in (
        ("source_sha256", "originalSha256"),
        ("source_size", "originalSize"),
        ("manifest_sha256", "manifestSha256"),
        ("projection_sha256", "projectionSha256"),
        ("occurrence_inventory_sha256", "occurrenceInventorySha256"),
    ):
        need(s[key] == oracle[field])
    return s


def _reply(reply, signature, allow=False, require_hit=False):
    need(
        (reply == "NO_DETECTION" and signature is None and not require_hit)
        or (allow and reply == "DETECTION" and type(signature) is str and signature in SIGNATURES)
    )


def validate_document(doc, calibration, snapshot, started, ended, at_ms):
    s = snapshot
    oracle = seed(s["fixture_id"])
    control = s["fixture_id"] == "av-control"
    need(
        type(doc) is dict
        and set(doc) == DOC_KEYS
        and doc["recipe"] == s["fixture_id"]
        and doc["instance"] == s["scanner_instance"]
        and doc["epoch"] == _epoch(s, at_ms)
        and doc["outcome"] == ("REFUSED_LITERAL_DETECTION" if control else "OBSERVED_NO_DETECTION")
        and doc["terminalEof"] is True
        and type(doc["members"]) is list
        and type(doc["occurrences"]) is list
    )
    for key in (
        "originalSha256",
        "originalSize",
        "manifestSha256",
        "projectionSha256",
        "occurrenceInventorySha256",
        "literalBytes",
    ):
        need(canonical(doc[key]) == canonical(oracle[key]))
    for key, wanted in (
        ("pingId", 1),
        ("startVersionId", 2),
        ("originalStreamId", 3),
        ("endVersionId", 44 if control else 36 + len(oracle["members"])),
    ):
        need(type(doc[key]) is int and doc[key] == wanted)
    for value in (
        started,
        ended,
        at_ms,
        doc["probeBeforeMs"],
        doc["probeAfterMs"],
        doc["elapsedMs"],
    ):
        need(integer(value))
    need(
        s["snapshot_ms"]
        <= started
        <= doc["probeBeforeMs"]
        < doc["probeAfterMs"]
        <= ended
        <= at_ms
        < s["deadline_ms"]
        and 0 <= at_ms - doc["probeAfterMs"] <= 5000
        and 0 <= doc["elapsedMs"] <= ended - started + 1
        and ended - started < 180000
    )
    _reply(doc["originalReply"], doc["originalSignature"], allow=control)
    sigs = [doc["originalSignature"]] if doc["originalSignature"] is not None else []
    for i, (actual, expected) in enumerate(zip(doc["members"], oracle["members"], strict=True), 4):
        need(
            type(actual) is dict
            and set(actual) == set(expected) | {"streamId", "scannerReply", "signature"}
        )
        need(
            canonical({k: actual[k] for k in expected}) == canonical(expected)
            and type(actual["streamId"]) is int
            and actual["streamId"] == i
        )
        _reply(
            actual["scannerReply"],
            actual["signature"],
            allow=control and expected["path"] == CONTROL_PATH,
        )
        if actual["signature"] is not None:
            sigs.append(actual["signature"])
    for i, (actual, expected) in enumerate(
        zip(doc["occurrences"], oracle["occurrences"], strict=True), 4 + len(oracle["members"])
    ):
        need(
            type(actual) is dict
            and set(actual) == set(expected) | {"streamId", "scannerReply", "signature"}
        )
        need(
            canonical({k: actual[k] for k in expected}) == canonical(expected)
            and type(actual["streamId"]) is int
            and actual["streamId"] == i
        )
        target = (
            control
            and i == 42
            and expected["sheetPath"] == CONTROL_PATH
            and expected["cell"] == "E20"
        )
        _reply(actual["scannerReply"], actual["signature"], allow=target, require_hit=target)
        if actual["signature"] is not None:
            sigs.append(actual["signature"])
    if control:
        need(
            type(calibration) is dict
            and set(calibration) == CAL_KEYS
            and type(calibration["size"]) is int
            and calibration["size"] == 68
            and type(calibration["streamId"]) is int
            and calibration["streamId"] == 43
            and calibration["sha256"] == CAL_DIGEST
            and calibration["sessionRecipe"] == "av-control"
        )
        _reply(calibration["reply"], calibration["signature"], allow=True, require_hit=True)
        need(bool(sigs) and all(sig == calibration["signature"] for sig in sigs))
    else:
        need(calibration is None)


def evidence(snapshot_text, snapshot, document, calibration, started, ended):
    body = {
        "schema": SCHEMA,
        "authority": "NONE",
        "producer": LOGIN,
        "snapshot": snapshot,
        "snapshotSha256": sha(snapshot_text),
        "document": document,
        "calibration": calibration,
        "startedAtMs": started,
        "endedAtMs": ended,
    }
    return canonical({**body, "bodySha256": sha(canonical(body))})


def validate_output(raw, snapshot_text, snapshot, at_ms):
    try:
        v = decode(raw, MAX_OUTPUT)
        need(
            set(v) == ENVELOPE_KEYS
            and v["schema"] == SCHEMA
            and v["authority"] == "NONE"
            and v["producer"] == LOGIN
            and v["snapshotSha256"] == sha(snapshot_text)
            and canonical(v["snapshot"]) == snapshot_text
            and v["bodySha256"]
            == sha(canonical({k: val for k, val in v.items() if k != "bodySha256"}))
        )
        validate_document(
            v["document"], v["calibration"], snapshot, v["startedAtMs"], v["endedAtMs"], at_ms
        )
        return raw.decode("ascii")
    except (
        ValueError,
        KeyError,
        TypeError,
        IndexError,
        UnicodeError,
        OverflowError,
        RecursionError,
    ):
        raise Refused("XLSX_DB_DRY_REFUSED") from None
