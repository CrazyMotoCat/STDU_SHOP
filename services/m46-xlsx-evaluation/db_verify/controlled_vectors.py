"""Metadata-only vectors for networkless and CONTROLLED database assertions.

Never imported by the genuine verifier or credentialless scanner observer.
"""

from db_verify.codec import CAL_DIGEST, PROFILE, evidence, need
from db_verify.oracle import seed, sha


def verifier_candidate(snapshot_text, snapshot, started, ended, before, after):
    need(snapshot["mode"] == "CONTROLLED")
    oracle = seed(snapshot["fixture_id"])
    control = oracle["fixtureId"] == "av-control"
    sig = "Eicar-Test-Signature"
    doc = {
        k: oracle[k]
        for k in (
            "originalSize",
            "originalSha256",
            "manifestSha256",
            "projectionSha256",
            "occurrenceInventorySha256",
            "literalBytes",
        )
    }
    doc.update(
        {
            "recipe": oracle["fixtureId"],
            "originalReply": "NO_DETECTION",
            "originalSignature": None,
            "originalStreamId": 3,
            "members": [
                {**m, "streamId": i, "scannerReply": "NO_DETECTION", "signature": None}
                for i, m in enumerate(oracle["members"], 4)
            ],
            "occurrences": [
                {
                    **o,
                    "streamId": i,
                    "scannerReply": "DETECTION" if control and i == 42 else "NO_DETECTION",
                    "signature": sig if control and i == 42 else None,
                }
                for i, o in enumerate(oracle["occurrences"], 4 + len(oracle["members"]))
            ],
            "endVersionId": 44 if control else 36 + len(oracle["members"]),
            "pingId": 1,
            "startVersionId": 2,
            "terminalEof": True,
            "epoch": {
                "engine": snapshot["scanner_engine"],
                "dbVersion": snapshot["scanner_db_version"],
                "dbDate": snapshot["scanner_db_date"],
                "fingerprint": snapshot["scanner_fingerprint"],
            },
            "instance": snapshot["scanner_instance"],
            "probeBeforeMs": before,
            "probeAfterMs": after,
            "elapsedMs": ended - started,
            "outcome": "REFUSED_LITERAL_DETECTION" if control else "OBSERVED_NO_DETECTION",
        }
    )
    calibration = (
        {
            "size": 68,
            "sha256": CAL_DIGEST,
            "streamId": 43,
            "reply": "DETECTION",
            "signature": sig,
            "sessionRecipe": "av-control",
        }
        if control
        else None
    )
    return evidence(snapshot_text, snapshot, doc, calibration, started, ended)


def raw_candidate(snapshot, started, ended, before, after, db_date_ms):
    need(snapshot["mode"] == "CONTROLLED")
    att = {
        "engine": snapshot["scanner_engine"],
        "db_version": snapshot["scanner_db_version"],
        "db_date": snapshot["scanner_db_date"],
        "fingerprint": snapshot["scanner_fingerprint"],
        "age_seconds": (started - db_date_ms) // 1000,
        "ready": True,
    }
    body = {
        k: snapshot[k]
        for k in (
            "fixture_id",
            "job_id",
            "job_version",
            "inquiry_id",
            "document_id",
            "lease_hash",
            "lease_expires_ms",
            "source_sha256",
            "source_size",
            "negative_generation",
            "corpus_generation",
            "health_epoch",
            "scanner_instance",
            "installation_run",
            "mode",
            "claim_request",
            "upload_intent_id",
        )
    }
    body.update(
        {
            "schema": "m46-xlsx-literal-raw-observation-v1",
            "authority": "NONE",
            "profile": PROFILE,
            "policy": "spec-processing-v1",
            "producer": "stdu_m46_xlsx_scan_test",
            "complete_trailer": True,
            "raw_reply": "NO_DETECTION",
            "raw_signature": None,
            "raw_stream_id": 3,
            "started_ms": started,
            "finished_ms": ended,
            "duration_ms": ended - started,
            "probe_before_ms": before,
            "probe_after_ms": after,
            "start": att,
            "end": att,
        }
    )
    from db_verify.oracle import canonical

    return canonical({**body, "body_sha256": sha(canonical(body))})
