"""Refuse incomplete exact-candidate PDF10 paired synthetic recovery evidence.

The actual isolated runner establishes admission, retained proof, and recovery;
this closed metadata validation cannot manufacture any technical authority.
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path

MAX_BYTES = 131072
SHA = re.compile(r"[0-9a-f]{40}")
RUN = re.compile(r"[0-9a-f]{32}")
ID = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")

SOURCE_COMMON = {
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
    "mode",
    "cleanup",
    "finished",
    "retained",
    "elapsed_seconds",
    "restore",
}
SOURCE_PROOF = {
    "authority": "SEALED_PDF_TECHNICAL_ONLY",
    "evidence": "GENUINE_SEALED_PDF_PAIRED_RESTORE",
    "result": "PASS_REAL_ISOLATED_SEALED_PDF_PAIRED_RESTORE",
    "documents": 3,
    "decoded_streams": 36,
    "extracted_documents": 3,
    "extracted_candidates": 72,
    "persisted_runs": 4,
    "expired_issued_grants": 1,
    "persisted_candidates": 72,
    "physical_origins": 72,
    "technical_revisions": 3,
    "technical_events": 8,
    "manual_decisions": 36,
    "match_plans": 39,
    "technical_handoffs": 2,
    "overlap_resolved": 32,
    "current_receipts": 1,
    "current_qualifications": 0,
    "no_duplicate_groups": True,
    "overlap_approval_blocked": True,
    "assignment_stale_denied": True,
    "corpus_reinstate_denied": True,
    "monitor_stopped": True,
    "fresh_pdf_denied": True,
    "retained_after_monitor": True,
    "source_quiesced": True,
    "l0_denied": True,
    "eligibleForQuote": False,
}
SOURCE_ROLE_IMAGES = {
    "m46-postgres": None,
    "m46-redis": None,
    "m46-init": "build",
    "m46-api": "api",
    "m46-signatures": "clam",
    "m46-clamd": "clam",
    "m46-pdf-monitor": "api",
    "m46-pdf-raw": "api",
    "m46-pdf-verifier": "pdf-positive",
    "m46-pdf-fixtures": "pdf",
    "m46-parser": "pdf-parser",
}
SOURCE_NETWORKS = {
    "m46-db",
    "m46-cache",
    "m46-stream",
    "m46-scan",
    "m46-signature-egress",
    "m46-pdf-parse",
}
IMAGE_ROLES = {"build", "api", "clam", "pdf", "pdf-positive", "pdf-parser"}
TARGET_SERVICES = {"m46-postgres", "m46-redis", "m46-api"}
TARGET_NETWORKS = {"m46-db", "m46-cache", "m46-stream"}
TARGET_PROOF = {
    "documents": 3,
    "roles": 22,
    "memberships": 7,
    "db_logins": 8,
    "result": "PASS_PAIRED_SYNTHETIC_PDF_RESTORE",
    "wrong_and_missing_rejected": True,
    "source_unchanged": True,
    "paired_originals_equal": True,
    "source_originals_unchanged": True,
    "source_target_credentials_distinct": True,
    "no_live_scan_lease": True,
    "no_restore_grant": True,
    "old_grant_denied": True,
    "expired_issued_grant_denied": True,
    "revoked_session_denied": True,
    "previously_active_cookie_denied": True,
    "pre_restore_active_sessions_revoked": True,
    "old_db_credentials_denied": True,
    "roles_acl_equal": True,
    "membership_set_false_preserved": True,
    "m46_schema_and_public_inventory_equal": True,
    "sequences_equal_before_service": True,
    "exact_current_receipt": True,
    "exact_physical_origins": True,
    "stale_handoff_denied": True,
    "overlap_warning_preserved": True,
    "fresh_pdf_start_denied": True,
    "l0_original_denied": True,
    "private_9011_9012_denied": True,
    "restored_public_creation_denied": True,
    "foreign_scope_denied": True,
    "role_approval_denied": True,
    "old_session_replay_denied": True,
    "no_new_grant_approval_receipt": True,
    "immutable_history_equal": True,
    "corpus_nonrevival_denied": True,
}
TARGET_COMMON = {
    "run",
    "project",
    "containers",
    "networks",
    "volumes",
    "residual",
    "cleanup",
    "started",
    "finished",
    "elapsed_seconds",
    "creation_intent",
    "table_count",
    "row_count",
}


def require(ok):
    if not ok:
        raise ValueError("PDF paired restore ledger refused")


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out)
        out[key] = value
    return out


def refuse_number(_):
    raise ValueError("PDF paired restore ledger refused noninteger JSON")


def valid(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def bounded_text(value, maximum):
    return type(value) is str and 0 < len(value) <= maximum


def time_value(value):
    require(valid(value, TIME))
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")


def timing(ledger, maximum):
    start, finish = time_value(ledger["started"]), time_value(ledger["finished"])
    elapsed = ledger["elapsed_seconds"]
    wall = (finish - start).total_seconds()
    require(
        integer(elapsed, 1, maximum)
        and 0 <= wall <= maximum + 5
        and abs(wall - elapsed) <= 5
    )
    return start, finish


def resources(ledger, services, networks):
    containers, registered = ledger["containers"], ledger["networks"]
    require(type(containers) is dict and type(registered) is dict)
    require(set(containers) == services and set(registered) == networks)
    ids = list(registered.values())
    require(all(valid(x, ID) for x in ids))
    for value in containers.values():
        require(type(value) is dict and set(value) == {"id", "image_id"})
        require(valid(value["id"], ID) and valid(value["image_id"], IMAGE))
        ids.append(value["id"])
    require(len(ids) == len(set(ids)))
    require(
        ledger["cleanup"] == "CONFIRMED"
        and ledger["residual"] == []
        and ledger["volumes"] == []
    )
    return containers, set(ids)


def exact_proof(value, proof):
    require(
        all(
            type(value[key]) is type(expected) and value[key] == expected
            for key, expected in proof.items()
        )
    )


def validate(root, commit):
    require(valid(commit, SHA) and root.is_dir() and not root.is_symlink())
    paths = list(root.glob("stdu-m46-*/ledger.json"))
    require(len(paths) == 1)
    path = paths[0]
    require(path.is_file() and not path.is_symlink() and not path.parent.is_symlink())
    with path.open("rb") as source:
        raw = source.read(MAX_BYTES + 1)
    require(0 < len(raw) <= MAX_BYTES)
    ledger = json.loads(
        raw,
        object_pairs_hook=unique,
        parse_constant=refuse_number,
        parse_float=refuse_number,
    )
    require(type(ledger) is dict and set(ledger) == SOURCE_COMMON | set(SOURCE_PROOF))
    exact_proof(ledger, SOURCE_PROOF)
    require(
        ledger["source_commit"] == commit
        and ledger["mode"] == "genuine"
        and ledger["task"] == "M4.6"
        and valid(ledger["run"], RUN)
    )
    require(
        bounded_text(ledger["context"], 128)
        and bounded_text(ledger["endpoint"], 256)
        and ledger["endpoint"].startswith("unix:///")
        and "@" not in ledger["endpoint"]
        and bounded_text(ledger["daemon"], 256)
        and bounded_text(ledger["retained"], 1024)
    )
    require(
        type(ledger["observations"]) is list
        and 0 < len(ledger["observations"]) <= 128
        and all(bounded_text(item, 1024) for item in ledger["observations"])
    )
    project = "stdu-m46-" + ledger["run"]
    require(ledger["project"] == project and path.parent.name.startswith(project + "-"))
    source_time = timing(ledger, 4500)
    source_containers, source_ids = resources(
        ledger, set(SOURCE_ROLE_IMAGES), SOURCE_NETWORKS
    )

    images = ledger["images"]
    require(
        type(images) is dict
        and set(images) == {project + "-" + role + ":trial" for role in IMAGE_ROLES}
    )
    require(
        all(valid(x, IMAGE) for x in images.values())
        and len(set(images.values())) == len(images)
    )
    external = []
    for service, role in SOURCE_ROLE_IMAGES.items():
        image_id = source_containers[service]["image_id"]
        if role is None:
            require(image_id not in images.values())
            external.append(image_id)
        else:
            require(image_id == images[project + "-" + role + ":trial"])
    require(len(set(external)) == 2)

    intents = ledger["creation_intents"]
    require(type(intents) is list and 0 < len(intents) <= 128)
    built, pulled, create = [], [], []
    for intent in intents:
        require(type(intent) is dict and set(intent) == {"kind", "identity", "at"})
        require(source_time[0] <= time_value(intent["at"]) <= source_time[1])
        kind, identity = intent["kind"], intent["identity"]
        if kind == "build":
            require(type(identity) is str and identity in images)
            built.append(identity)
        elif kind == "pull-shared-image":
            require(
                type(identity) is str
                and identity in {"postgres:18.6-bookworm", "redis:8.10.1-alpine3.23"}
            )
            pulled.append(identity)
        elif kind == "compose-create":
            require(
                identity
                == {
                    "services": sorted(SOURCE_ROLE_IMAGES),
                    "networks": sorted(SOURCE_NETWORKS),
                    "volumes": [],
                }
            )
            create.append(identity)
        else:
            require(False)
    require(
        sorted(built) == sorted(images)
        and sorted(pulled) == ["postgres:18.6-bookworm", "redis:8.10.1-alpine3.23"]
        and len(create) == 1
    )

    target = ledger["restore"]
    require(type(target) is dict and set(target) == TARGET_COMMON | set(TARGET_PROOF))
    exact_proof(target, TARGET_PROOF)
    require(
        valid(target["run"], RUN)
        and target["run"] != ledger["run"]
        and target["project"] == "stdu-m46-restore-" + target["run"]
        and integer(target["table_count"], 90, 90)
        and integer(target["row_count"], 1, 100000)
    )
    require(
        target["creation_intent"]
        == {"services": sorted(TARGET_SERVICES), "networks": sorted(TARGET_NETWORKS)}
    )
    target_time = timing(target, 1200)
    require(source_time[0] <= target_time[0] <= target_time[1] <= source_time[1])
    target_containers, target_ids = resources(target, TARGET_SERVICES, TARGET_NETWORKS)
    require(source_ids.isdisjoint(target_ids))
    # Exact shared Pg/Redis and source-owned API image only, never reuse live
    # source services, networks, credentials or private storage namespace.
    require(
        all(
            target_containers[k]["image_id"] == source_containers[k]["image_id"]
            for k in TARGET_SERVICES
        )
    )
    return {
        "source_commit": commit,
        "run": ledger["run"],
        "cleanup": "CONFIRMED",
        **SOURCE_PROOF,
        "restore": {
            "run": target["run"],
            "cleanup": "CONFIRMED",
            "table_count": target["table_count"],
            "row_count": target["row_count"],
            "elapsed_seconds": target["elapsed_seconds"],
            **TARGET_PROOF,
        },
    }


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 3)
        print(
            "PDF_RESTORE_EVIDENCE "
            + json.dumps(
                validate(Path(sys.argv[1]), sys.argv[2]),
                separators=(",", ":"),
                sort_keys=True,
            )
        )
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("PDF paired restore ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
