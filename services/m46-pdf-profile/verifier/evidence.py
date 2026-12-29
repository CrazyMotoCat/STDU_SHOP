"""Bound real PDF observations to a leased synthetic-source snapshot.

No database client, storage path, network destination, signature or permission.
The snapshot is only a correlation input; it is NOT authenticated by this unit.
Only the future separately restricted verifier principal may read and recheck
the current database state under reviewed transactional policy.
"""

from __future__ import annotations

import dataclasses
import json
import math
import os
import re
import time
import uuid
from datetime import UTC, datetime

from pdf_text_one.frame import Refused, must
from pdf_text_one.observation import Observation, StreamObservation, observe_isolated

from .fixtures import EXPECTED, digest, generate

LEASE_SCHEMA = "m46-pdf-verifier-lease-input-v1"
SCHEMA = "m46-pdf-observation-candidate-v1"
PROFILE = "PDF-TEXT-1"
POLICY = "spec-processing-v1"
MAX_INPUT = 4096
MAX_OUTPUT = 32768
MAX_INTEGER = 2**53 - 1
LEASE_RESERVE_MS = 60_000
LEASE_MAX_MS = 240_000
DB_SNAPSHOT_MAX_MS = 5000
HEALTH_MAX_MS = 10_000
HEX = re.compile(r"[a-f0-9]{64}\Z")
INSTANCE = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]{1,10}:[0-9]{1,20}\Z"
)
UUID = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\Z"
)
VERSION = re.compile(r"[1-9][0-9]{0,9}\Z")
DATE = re.compile(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z\Z")


@dataclasses.dataclass(frozen=True)
class Lease:
    schema: str
    status: str
    fixture_id: str
    profile: str
    policy: str
    job_id: str
    job_version: int
    inquiry_id: str
    document_id: str
    lease_hash: str
    lease_expires_ms: int
    snapshot_ms: int
    source_sha256: str
    source_size: int
    declared_mime: str
    detected_mime: str
    extension: str
    corpus_generation: int
    health_epoch: int
    health_observed_ms: int
    scanner_instance: str
    scanner_engine: str
    scanner_db_version: str
    scanner_db_date: str
    scanner_fingerprint: str


@dataclasses.dataclass(frozen=True)
class BoundOutput:
    data: bytes
    deadline: float


def now_ms():
    return int(time.time() * 1000)


def canonical(value):
    """This v1 ASCII canonical serialization is digest integrity, not a signature."""
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def _int(value, minimum=1, maximum=MAX_INTEGER):
    return type(value) is int and minimum <= value <= maximum


def _matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def _uuid(value):
    if not _matches(UUID, value):
        return False
    return str(uuid.UUID(value)) == value


def _unique(pairs):
    out = {}
    for key, value in pairs:
        must(key not in out, "INVALID_LEASE_METADATA")
        out[key] = value
    return out


def _constant(_):
    raise Refused("INVALID_LEASE_METADATA")


def _signature_fresh(engine, version, date, fingerprint, at_ms):
    must(
        engine == "ClamAV 1.4.7"
        and _matches(VERSION, version)
        and _matches(DATE, date)
        and _matches(HEX, fingerprint),
        "INVALID_SCANNER_METADATA",
    )
    try:
        stamp = int(
            datetime.strptime(date, "%Y-%m-%dT%H:%M:%S.000Z")
            .replace(tzinfo=UTC)
            .timestamp()
            * 1000
        )
    except ValueError:
        raise Refused("INVALID_SCANNER_METADATA") from None
    must(
        0 <= at_ms - stamp <= 86_400_000
        and digest(canonical([engine, version, date])) == fingerprint,
        "STALE_OR_CHANGED_SIGNATURES",
    )


def _validate_initial(metadata, at_ms):
    must(type(metadata) is Lease and _int(at_ms), "INVALID_LEASE_METADATA")
    must(
        metadata.schema == LEASE_SCHEMA
        and metadata.status == "LEASED"
        and metadata.profile == PROFILE
        and metadata.policy == POLICY
        and type(metadata.fixture_id) is str
        and metadata.fixture_id in EXPECTED,
        "INVALID_LEASE_METADATA",
    )
    must(
        all(
            _uuid(x)
            for x in (metadata.job_id, metadata.inquiry_id, metadata.document_id)
        )
        and _int(metadata.job_version, 1, 2**31 - 1)
        and _int(metadata.corpus_generation)
        and _int(metadata.health_epoch)
        and _matches(HEX, metadata.lease_hash),
        "INVALID_LEASE_METADATA",
    )
    must(
        _int(metadata.source_size, 1, 1024 * 1024)
        and _matches(HEX, metadata.source_sha256)
        and metadata.detected_mime == metadata.declared_mime == "application/pdf"
        and metadata.extension == ".pdf"
        and (metadata.source_size, metadata.source_sha256)
        == EXPECTED[metadata.fixture_id],
        "SOURCE_MISMATCH",
    )
    must(
        _int(metadata.snapshot_ms)
        and _int(metadata.lease_expires_ms)
        and 0 <= at_ms - metadata.snapshot_ms <= DB_SNAPSHOT_MAX_MS
        and LEASE_RESERVE_MS < metadata.lease_expires_ms - at_ms
        and metadata.lease_expires_ms - metadata.snapshot_ms <= LEASE_MAX_MS,
        "LEASE_DEADLINE",
    )
    must(
        _int(metadata.health_observed_ms)
        and metadata.health_observed_ms <= metadata.snapshot_ms
        and 0 <= at_ms - metadata.health_observed_ms <= HEALTH_MAX_MS
        and _matches(INSTANCE, metadata.scanner_instance),
        "STALE_OR_CHANGED_SCANNER",
    )
    _signature_fresh(
        metadata.scanner_engine,
        metadata.scanner_db_version,
        metadata.scanner_db_date,
        metadata.scanner_fingerprint,
        at_ms,
    )


def parse_lease(raw, at_ms):
    # The future restricted DB reader passes this exact shape. Unknown keys
    # (including raw token, file/path/URL/password, caller supplied proof) fail.
    must(type(raw) is bytes and 0 < len(raw) <= MAX_INPUT, "INVALID_LEASE_METADATA")
    try:
        value = json.loads(
            raw.decode("ascii"), object_pairs_hook=_unique, parse_constant=_constant
        )
    except (UnicodeError, ValueError, TypeError, RecursionError):
        raise Refused("INVALID_LEASE_METADATA") from None
    must(
        type(value) is dict
        and set(value) == {f.name for f in dataclasses.fields(Lease)},
        "INVALID_LEASE_METADATA",
    )
    metadata = Lease(**value)
    _validate_initial(metadata, at_ms)
    return metadata


def _fixture(metadata):
    try:
        fixture = generate(metadata.fixture_id)
    except ValueError:
        raise Refused("SOURCE_MISMATCH") from None
    must(
        (len(fixture.source), digest(fixture.source))
        == (metadata.source_size, metadata.source_sha256),
        "SOURCE_MISMATCH",
    )
    return fixture


def _member(item, expected, source):
    must(
        type(item) is StreamObservation
        and all(
            type(x) is int
            for x in (
                item.object_id,
                item.page,
                item.raw_offset,
                item.raw_size,
                item.decoded_size,
            )
        ),
        "INCOMPLETE_MANIFEST",
    )
    must(
        (
            item.object_id,
            item.page,
            item.raw_offset,
            item.raw_size,
            item.raw_sha256,
            item.decoded_size,
            item.decoded_sha256,
            item.scanner_reply,
        )
        == (
            expected.object_id,
            expected.page,
            expected.offset,
            len(expected.raw),
            digest(expected.raw),
            len(expected.decoded),
            digest(expected.decoded),
            "NO_DETECTION",
        )
        and source[item.raw_offset : item.raw_offset + item.raw_size] == expected.raw,
        "INCOMPLETE_MANIFEST",
    )
    return dataclasses.asdict(item)


def serialize_candidate(metadata, observation, started_ms, finished_ms):
    """Pure integrity serialization. Never authenticate this output as DB authority.

    Only the real CLI entry supplies observations; pure tests may supply records
    to test rejection. A hash, arbitrary JSON, copied receipt or a compromised
    verifier cannot prove the scanner ran; a restricted live verifier and
    transactional policy are mandatory later.
    """
    _validate_initial(metadata, started_ms)
    must(
        _int(finished_ms)
        and 0 <= finished_ms - started_ms <= 180000
        and LEASE_RESERVE_MS < metadata.lease_expires_ms - finished_ms,
        "LEASE_DEADLINE",
    )
    fixture = _fixture(metadata)
    must(
        type(observation) is Observation
        and observation.profile == PROFILE
        and observation.environment == "ISOLATED_SIDECAR"
        and observation.instance is not None,
        "REAL_ISOLATED_OBSERVATION_REQUIRED",
    )
    must(
        type(observation.original_size) is int
        and type(observation.pages) is int
        and (
            observation.original_sha256,
            observation.original_size,
            observation.pages,
            observation.original_reply,
        )
        == (metadata.source_sha256, metadata.source_size, fixture.pages, "NO_DETECTION")
        and type(observation.streams) is tuple
        and len(observation.streams) == len(fixture.members),
        "INCOMPLETE_MANIFEST",
    )
    must(
        observation.instance == metadata.scanner_instance
        and observation.engine == metadata.scanner_engine
        and observation.db_version == metadata.scanner_db_version
        and observation.db_date == metadata.scanner_db_date
        and observation.fingerprint == metadata.scanner_fingerprint
        and _int(observation.probe_before_ms)
        and _int(observation.probe_after_ms)
        and started_ms
        <= observation.probe_before_ms
        < observation.probe_after_ms
        <= finished_ms
        and finished_ms - observation.probe_after_ms <= DB_SNAPSHOT_MAX_MS,
        "STALE_OR_CHANGED_SCANNER",
    )
    _signature_fresh(
        observation.engine,
        observation.db_version,
        observation.db_date,
        observation.fingerprint,
        finished_ms,
    )
    streams = [
        _member(item, want, fixture.source)
        for item, want in zip(observation.streams, fixture.members, strict=True)
    ]
    manifest = {
        "profile": PROFILE,
        "original_sha256": metadata.source_sha256,
        "original_size": metadata.source_size,
        "pages": fixture.pages,
        "original_reply": "NO_DETECTION",
        "streams": streams,
    }
    candidate = {
        "schema": SCHEMA,
        "authority": "NONE",
        "requires_db_reread": True,
        "lease_snapshot": dataclasses.asdict(metadata),
        "observed_environment": "ISOLATED_SIDECAR",
        "manifest": manifest,
        "manifest_sha256": digest(canonical(manifest)),
        "scanner": {
            "instance": observation.instance,
            "engine": observation.engine,
            "db_version": observation.db_version,
            "db_date": observation.db_date,
            "fingerprint": observation.fingerprint,
            "probe_before_ms": observation.probe_before_ms,
            "probe_after_ms": observation.probe_after_ms,
        },
        "started_ms": started_ms,
        "finished_ms": finished_ms,
    }
    encoded = canonical({**candidate, "body_sha256": digest(canonical(candidate))})
    must(len(encoded) <= MAX_OUTPUT, "OBSERVATION_LIMIT")
    return encoded


def require_scope():
    """Refuse before reading input or opening scanner sockets."""
    must(
        os.environ.get("NODE_ENV") == "test"
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("M46_PDF_EVALUATION") == PROFILE
        and os.environ.get("M46_PDF_VERIFIER_ADAPTER") == "synthetic-observation-only",
        "ISOLATED_PROFILE_REQUIRED",
    )


def run_observer(raw, cancelled=None):
    """One real fixed private sidecar observation, scoped and default off."""
    require_scope()
    must(cancelled is None or not cancelled.is_set(), "CANCELLED")
    start = now_ms()
    monotonic_start = time.monotonic()
    metadata = parse_lease(raw, start)
    fixture = _fixture(metadata)
    budget = min(180_000, metadata.lease_expires_ms - start - LEASE_RESERVE_MS) / 1000
    must(math.isfinite(budget) and budget > 0, "LEASE_DEADLINE")
    deadline = monotonic_start + budget
    obs = observe_isolated(
        fixture.source,
        bytes.fromhex(metadata.source_sha256),
        metadata.source_size,
        deadline,
        declared_type=metadata.declared_mime,
        declared_extension=metadata.extension,
        cancelled=cancelled,
    )
    must(
        time.monotonic() < deadline and (cancelled is None or not cancelled.is_set()),
        "LEASE_DEADLINE",
    )
    encoded = serialize_candidate(metadata, obs, start, now_ms())
    must(
        time.monotonic() < deadline and (cancelled is None or not cancelled.is_set()),
        "LEASE_DEADLINE",
    )
    return BoundOutput(encoded, deadline)
