"""Refuse incomplete exact-candidate isolated M4.6 final hosted evidence.

This validates the runner's sanitized evidence after its real checks and exact
cleanup. It cannot itself establish a scanner verdict or business approval.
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

SOURCE_SERVICES = {
    "m46-signatures",
    "m46-clamd",
    "m46-scanner-smoke",
    "m46-postgres",
    "m46-redis",
    "m46-init",
    "m46-db-proof",
    "m46-api",
    "m46-parser",
    "m46-browser",
    "m46-verifier",
    "m46-worker",
    "m46-readiness",
}
SOURCE_NETWORKS = {
    "m46-scan",
    "m46-signature-egress",
    "m46-stream",
    "m46-db",
    "m46-cache",
    "m46-parse",
    "m46-web",
}
IMAGE_ROLES = {"api", "build", "clam", "parser", "browser"}
SOURCE_KEYS = {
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
    "public_final",
    "restore",
    "result",
    "cleanup",
    "finished",
    "elapsed_seconds",
    "retained",
}
RESTORE_SERVICES = {"m46-postgres", "m46-redis", "m46-api"}
RESTORE_NETWORKS = {"m46-db", "m46-cache", "m46-stream"}
PUBLIC = {
    "result": "PASS_REAL_PUBLIC_TO_TECHNICAL_ONLY",
    "documents": 2,
    "rejected_uploads": 2,
    "pdf_processing": "DENIED",
    "pdf_scan_state": "SCAN_ERROR",
    "pdf_failure_code": "ENCRYPTED_OR_UNSCANNABLE",
    "account_created": False,
    "eligibleForQuote": False,
}
RESTORE_TRUE = {
    "no_restore_grant",
    "wrong_and_missing_rejected",
    "source_unchanged",
    "no_live_scan_lease",
    "expired_issued_grant_denied",
    "revoked_session_denied",
    "l0_original_denied",
    "exact_current_receipt",
    "roles_acl_equal",
    "m46_schema_and_public_inventory_equal",
    "sequences_equal_before_service",
    "old_db_credentials_denied",
    "pre_restore_active_sessions_revoked",
    "previously_active_cookie_denied",
    "restored_public_creation_denied",
}


def require(ok):
    if not ok:
        raise ValueError("M4.6 final ledger refused")


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out)
        out[key] = value
    return out


def refuse_number(_):
    raise ValueError("M4.6 final ledger refused")


def valid(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def timing(value, maximum):
    started, finished = value.get("started"), value.get("finished")
    elapsed = value.get("elapsed_seconds")
    require(
        valid(started, TIME) and valid(finished, TIME) and integer(elapsed, 1, maximum)
    )
    a = datetime.fromisoformat(started)
    b = datetime.fromisoformat(finished)
    wall = (b - a).total_seconds()
    require(0 <= wall <= maximum + 5 and abs(wall - elapsed) <= 5)
    return a, b


def resources(ledger, expected_containers, expected_networks):
    containers, networks = ledger.get("containers"), ledger.get("networks")
    require(type(containers) is dict and type(networks) is dict)
    require(
        set(containers) == expected_containers and set(networks) == expected_networks
    )
    ids = []
    for value in containers.values():
        require(type(value) is dict and set(value) == {"id", "image_id"})
        require(valid(value["id"], ID) and valid(value["image_id"], IMAGE))
        ids.append(value["id"])
    require(all(valid(n, ID) for n in networks.values()))
    ids.extend(networks.values())
    require(len(ids) == len(set(ids)))
    require(
        ledger.get("cleanup") == "CONFIRMED"
        and ledger.get("residual") == []
        and ledger.get("volumes") == []
    )
    return containers, set(ids)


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
    require(type(ledger) is dict and set(ledger) == SOURCE_KEYS)
    require(
        type(ledger["context"]) is str
        and 0 < len(ledger["context"]) <= 128
        and type(ledger["endpoint"]) is str
        and ledger["endpoint"].startswith("unix:///")
        and "@" not in ledger["endpoint"]
        and len(ledger["endpoint"]) <= 256
        and type(ledger["daemon"]) is str
        and 0 < len(ledger["daemon"]) <= 256
        and type(ledger["creation_intents"]) is list
        and 0 < len(ledger["creation_intents"]) <= 128
        and type(ledger["observations"]) is list
        and 0 < len(ledger["observations"]) <= 128
        and type(ledger["retained"]) is str
        and 0 < len(ledger["retained"]) <= 512
    )
    require(
        ledger.get("source_commit") == commit
        and ledger.get("task") == "M4.6"
        and ledger.get("result") == "PASS_M46_ISOLATED_FINAL"
        and valid(ledger.get("run"), RUN)
    )
    project = "stdu-m46-" + ledger["run"]
    require(
        ledger.get("project") == project and path.parent.name.startswith(project + "-")
    )
    source_time = timing(ledger, 3600)
    source_containers, source_ids = resources(ledger, SOURCE_SERVICES, SOURCE_NETWORKS)
    images = ledger.get("images")
    require(type(images) is dict)
    require(set(images) == {project + "-" + role + ":trial" for role in IMAGE_ROLES})
    require(all(valid(i, IMAGE) for i in images.values()))
    require(len(set(images.values())) == len(images))
    for service, role in {
        "m46-api": "api",
        "m46-init": "build",
        "m46-db-proof": "build",
        "m46-clamd": "clam",
        "m46-signatures": "clam",
        "m46-scanner-smoke": "api",
        "m46-parser": "parser",
        "m46-browser": "browser",
        "m46-verifier": "api",
        "m46-worker": "api",
        "m46-readiness": "api",
    }.items():
        require(
            source_containers[service]["image_id"]
            == images[project + "-" + role + ":trial"]
        )

    public = ledger.get("public_final")
    require(type(public) is dict and set(public) == set(PUBLIC))
    require(
        all(type(public[k]) is type(v) and public[k] == v for k, v in PUBLIC.items())
    )

    restore = ledger.get("restore")
    require(type(restore) is dict)
    require(
        set(restore)
        == RESTORE_TRUE
        | {
            "run",
            "project",
            "result",
            "documents",
            "table_count",
            "row_count",
            "cleanup",
            "volumes",
            "residual",
            "started",
            "finished",
            "elapsed_seconds",
            "creation_intent",
            "containers",
            "networks",
        }
    )
    require(
        restore.get("result") == "PASS_PAIRED_SYNTHETIC_RESTORE"
        and valid(restore.get("run"), RUN)
        and restore["run"] != ledger["run"]
        and restore.get("project") == "stdu-m46-restore-" + restore["run"]
        and integer(restore.get("documents"), 5, 5)
        and integer(restore.get("table_count"), 20, 150)
        and integer(restore.get("row_count"), 1, 100000)
    )
    require(
        restore.get("creation_intent")
        == {"services": sorted(RESTORE_SERVICES), "networks": sorted(RESTORE_NETWORKS)}
    )
    require(all(restore.get(k) is True for k in RESTORE_TRUE))
    restore_time = timing(restore, 1200)
    require(source_time[0] <= restore_time[0] <= restore_time[1] <= source_time[1])
    target_containers, target_ids = resources(
        restore, RESTORE_SERVICES, RESTORE_NETWORKS
    )
    require(source_ids.isdisjoint(target_ids))
    # A fresh target reuses only the exact source's approved shared Pg/Redis
    # images and owned API image, not its containers, networks, credentials or data.
    require(
        all(
            target_containers[k]["image_id"] == source_containers[k]["image_id"]
            for k in RESTORE_SERVICES
        )
    )
    return {
        "source_commit": commit,
        "run": ledger["run"],
        "result": ledger["result"],
        "cleanup": "CONFIRMED",
        "public_final": public,
        "restore": {
            "run": restore["run"],
            "result": restore["result"],
            "documents": restore["documents"],
            "table_count": restore["table_count"],
            "row_count": restore["row_count"],
            "elapsed_seconds": restore["elapsed_seconds"],
            "cleanup": "CONFIRMED",
            **{k: True for k in sorted(RESTORE_TRUE)},
        },
    }


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 3)
        print(
            "M46_FINAL_EVIDENCE "
            + json.dumps(
                validate(Path(sys.argv[1]), sys.argv[2]),
                separators=(",", ":"),
                sort_keys=True,
            )
        )
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("M4.6 final ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
