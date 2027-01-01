"""Validate exact isolated sealed PDF candidate extraction evidence, never approval."""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path

MAX_BYTES = 131072
HEX = re.compile(r"[a-f0-9]{64}")
SHA = re.compile(r"[a-f0-9]{40}")
RUN = re.compile(r"[a-f0-9]{32}")
IMAGE = re.compile(r"sha256:[a-f0-9]{64}")
COMMON_KEYS = {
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
    "authority",
    "documents",
    "decoded_streams",
    "evidence",
    "result",
    "cleanup",
    "finished",
    "retained",
}
GENUINE = {
    "authority": "SEALED_PDF_CANDIDATES_ONLY",
    "documents": 2,
    "decoded_streams": 34,
    "unsupported_documents": 1,
    "current_qualifications": 0,
    "extracted_documents": 2,
    "extracted_candidates": 68,
    "persisted_runs": 3,
    "persisted_candidates": 132,
    "physical_origins": 132,
    "no_partial": True,
    "scoped_replay": True,
    "overlapping_manual_review": True,
    "revocation_epoch_denied": True,
    "old_generic_admission_denied": True,
    "l0_denied": True,
    "evidence": "GENUINE_SEALED_PDF_EXTRACTION_ONLY",
    "result": "PASS_REAL_ISOLATED_SEALED_PDF_EXTRACTION_ONLY",
}
CONTROLLED = {
    "authority": "NONE",
    "documents": 0,
    "decoded_streams": 0,
    "extracted_documents": 0,
    "extracted_candidates": 0,
    "unit_tests": 18,
    "parser_unit_tests": 9,
    "unit_networkless": True,
    "evidence": "CONTROLLED_PDF_EXTRACTION_DB_ONLY",
    "result": "PASS_CONTROLLED_PDF_EXTRACTION_DB_CONTRACT_ONLY",
}
PROOFS = {"genuine": GENUINE, "controlled": CONTROLLED}
ROLE_IMAGES = {
    "genuine": {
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
    },
    "controlled": {
        "m46-postgres": None,
        "m46-init": "build",
        "m46-pdf-control": "pdf-extract-db",
        "m46-pdf-unit": "pdf-positive-unit",
        "m46-parser-unit": "pdf-parser-unit",
    },
}
NETWORKS = {
    "genuine": {
        "m46-db",
        "m46-cache",
        "m46-stream",
        "m46-scan",
        "m46-signature-egress",
        "m46-pdf-parse",
    },
    "controlled": {"m46-db"},
}
# Controlled builds the reviewed base image too, even though no container has
# that tag. It must still be accounted for and absent after scoped cleanup.
OWNED_IMAGES = {
    "genuine": {"build", "api", "clam", "pdf", "pdf-positive", "pdf-parser"},
    "controlled": {
        "build",
        "pdf",
        "pdf-positive",
        "pdf-positive-unit",
        "pdf-parser-unit",
        "pdf-extract-db",
    },
}


def require(ok):
    if not ok:
        raise ValueError("PDF extraction ledger refused")


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out)
        out[key] = value
    return out


def refuse_number(_):
    raise ValueError("PDF extraction ledger refused noninteger JSON")


def valid_id(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None


def time_value(value):
    require(
        type(value) is str
        and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", value)
    )
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")


def validate(root, mode, commit):
    require(mode in PROOFS and valid_id(commit, SHA))
    require(root.is_dir() and not root.is_symlink())
    paths = list(root.glob("stdu-m46-*/ledger.json"))
    require(len(paths) == 1)
    path = paths[0]
    require(path.is_file() and not path.is_symlink() and not path.parent.is_symlink())
    with path.open("rb") as source:
        data = source.read(MAX_BYTES + 1)
    require(0 < len(data) <= MAX_BYTES)
    ledger = json.loads(
        data,
        object_pairs_hook=unique,
        parse_constant=refuse_number,
        parse_float=refuse_number,
    )
    proof = PROOFS[mode]
    require(type(ledger) is dict and set(ledger) == COMMON_KEYS | set(proof))
    require(
        all(
            type(ledger[key]) is type(value) and ledger[key] == value
            for key, value in proof.items()
        )
    )
    require(
        ledger["source_commit"] == commit
        and ledger["mode"] == mode
        and ledger["task"] == "M4.6"
        and ledger["cleanup"] == "CONFIRMED"
        and ledger["residual"] == []
        and ledger["volumes"] == []
        and valid_id(ledger["run"], RUN)
    )
    project = "stdu-m46-" + ledger["run"]
    require(ledger["project"] == project and path.parent.name.startswith(project + "-"))
    duration = (
        time_value(ledger["finished"]) - time_value(ledger["started"])
    ).total_seconds()
    require(0 < duration <= (60 if mode == "genuine" else 40) * 60)
    for key in ("context", "endpoint", "daemon", "retained"):
        require(type(ledger[key]) is str and 0 < len(ledger[key]) <= 1024)
    require(
        type(ledger["observations"]) is list
        and 0 < len(ledger["observations"]) <= 64
        and all(
            type(note) is str and 0 < len(note) <= 1024
            for note in ledger["observations"]
        )
    )
    require(
        type(ledger["creation_intents"]) is list
        and 0 < len(ledger["creation_intents"]) <= 128
    )
    containers, networks, images = (
        ledger[k] for k in ("containers", "networks", "images")
    )
    require(
        all(type(group) is dict and group for group in (containers, networks, images))
    )
    require(
        set(containers) == set(ROLE_IMAGES[mode]) and set(networks) == NETWORKS[mode]
    )
    require(
        set(images) == {project + "-" + role + ":trial" for role in OWNED_IMAGES[mode]}
    )
    require(
        all(valid_id(value, IMAGE) for value in images.values())
        and len(set(images.values())) == len(images)
    )
    require(
        all(valid_id(value, HEX) for value in networks.values())
        and len(set(networks.values())) == len(networks)
    )
    built, pulled, create = [], [], []
    for intent in ledger["creation_intents"]:
        require(
            type(intent) is dict
            and set(intent) == {"kind", "identity", "at"}
            and time_value(ledger["started"])
            <= time_value(intent["at"])
            <= time_value(ledger["finished"])
        )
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
                    "services": sorted(containers),
                    "networks": sorted(networks),
                    "volumes": [],
                }
            )
            create.append(identity)
        else:
            require(False)
    expected_pulls = ["postgres:18.6-bookworm"] + (
        ["redis:8.10.1-alpine3.23"] if mode == "genuine" else []
    )
    require(
        sorted(built) == sorted(images)
        and len(create) == 1
        and sorted(pulled) == sorted(expected_pulls)
    )
    ids = list(networks.values())
    external = []
    for service, value in containers.items():
        require(
            type(value) is dict
            and set(value) == {"id", "image_id"}
            and valid_id(value["id"], HEX)
            and valid_id(value["image_id"], IMAGE)
        )
        ids.append(value["id"])
        role = ROLE_IMAGES[mode][service]
        if role is None:
            require(value["image_id"] not in images.values())
            external.append(value["image_id"])
        else:
            require(value["image_id"] == images[project + "-" + role + ":trial"])
    require(len(set(ids)) == len(ids) and len(set(external)) == len(external))
    return {
        "source_commit": commit,
        "mode": mode,
        "run": ledger["run"],
        "cleanup": "CONFIRMED",
        **proof,
    }


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 4)
        verified = validate(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
        print(
            "PDF_EXTRACTION_EVIDENCE "
            + json.dumps(verified, separators=(",", ":"), sort_keys=True)
        )
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("PDF extraction ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
