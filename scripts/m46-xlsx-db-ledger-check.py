"""Independent, bounded exact-candidate verifier for isolated XLSX DB dry evidence."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import stat
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

# Existing independent source-side ZIP and source-position oracle only, not a
# DB verifier, parser, runtime observer, or seed evidence implementation.
spec = importlib.util.spec_from_file_location(
    "xlsx_literal_source_policy",
    Path(__file__).with_name("m46-xlsx-literal-ledger-check.py"),
)
if not spec or not spec.loader:
    raise RuntimeError("source policy missing")
literal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(literal)
dry = literal.dry
check, canonical, sha = dry.check, dry.canonical, dry.sha
matches, number, text = dry.matches, dry.number, dry.text
SHA, HEX, RUN, IMAGE = dry.SHA, dry.HEX64, dry.RUN, dry.IMAGE
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
PROJECT_DIR = re.compile(r"stdu-m46-([0-9a-f]{32})-[a-zA-Z0-9_-]{1,48}")
MAX_BYTES = 512 * 1024
MAX_INT = 9007199254740991
PROFILE = "XLSX-TEXT-1-LITERAL-1"
MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
POLICY = "spec-processing-v1"
SCHEMA = "m46-xlsx-literal-db-dry-receipt-v1"
INSTALL_SCHEMA = "m46-xlsx-literal-db-dry-installation-v1"
MODES = {
    "genuine": (
        "GENUINE",
        "PASS_SEALED_XLSX_LITERAL_DB_DRY_NO_AUTHORITY",
        "GENUINE_SEALED_XLSX_LITERAL_DB_DRY_ONLY",
    ),
    "controlled": (
        "CONTROLLED",
        "PASS_CONTROLLED_XLSX_LITERAL_DB_CONTRACT_ONLY",
        "CONTROLLED_XLSX_LITERAL_DB_ONLY",
    ),
}
SERVICE_IMAGE_ROLES = {
    "genuine": {
        "m46-postgres": "postgres:18.6-bookworm",
        "m46-redis": "redis:8.10.1-alpine3.23",
        "m46-init": "build",
        "m46-api": "api",
        "m46-signatures": "clam",
        "m46-clamd": "clam",
        "m46-xlsx-monitor": "api",
        "m46-xlsx-raw": "api",
        "m46-xlsx-verifier": "xlsx-db",
        "m46-xlsx-fixtures": "xlsx-db",
    },
    "controlled": {
        "m46-postgres": "postgres:18.6-bookworm",
        "m46-init": "build",
        "m46-xlsx-control": "xlsx-db",
    },
}
NETWORKS = {
    "genuine": {
        "m46-db",
        "m46-cache",
        "m46-stream",
        "m46-scan",
        "m46-signature-egress",
    },
    "controlled": {"m46-db"},
}
OWNED_IMAGES = {
    "genuine": {"build", "api", "clam", "xlsx", "xlsx-literal", "xlsx-db"},
    "controlled": {"build", "xlsx", "xlsx-literal", "xlsx-db"},
}
SHARED_IMAGES = {
    "genuine": {"postgres:18.6-bookworm", "redis:8.10.1-alpine3.23"},
    "controlled": {"postgres:18.6-bookworm"},
}
PINNED_SHARED_IMAGES = {
    "postgres:18.6-bookworm": "sha256:107127087bab983e534546e8c30085e2ae04e4d805da656d1aee9340e5957fac",
    "redis:8.10.1-alpine3.23": "sha256:d1e21a26915a35a6eb5d820018cd55adfcda02e02f7d629e1f42df397d5494ad",
}
BASE_TOP = {
    "task",
    "run",
    "project",
    "context",
    "endpoint",
    "daemon",
    "started",
    "creation_intents",
    "containers",
    "networks",
    "images",
    "volumes",
    "residual",
    "observations",
    "source_commit",
    "finished",
    "cleanup",
    "retained",
}
PROOF_TOP = {
    "mode",
    "authority",
    "profile",
    "positiveAdmission",
    "databaseProof",
    "evidence",
    "result",
    "documents",
    "decoded_members",
    "occurrences",
    "installation",
    "receipts",
    "ownerReadback",
    "roleAcl",
    "baselineVerified",
    "sharedImages",
    "controlChecks",
}
RECEIPT_KEYS = {
    "schema",
    "authority",
    "profile",
    "policy",
    "positiveAdmission",
    "databaseProof",
    "genuineScannerEvidence",
    "outcome",
    "installation_run",
    "mode",
    "claim_request",
    "close_request",
    "claim_audit_id",
    "close_audit_id",
    "job_id",
    "document_id",
    "inquiry_id",
    "upload_intent_id",
    "fixture_id",
    "source_sha256",
    "source_size",
    "source_mime",
    "raw_body_sha256",
    "verifier_body_sha256",
    "snapshot_sha256",
    "manifest_sha256",
    "projection_sha256",
    "occurrence_inventory_sha256",
    "negative_generation",
    "corpus_generation",
    "health_epoch",
    "scanner_instance",
    "scanner_engine",
    "scanner_db_version",
    "scanner_db_date",
    "scanner_fingerprint",
    "old_job_version",
    "completed_job_version",
    "current_job_version",
    "job_status",
    "source_state",
    "claimed_ms",
    "lease_expires_ms",
    "deadline_ms",
    "closed_at_ms",
    "raw_reply",
    "raw_signature",
    "raw_stream_id",
    "document",
    "calibration",
    "receipt_sha256",
}
READBACK_KEYS = {
    "fixture_id",
    "receipt_sha256",
    "observed_ms",
    "observed_before_deadline",
    "raw_body_sha256",
    "verifier_body_sha256",
    "snapshot_sha256",
    "job_audit_exact",
    "no_positive",
    "staff_denied",
    "guest_denied",
}
DOCUMENT_KEYS = {
    "recipe",
    "originalSize",
    "originalSha256",
    "originalReply",
    "originalSignature",
    "originalStreamId",
    "manifestSha256",
    "projectionSha256",
    "occurrenceInventorySha256",
    "members",
    "occurrences",
    "literalBytes",
    "endVersionId",
    "epoch",
    "instance",
    "probeBeforeMs",
    "probeAfterMs",
    "elapsedMs",
    "outcome",
    "pingId",
    "startVersionId",
    "terminalEof",
}
RECEIPT_UUIDS = {
    "claim_request",
    "close_request",
    "claim_audit_id",
    "close_audit_id",
    "job_id",
    "document_id",
    "inquiry_id",
    "upload_intent_id",
}
RECEIPT_HASHES = {
    "raw_body_sha256",
    "verifier_body_sha256",
    "snapshot_sha256",
    "manifest_sha256",
    "projection_sha256",
    "occurrence_inventory_sha256",
    "source_sha256",
    "receipt_sha256",
    "scanner_fingerprint",
}
READBACK_FLAGS = {
    "observed_before_deadline",
    "job_audit_exact",
    "no_positive",
    "staff_denied",
    "guest_denied",
}

# These exact controls are part of the separate controlled negative contract.
# Agreed with the runner's control probe; absence is never a genuine fallback.
CONTROL_CHECKS = frozenset(
    [
        "installationIdentity",
        "immutableModeRun",
        "baselineCorpus",
        "exactCorpus",
        "distinctPrincipals",
        "legacyMembershipDenied",
        "directTableDenied",
        "crossRoleDenied",
        "ownerRoleDenied",
        "publicWrapperDenied",
        "genericCleanPinReadDenied",
        "realNegativeClose",
        "sourceMismatch",
        "emptyClaimRollback",
        "unrelatedClaimRollback",
        "scanErrorRefused",
        "duplicateChallenge",
        "duplicateRaw",
        "duplicateVerifier",
        "repeatClose",
        "corpusRevocation",
        "healthRevocation",
        "rawVerifierMismatch",
        "occurrencePositionMismatch",
        "mappedControlMiss",
        "malformedEvidence",
        "deadlineEquality",
        "auditRollback",
        "exactNoAuthority",
        "missingPairCloseDenied",
        "healthReplayDenied",
        "invalidClockDenied",
        "immutableEvidenceDenied",
        "oldVersionLeaseDenied",
        "wrongSealDenied",
        "staleMonitorCloseDenied",
        "corpusGenerationRollbackDenied",
        "postInsertExpiryRollback",
    ]
)


def observations(mode):
    base = [
        "exact private generated-only Compose topology, no published ports or retained volumes",
        "exact disposable container/network identities and image/environment attested before execution",
        "independent owner seed readback: exact 3 originals, 20 members, 96 occurrences and unchanged bootstrap corpus",
        "actual distinct TCP logins: only scoped dry functions, raw old MEMBER without USAGE/SET/old EXECUTE, all deny direct receipt tables",
    ]
    if mode == "genuine":
        base.insert(
            2,
            "exact pinned networkless XLSX DB verifier tests 8/8, no skips and no authority",
        )
        return (
            base
            + [
                "actual independent timely committed negative receipt verified for " + recipe
                for recipe in dry.RECIPES
            ]
            + [
                "three actual no-authority receipts, 20 decoded members and 96 occurrences, exact E20 detection and real staff guest denial"
            ]
        )
    return base + [
        "separate fresh controlled PostgreSQL contract matrix passed; no scanner evidence claimed"
    ]


def keys(obj, expected):
    check(type(obj) is dict and set(obj) == expected)


def bounded_integer(value):
    check(re.fullmatch(r"0|[1-9][0-9]{0,15}", value) is not None)
    integer = int(value)
    check(integer <= MAX_INT)
    return integer


def depth(value, level=0):
    check(level <= 16)
    if type(value) is dict:
        for key, child in value.items():
            check(text(key, 128))
            depth(child, level + 1)
    elif type(value) is list:
        for child in value:
            depth(child, level + 1)
    elif type(value) is str:
        # Closed field checks below validate every value; reject nonprintables
        # and runaway scalar payload before using any shape-specific values.
        check(len(value) <= 1024 and all(32 <= ord(ch) <= 126 for ch in value))


def decode(data):
    check(type(data) is bytes and 0 < len(data) <= MAX_BYTES)
    ledger = json.loads(
        data.decode("ascii"),
        object_pairs_hook=dry.unique,
        parse_int=bounded_integer,
        parse_float=dry.not_integer,
        parse_constant=dry.not_integer,
    )
    depth(ledger)
    return ledger


def open_directory(path):
    # Reject symlinks in every ancestor, not just the final ledger name.
    check(path.is_absolute() and ".." not in path.parts)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open("/", flags)
    try:
        for item in path.parts[1:]:
            next_fd = os.open(item, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise


def read_ledger(root):
    base = open_directory(root)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        root_info = os.fstat(base)
        check(root_info.st_uid == os.getuid() and root_info.st_mode & 0o077 == 0)
        names = os.listdir(base)
        check(len(names) == 1 and PROJECT_DIR.fullmatch(names[0]) is not None)
        directory = os.open(names[0], flags, dir_fd=base)
        try:
            info_dir = os.fstat(directory)
            check(info_dir.st_uid == os.getuid() and info_dir.st_mode & 0o077 == 0)
            check(set(os.listdir(directory)) == {"ledger.json", "signatures"})
            signature_dir = os.open("signatures", flags, dir_fd=directory)
            os.close(signature_dir)
            fd = os.open(
                "ledger.json",
                os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW,
                dir_fd=directory,
            )
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                check(
                    stat.S_ISREG(info.st_mode)
                    and info.st_nlink == 1
                    and info.st_uid == os.getuid()
                    and 0 < info.st_size <= MAX_BYTES
                )
                raw = stream.read(MAX_BYTES + 1)
                after = os.fstat(stream.fileno())
                current = os.stat("ledger.json", dir_fd=directory, follow_symlinks=False)

                def identity(st):
                    return (
                        st.st_dev,
                        st.st_ino,
                        st.st_size,
                        st.st_mtime_ns,
                        st.st_ctime_ns,
                        st.st_nlink,
                    )

                check(
                    len(raw) == info.st_size
                    and identity(info) == identity(after) == identity(current)
                )
            current_dir = os.stat(names[0], dir_fd=base, follow_symlinks=False)
            check(
                (current_dir.st_dev, current_dir.st_ino) == (info_dir.st_dev, info_dir.st_ino)
                and os.listdir(base) == names
                and set(os.listdir(directory)) == {"ledger.json", "signatures"}
            )
        finally:
            os.close(directory)
    finally:
        os.close(base)
    return decode(raw), names[0]


def stamp_ms(value):
    check(matches(value, STAMP))
    return (
        int(datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC).timestamp()) * 1000
    )


def check_resources(ledger, mode, start, end):
    project = ledger["project"]
    image_roles = SERVICE_IMAGE_ROLES[mode]
    containers, networks, images, shared = (
        ledger[k] for k in ("containers", "networks", "images", "sharedImages")
    )
    keys(containers, set(image_roles))
    keys(networks, NETWORKS[mode])
    tags = {project + "-" + role + ":trial" for role in OWNED_IMAGES[mode]}
    keys(images, tags)
    keys(shared, SHARED_IMAGES[mode])
    check(shared == {ref: PINNED_SHARED_IMAGES[ref] for ref in SHARED_IMAGES[mode]})
    check(all(matches(value, IMAGE) for value in [*images.values(), *shared.values()]))
    image_ids = [*images.values(), *shared.values()]
    check(len(set(image_ids)) == len(image_ids))
    check(all(matches(value, HEX) for value in networks.values()))
    ids = list(networks.values()) + [v.split(":", 1)[1] for v in image_ids]
    for service, role in image_roles.items():
        rec = containers[service]
        keys(rec, {"id", "image_id"})
        check(matches(rec["id"], HEX))
        expected_image = shared[role] if role in shared else images[project + "-" + role + ":trial"]
        check(rec["image_id"] == expected_image)
        ids.append(rec["id"])
    check(len(set(ids)) == len(ids))
    check(ledger["volumes"] == [] and ledger["residual"] == [] and ledger["cleanup"] == "CONFIRMED")
    intents = ledger["creation_intents"]
    check(type(intents) is list and len(tags) + 1 <= len(intents) <= len(tags) + len(shared) + 1)
    builds, pulls, composed = set(), set(), False
    last = start
    for intent in intents:
        keys(intent, {"kind", "identity", "at"})
        when = stamp_ms(intent["at"])
        check(last <= when <= end and not composed)
        last = when
        ident, kind = intent["identity"], intent["kind"]
        if kind == "build":
            check(type(ident) is str and ident in tags and ident not in builds)
            builds.add(ident)
        elif kind == "pull-shared-image":
            check(type(ident) is str and ident in shared and ident not in pulls)
            pulls.add(ident)
        else:
            check(kind == "compose-create" and builds == tags)
            check(
                canonical(ident)
                == canonical(
                    {
                        "services": sorted(containers),
                        "networks": sorted(networks),
                        "volumes": [],
                    }
                )
            )
            composed = True
    check(composed and builds == tags)


def check_calibration(calibration):
    keys(
        calibration,
        {"size", "sha256", "streamId", "reply", "signature", "sessionRecipe"},
    )
    check(number(calibration["size"], 68, 68) and calibration["sha256"] == dry.CALIBRATION)
    check(
        number(calibration["streamId"], 43, 43)
        and calibration["reply"] == "DETECTION"
        and calibration["signature"] in literal.SIGS
        and calibration["sessionRecipe"] == "av-control"
    )
    return calibration["signature"]


def check_document(doc, recipe, calibration, receipt, now_ms):
    keys(doc, DOCUMENT_KEYS)
    control = recipe == "av-control"
    if control:
        signature = check_calibration(calibration)
    else:
        check(calibration is None)
        signature = None
    check(doc["recipe"] == recipe and doc["terminalEof"] is True)
    check(
        number(doc["pingId"], 1, 1)
        and number(doc["startVersionId"], 2, 2)
        and number(doc["originalStreamId"], 3, 3)
    )
    src, parts, manifest = (
        dry.build_fixture(recipe),
        dry.expected_parts(recipe),
        dry.expected_manifest(recipe),
    )
    check((sha(src), len(src)) == dry.SEALED_DIGESTS[recipe])
    check(
        doc["originalSha256"] == receipt["source_sha256"] == sha(src)
        and number(doc["originalSize"], len(src), len(src))
    )
    check(
        doc["manifestSha256"]
        == receipt["manifest_sha256"]
        == sha(canonical(manifest))
        == dry.PROFILE_MANIFESTS[recipe]
    )
    check(
        doc["projectionSha256"]
        == receipt["projection_sha256"]
        == sha(canonical(manifest["sheets"]))
    )
    before, after = doc["probeBeforeMs"], doc["probeAfterMs"]
    check(
        number(before, receipt["claimed_ms"], receipt["closed_at_ms"] - 1)
        and number(after, before + 1, receipt["closed_at_ms"])
        and after <= now_ms
    )
    check(number(doc["elapsedMs"], 1, 179999) and after - before <= doc["elapsedMs"] + 1)
    check(matches(doc["instance"], dry.INSTANCE) and doc["instance"] == receipt["scanner_instance"])
    epoch = doc["epoch"]
    dry.check_epoch(epoch, before, after)
    check(
        epoch
        == {
            "engine": receipt["scanner_engine"],
            "dbVersion": receipt["scanner_db_version"],
            "dbDate": receipt["scanner_db_date"],
            "fingerprint": receipt["scanner_fingerprint"],
        }
    )
    literal.reply(doc["originalReply"], doc["originalSignature"], control, signature)
    check(
        doc["originalReply"] == receipt["raw_reply"]
        and doc["originalSignature"] == receipt["raw_signature"]
    )
    check(number(receipt["raw_stream_id"], 3, 3))
    members = doc["members"]
    check(type(members) is list and len(members) == len(parts))
    stream = 4
    for member, ref, (path, decoded) in zip(members, manifest["members"], parts, strict=True):
        keys(member, set(ref) | {"streamId", "scannerReply", "signature"})
        check(canonical({k: member[k] for k in ref}) == canonical(ref))
        check(
            path == ref["path"]
            and len(decoded) == ref["decodedSize"]
            and sha(decoded) == ref["decodedSha256"]
        )
        packed = src[ref["dataOffset"] : ref["dataOffset"] + ref["packedSize"]]
        check(len(packed) == ref["packedSize"] and sha(packed) == ref["packedSha256"])
        check(number(member["streamId"], stream, stream))
        literal.reply(
            member["scannerReply"],
            member["signature"],
            control and path == dry.AV_CONTROL_MEMBER,
            signature,
        )
        stream += 1
    wanted = literal.source_occurrences(recipe, manifest, parts)
    check(
        doc["occurrenceInventorySha256"]
        == receipt["occurrence_inventory_sha256"]
        == sha(canonical(wanted))
        == literal.INVENTORIES[recipe]
    )
    rows = doc["occurrences"]
    check(type(rows) is list and len(rows) == len(wanted) == 32)
    check(number(doc["literalBytes"], 239 if control else 183, 239 if control else 183))
    mapped = 0
    for occurrence, ref in zip(rows, wanted, strict=True):
        keys(occurrence, set(ref) | {"streamId", "scannerReply", "signature"})
        check(canonical({k: occurrence[k] for k in ref}) == canonical(ref))
        check(number(occurrence["streamId"], stream, stream))
        target = (
            control
            and ref["sheetId"] == 2
            and ref["cell"] == "E20"
            and ref["sheetPath"] == dry.AV_CONTROL_MEMBER
        )
        if target:
            check(
                ref["ordinal"] == 32
                and ref["literalSize"] == 68
                and ref["literalSha256"] == dry.CALIBRATION
                and stream == 42
            )
        detected = literal.reply(
            occurrence["scannerReply"], occurrence["signature"], target, signature
        )
        check(detected == target)
        mapped += int(detected)
        stream += 1
    check(mapped == int(control))
    if control:
        check(stream == 43 and calibration["streamId"] == stream)
        stream += 1
    check(number(doc["endVersionId"], stream, stream))
    check(doc["outcome"] == ("REFUSED_LITERAL_DETECTION" if control else "OBSERVED_NO_DETECTION"))
    return {
        "fixture_id": recipe,
        "receipt_sha256": receipt["receipt_sha256"],
        "source_sha256": receipt["source_sha256"],
        "manifest_sha256": receipt["manifest_sha256"],
        "projection_sha256": receipt["projection_sha256"],
        "occurrence_inventory_sha256": receipt["occurrence_inventory_sha256"],
        "members": len(members),
        "occurrences": len(rows),
        "literalBytes": doc["literalBytes"],
        "terminalVersionId": stream,
        "terminal_job_version": receipt["current_job_version"],
        "outcome": receipt["outcome"],
        **(
            {
                "mapped_control_stream": 42,
                "calibration_stream": 43,
                "signature": signature,
            }
            if control
            else {}
        ),
    }


def check_genuine(ledger, installation, start, finish, now_ms):
    receipts, readbacks = ledger["receipts"], ledger["ownerReadback"]
    check(
        type(receipts) is list and type(readbacks) is list and len(receipts) == len(readbacks) == 3
    )
    summaries, uuids, hashes = [], set(), set()
    previous_seen, shared_epoch = start, None
    for recipe, receipt, readback in zip(dry.RECIPES, receipts, readbacks, strict=True):
        keys(receipt, RECEIPT_KEYS)
        keys(readback, READBACK_KEYS)
        check(
            receipt["schema"] == SCHEMA
            and receipt["authority"] == "NONE"
            and receipt["profile"] == PROFILE
            and receipt["policy"] == POLICY
            and receipt["positiveAdmission"] is False
            and receipt["databaseProof"] is True
            and receipt["genuineScannerEvidence"] is True
            and receipt["mode"] == "GENUINE"
            and receipt["installation_run"] == installation["installation_run"]
        )
        check(
            receipt["fixture_id"] == recipe == readback["fixture_id"]
            and receipt["source_mime"] == MIME
        )
        expected = (
            "REFUSED_LITERAL_DETECTION_DRY_ONLY"
            if recipe == "av-control"
            else "OBSERVED_NO_DETECTION_DRY_ONLY"
        )
        check(
            receipt["outcome"] == expected
            and receipt["job_status"] == "STOPPED"
            and receipt["source_state"] == "SCAN_ERROR"
        )
        expected_sha, expected_size = dry.SEALED_DIGESTS[recipe]
        check(
            receipt["source_sha256"] == expected_sha
            and number(receipt["source_size"], expected_size, expected_size)
        )
        for field in RECEIPT_UUIDS:
            value = receipt[field]
            check(
                matches(value, UUID_RE)
                and UUID(value).int != 0
                and value not in uuids
                and value != installation["installation_run"]
            )
            uuids.add(value)
        check(all(matches(receipt[field], HEX) for field in RECEIPT_HASHES))
        for field in (
            "raw_body_sha256",
            "verifier_body_sha256",
            "snapshot_sha256",
            "receipt_sha256",
        ):
            value = receipt[field]
            check(value not in hashes and readback[field] == value)
            hashes.add(value)
        check(
            receipt["receipt_sha256"]
            == sha(canonical({k: v for k, v in receipt.items() if k != "receipt_sha256"}))
        )
        check(all(number(receipt[k], 2, 2) for k in ("negative_generation", "corpus_generation")))
        check(number(receipt["health_epoch"], 1, MAX_INT))
        check(
            number(receipt["old_job_version"], 1, 1)
            and number(receipt["completed_job_version"], 2, 2)
            and number(receipt["current_job_version"], 3, 3)
        )
        claimed, expiry, deadline, closed = (
            receipt[k] for k in ("claimed_ms", "lease_expires_ms", "deadline_ms", "closed_at_ms")
        )
        observed = readback["observed_ms"]
        check(
            number(claimed, previous_seen, finish + 999)
            and number(expiry, claimed + 240000, claimed + 240000)
            and number(
                deadline,
                min(claimed + 180000, expiry - 60000),
                min(claimed + 180000, expiry - 60000),
            )
            and number(closed, claimed + 1, deadline - 1)
            and number(observed, closed, min(deadline - 1, finish + 999, now_ms))
        )
        check(all(readback[k] is True for k in READBACK_FLAGS))
        previous_seen = observed
        epoch = tuple(
            receipt[k]
            for k in (
                "health_epoch",
                "scanner_instance",
                "scanner_engine",
                "scanner_db_version",
                "scanner_db_date",
                "scanner_fingerprint",
            )
        )
        check(shared_epoch is None or shared_epoch == epoch)
        shared_epoch = epoch
        summaries.append(
            check_document(receipt["document"], recipe, receipt["calibration"], receipt, now_ms)
        )
    check(ledger["controlChecks"] == {})
    return {
        "receipts": summaries,
        "monitor_epoch": shared_epoch[0],
        "scanner_instance": shared_epoch[1],
        "scanner_fingerprint": shared_epoch[-1],
    }


def validate(root, mode, commit, *, now_ms=None):
    check(mode in MODES and matches(commit, SHA))
    obj, dirname = read_ledger(root)
    keys(obj, BASE_TOP | PROOF_TOP)
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    start, finish = stamp_ms(obj["started"]), stamp_ms(obj["finished"])
    check(start <= finish <= now_ms and now_ms - finish <= 300000 and finish - start <= 3600000)
    mode_name, result, evidence = MODES[mode]
    genuine = mode == "genuine"
    check(
        obj["task"] == "M4.6"
        and obj["mode"] == mode
        and obj["source_commit"] == commit
        and matches(obj["run"], RUN)
        and obj["project"] == "stdu-m46-" + obj["run"]
        and PROJECT_DIR.fullmatch(dirname).group(1) == obj["run"]
    )
    check(
        obj["profile"] == PROFILE
        and obj["authority"] == "NONE"
        and obj["positiveAdmission"] is False
        and obj["databaseProof"] is genuine
        and obj["result"] == result
        and obj["evidence"] == evidence
        and obj["baselineVerified"] is True
    )
    check(
        obj["context"] == "isolated-client"
        and obj["endpoint"] == "unix:///var/run/docker.sock"
        and text(obj["daemon"], 128)
        and re.fullmatch(r"[a-zA-Z0-9:-]+", obj["daemon"]) is not None
    )
    check(
        obj["retained"]
        == "shared base images/build cache; signature-only scratch bind left to disposable VM; ledger retained (no original files)"
    )
    check(obj["observations"] == observations(mode))
    check(canonical(obj["roleAcl"]) == canonical({"raw": True, "verifier": True, "monitor": True}))
    installation = obj["installation"]
    check(
        canonical(installation)
        == canonical(
            {
                "installation_run": str(UUID(hex=obj["run"])),
                "mode": mode_name,
                "profile": PROFILE,
                "schema": INSTALL_SCHEMA,
            }
        )
    )
    check_resources(obj, mode, start, finish)
    actual_counts = (3, 20, 96) if genuine else (0, 0, 0)
    check(
        all(
            number(obj[k], count, count)
            for k, count in zip(
                ("documents", "decoded_members", "occurrences"),
                actual_counts,
                strict=True,
            )
        )
    )
    if genuine:
        extra = check_genuine(obj, installation, start, finish, now_ms)
    else:
        check(obj["receipts"] == obj["ownerReadback"] == [])
        envelope = obj["controlChecks"]
        keys(envelope, {"mode", "genuineScannerEvidence", "installation_run", "checks"})
        check(
            envelope["mode"] == "CONTROLLED"
            and envelope["genuineScannerEvidence"] is False
            and envelope["installation_run"] == installation["installation_run"]
        )
        keys(envelope["checks"], CONTROL_CHECKS)
        check(all(value is True for value in envelope["checks"].values()))
        extra = {"controlled_checks": len(CONTROL_CHECKS)}
    return {
        "source_commit": commit,
        "mode": mode,
        "run": obj["run"],
        "profile": PROFILE,
        "result": result,
        "authority": "NONE",
        "positiveAdmission": False,
        "databaseProof": genuine,
        "documents": actual_counts[0],
        "decoded_members": actual_counts[1],
        "occurrences": actual_counts[2],
        "cleanup": "CONFIRMED",
        **extra,
    }


if __name__ == "__main__":
    try:
        check(len(sys.argv) == 4)
        verified = validate(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
        print("XLSX_DB_DRY_EVIDENCE " + canonical(verified).decode("ascii"))
    except (
        OSError,
        ValueError,
        TypeError,
        RecursionError,
        KeyError,
        AttributeError,
        IndexError,
    ):
        print("XLSX DB dry ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
