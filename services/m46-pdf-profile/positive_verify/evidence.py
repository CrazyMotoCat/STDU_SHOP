"""Exact positive-claim correlation; reuse only the reviewed pure evaluator.

The original DB-minted positive snapshot bytes remain the only correlation
input. The temporary legacy Lease representation is solely an internal data
validation/serialization adapter, never a dry receipt or DB authority.
"""

import hashlib
import json
import os

from pdf_text_one.frame import Refused, must
from verifier.evidence import (
    LEASE_SCHEMA as COMPONENT_LEASE,
)
from verifier.evidence import (
    MAX_INPUT,
    MAX_OUTPUT,
    canonical,
    parse_lease,
    serialize_candidate,
)

LEASE_SCHEMA = "m46-pdf-positive-verifier-lease-input-v1"
CANDIDATE_SCHEMA = "m46-pdf-positive-observation-candidate-v1"
MODE = "sealed-synthetic-v1"


def unique(pairs):
    out = {}
    for key, value in pairs:
        must(key not in out, "PDF_POSITIVE_INVALID")
        out[key] = value
    return out


def sha(data):
    return hashlib.sha256(data).hexdigest()


def positive_scope(child=False):
    allowed = {"M46_ISOLATED_SCAN", "M46_PDF_POSITIVE"}
    allowed.add("M46_PDF_EVALUATION" if child else "M46_PDF_POS_VERIFIER_DATABASE_URL")

    def isolated_key(key):
        if key in allowed:
            return True
        upper = key.upper()
        return not (
            upper.startswith(("PG", "POSTGRES_", "M46_", "AWS_"))
            or upper
            in {
                "DATABASE_URL",
                "DIRECT_URL",
                "SHADOW_DATABASE_URL",
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "NO_PROXY",
            }
            or upper.endswith(
                ("_DATABASE_URL", "_PASSWORD", "_TOKEN", "_SECRET", "_CREDENTIALS")
            )
        )

    must(
        os.environ.get("APP_ENV") == "development"
        and os.environ.get("NODE_ENV") == "test"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_PDF_POSITIVE") == MODE
        and all(isolated_key(k) for k in os.environ)
        and (not child or os.environ.get("M46_PDF_EVALUATION") == "PDF-TEXT-1"),
        "ISOLATED_PDF_POSITIVE_REQUIRED",
    )


def parse_positive(raw, now_ms):
    must(type(raw) is bytes and 0 < len(raw) <= MAX_INPUT, "PDF_POSITIVE_INVALID")
    try:
        value = json.loads(raw.decode("ascii"), object_pairs_hook=unique)
        must(
            type(value) is dict
            and value.get("schema") == LEASE_SCHEMA
            and canonical(value) == raw,
            "PDF_POSITIVE_INVALID",
        )
        # The existing pure Lease parser enforces exact shape/types, sealed
        # fixture identity, time, signature, epoch and instance. No old DB call.
        internal = parse_lease(canonical({**value, "schema": COMPONENT_LEASE}), now_ms)
        return internal
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Refused("PDF_POSITIVE_INVALID") from None


def serialize_positive(snapshot, observation, started_ms, finished_ms):
    meta = parse_positive(snapshot, started_ms)
    candidate = json.loads(
        serialize_candidate(meta, observation, started_ms, finished_ms)
    )
    # Retain exact original positive challenge; old component's internal schema
    # can never cross the DB write boundary. Recompute the positive body digest.
    del candidate["body_sha256"]
    candidate["schema"] = CANDIDATE_SCHEMA
    candidate["lease_snapshot"] = json.loads(snapshot)
    encoded = canonical({**candidate, "body_sha256": sha(canonical(candidate))})
    must(len(encoded) <= MAX_OUTPUT, "PDF_POSITIVE_INVALID")
    return encoded


def validate_output(raw, snapshot):
    must(
        type(raw) is bytes and 0 < len(raw) <= MAX_OUTPUT + 1 and raw.endswith(b"\n"),
        "PDF_POSITIVE_INVALID",
    )
    try:
        v = json.loads(raw[:-1].decode("ascii"), object_pairs_hook=unique)
        must(
            type(v) is dict
            and set(v)
            == {
                "schema",
                "authority",
                "requires_db_reread",
                "lease_snapshot",
                "observed_environment",
                "manifest",
                "manifest_sha256",
                "scanner",
                "started_ms",
                "finished_ms",
                "body_sha256",
            }
            and canonical(v) == raw[:-1]
            and v["authority"] == "NONE"
            and v["requires_db_reread"] is True
            and v["schema"] == CANDIDATE_SCHEMA
            and v["observed_environment"] == "ISOLATED_SIDECAR"
            and type(v["lease_snapshot"]) is dict
            and v["lease_snapshot"].get("schema") == LEASE_SCHEMA
            and canonical(v["lease_snapshot"]) == snapshot,
            "PDF_POSITIVE_INVALID",
        )
        body = v.pop("body_sha256")
        must(
            type(body) is str
            and body == sha(canonical(v))
            and v["manifest_sha256"] == sha(canonical(v["manifest"])),
            "PDF_POSITIVE_INVALID",
        )
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Refused("PDF_POSITIVE_INVALID") from None
    return raw[:-1].decode("ascii")
