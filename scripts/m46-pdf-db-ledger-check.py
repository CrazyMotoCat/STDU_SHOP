"""Validate the required exact-candidate PDF DB dry ledger; no scan authority."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

MAX_BYTES = 131072
HEX = re.compile(r"[a-f0-9]{64}")
SHA = re.compile(r"[a-f0-9]{40}")
RUN = re.compile(r"[a-f0-9]{32}")
IMAGE = re.compile(r"sha256:[a-f0-9]{64}")
RESULTS = {
    "genuine": ("PASS_REAL_ISOLATED_DB_DRY_ONLY", 2, 34),
    "controlled": ("PASS_CONTROLLED_DB_CONTRACT_ONLY", 0, 0),
}

SERVICES = {
    "genuine": {
        "m46-postgres",
        "m46-redis",
        "m46-init",
        "m46-api",
        "m46-signatures",
        "m46-clamd",
        "m46-pdf-monitor",
        "m46-pdf-raw",
        "m46-pdf-verifier",
        "m46-pdf-fixtures",
    },
    "controlled": {"m46-postgres", "m46-init", "m46-pdf-control"},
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
    "genuine": {"build", "api", "clam", "pdf", "pdf-db"},
    "controlled": {"build", "pdf", "pdf-db"},
}
EVIDENCE = {"genuine": "GENUINE_PDF_DRY_ONLY", "controlled": "CONTROLLED_DB_ONLY"}


def require(ok):
    if not ok:
        raise ValueError("PDF DB dry ledger refused")


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out)
        out[key] = value
    return out


def valid_id(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None


def validate(root, mode, commit):
    require(mode in RESULTS and valid_id(commit, SHA))
    require(root.is_dir() and not root.is_symlink())
    paths = list(root.glob("stdu-m46-*/ledger.json"))
    require(len(paths) == 1)
    path = paths[0]
    require(path.is_file() and not path.is_symlink() and not path.parent.is_symlink())
    with path.open("rb") as source:
        data = source.read(MAX_BYTES + 1)
    require(0 < len(data) <= MAX_BYTES)
    ledger = json.loads(data, object_pairs_hook=unique)
    require(type(ledger) is dict)
    result, documents, streams = RESULTS[mode]
    require(
        ledger.get("source_commit") == commit
        and ledger.get("mode") == mode
        and ledger.get("result") == result
        and ledger.get("cleanup") == "CONFIRMED"
        and ledger.get("residual") == []
        and ledger.get("volumes") == []
        and ledger.get("authority") == "NONE"
        and ledger.get("evidence") == EVIDENCE[mode]
        and type(ledger.get("documents")) is int
        and ledger["documents"] == documents
        and type(ledger.get("decoded_streams")) is int
        and ledger["decoded_streams"] == streams
        and valid_id(ledger.get("run"), RUN)
    )
    project = "stdu-m46-" + ledger["run"]
    require(
        ledger.get("project") == project and path.parent.name.startswith(project + "-")
    )
    # The runner has independently verified actual identity and absence after
    # cleanup. Refuse missing/duplicate resource IDs in its evidence record.
    containers = ledger.get("containers")
    networks = ledger.get("networks")
    images = ledger.get("images")
    require(
        all(type(group) is dict and group for group in (containers, networks, images))
    )
    require(set(containers) == SERVICES[mode] and set(networks) == NETWORKS[mode])
    require(
        set(images) == {project + "-" + role + ":trial" for role in OWNED_IMAGES[mode]}
    )
    ids = []
    for value in containers.values():
        require(type(value) is dict and valid_id(value.get("id"), HEX))
        require(valid_id(value.get("image_id"), IMAGE))
        ids.append(value["id"])
    require(len(set(ids)) == len(ids))
    require(all(valid_id(value, HEX) for value in networks.values()))
    require(len(set(networks.values())) == len(networks))
    require(all(valid_id(value, IMAGE) for value in images.values()))
    require(len(set(images.values())) == len(images))
    return {
        "source_commit": commit,
        "mode": mode,
        "result": result,
        "authority": "NONE",
        "documents": documents,
        "decoded_streams": streams,
        "cleanup": "CONFIRMED",
        "run": ledger["run"],
    }


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 4)
        verified = validate(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
        print(
            "PDF_DB_DRY_EVIDENCE "
            + json.dumps(verified, separators=(",", ":"), sort_keys=True)
        )
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("PDF DB dry ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
