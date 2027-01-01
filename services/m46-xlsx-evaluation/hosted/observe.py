"""Generated-only ClamD observations; never a source of database/admission authority."""

# ruff: noqa: E402 -- isolated Python imports only from these fixed package paths.

from __future__ import annotations

import os
import socket
import sys
import time
from pathlib import Path
from threading import Lock

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
sys.path[:0] = [str(HERE), str(PACKAGE), str(PACKAGE.parent / "m46-pdf-profile")]
from bounded import Refused, canonical, inspect_both, left, need, sha

# Reuse only generic numbered ClamD transport, strict HTTP parsing and immutable
# scanner resource/epoch probe plumbing. No PDF receipt, model, proof or right.
from pdf_text_one.frame import Refused as ProtocolRefusal
from pdf_text_one.observation import _fresh, _resource, _Session, _version
from xlsx_fixtures import (
    AV_CONTROL,
    AV_CONTROL_MEMBER,
    RECIPES,
    SEALED_DIGESTS,
    build_fixture,
    expected_manifest,
    expected_parts,
)

MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SIGNATURES = {
    b"stream: Eicar-Test-Signature FOUND": "Eicar-Test-Signature",
    b"stream: Win.Test.EICAR_HDB-1 FOUND": "Win.Test.EICAR_HDB-1",
}
ACTIVE = Lock()


class Session(_Session):
    def result(self):
        reply = super().result()
        self.last_reply = reply
        return reply

    def observe_stream(self, data, wanted, *, allow_standard=False):
        self.last_reply = None
        try:
            reply = self.scan(data, bytes.fromhex(wanted))
        except ProtocolRefusal as exc:
            if str(exc) != "DETECTION":
                raise
            need(allow_standard and self.last_reply in SIGNATURES, "UNEXPECTED_DETECTION")
            return "DETECTION", SIGNATURES[self.last_reply]
        need(reply == "NO_DETECTION", "UNKNOWN_SCANNER_REPLY")
        return reply, None


def require_scope():
    need(
        os.environ.get("NODE_ENV") == "test"
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("M46_XLSX_EVALUATION") == "XLSX-TEXT-1",
        "ISOLATED_PROFILE_REQUIRED",
    )


def inspect_seal(recipe, src, size, digest, mime, ext, stop, cancelled=None):
    need(
        recipe in RECIPES
        and mime == MIME
        and ext == ".xlsx"
        and (digest, size) == SEALED_DIGESTS[recipe],
        "SOURCE_MISMATCH",
    )
    man, blobs = inspect_both(src, size, digest, stop, cancelled)
    oracle = expected_manifest(recipe)
    parts = expected_parts(recipe)
    need(
        canonical(man) == canonical(oracle)
        and tuple((m["path"], b) for m, b in zip(man["members"], blobs, strict=True)) == parts,
        "FIXTURE_MISMATCH",
    )
    return man, blobs


def _probe(stop, cancelled):
    try:
        return _resource(stop, cancelled)
    except OSError:
        raise Refused("RESOURCE_UNAVAILABLE") from None


def _document(recipe, lease_end, native_port=None, cancelled=None):
    require_scope()
    start = time.monotonic()
    left(lease_end, cancelled)
    stop = min(start + 180, lease_end - 0.001)
    left(stop, cancelled)
    need(ACTIVE.acquire(blocking=False), "WORKER_BUSY")
    try:
        src = build_fixture(recipe)
        expected_sha, expected_size = SEALED_DIGESTS[recipe]
        man, blobs = inspect_seal(
            recipe, src, expected_size, expected_sha, MIME, ".xlsx", stop, cancelled
        )
        port = 3310 if native_port is None else native_port
        need(
            type(port) is int and (port == 3310 if native_port is None else 1024 <= port <= 65535),
            "INVALID_TEST_PORT",
        )
        before = _probe(stop, cancelled) if native_port is None else (None, None)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(min(2, left(stop, cancelled)))
            sock.connect(("127.0.0.1", port))
            sock.setblocking(False)
            sess = Session(sock, stop, cancelled)
            sess.quiet()
            sess.send(b"zIDSESSION\0")
            need(sess.command(b"PING") == b"PONG", "SCANNER_UNAVAILABLE")
            first_raw = sess.command(b"VERSION")
            epoch = _version(first_raw)
            is_control = recipe == "av-control"
            original, original_sig = sess.observe_stream(
                src, expected_sha, allow_standard=is_control
            )
            members = []
            target_sig = None
            for item, blob in zip(man["members"], blobs, strict=True):
                is_target = is_control and item["path"] == AV_CONTROL_MEMBER
                reply, sig = sess.observe_stream(
                    blob, item["decodedSha256"], allow_standard=is_target
                )
                members.append({**item, "scannerReply": reply})
                if is_target:
                    target_sig = sig
            calibration = None
            if is_control:
                marker = AV_CONTROL.encode("ascii")
                need(
                    len(marker) == 68
                    and sha(marker)
                    == "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f",
                    "INVALID_CALIBRATION",
                )
                reply, sig = sess.observe_stream(marker, sha(marker), allow_standard=True)
                need(
                    reply == "DETECTION"
                    and sig
                    and (not original_sig or original_sig == sig)
                    and (not target_sig or target_sig == sig),
                    "CALIBRATION_FAILED",
                )
                calibration = {
                    "reply": reply,
                    "signature": sig,
                    "size": len(marker),
                    "sha256": sha(marker),
                    "sessionRecipe": recipe,
                }
            last_raw = sess.command(b"VERSION")
            last = _version(last_raw)
            need(first_raw == last_raw and epoch == last, "EPOCH_CHANGED")
            sess.end()
            _fresh(last)
            after = _probe(stop, cancelled) if native_port is None else (None, None)
            need(
                native_port is not None or (before[0] == after[0] and before[1] < after[1]),
                "RESOURCE_CHANGED",
            )
        outcome = (
            "OBSERVED_NO_DETECTION"
            if not is_control
            else ("REFUSED_DETECTION" if target_sig else "REFUSED_CONTROL_NOT_DETECTED")
        )
        result = {
            "recipe": recipe,
            "originalSize": len(src),
            "originalSha256": sha(src),
            "originalReply": original,
            "manifestSha256": sha(canonical(man)),
            "projectionSha256": sha(canonical(man["sheets"])),
            "sheets": len(man["sheets"]),
            "rows": sum(len(s["rows"]) for s in man["sheets"]),
            "cells": sum(len(r["cells"]) for s in man["sheets"] for r in s["rows"]),
            "members": members,
            "epoch": {
                "engine": "ClamAV 1.4.7",
                "dbVersion": last.version,
                "dbDate": last.date,
                "fingerprint": last.fingerprint,
            },
            "instance": after[0],
            "probeBeforeMs": before[1],
            "probeAfterMs": after[1],
            "outcome": outcome,
            "elapsedMs": int((time.monotonic() - start) * 1000),
        }
        left(stop, cancelled)
        return result, calibration
    except ProtocolRefusal as e:
        raise Refused(str(e)) from None  # fixed protocol code, not source/signature text
    except (OSError, ValueError, RecursionError, RuntimeError) as e:
        if isinstance(e, Refused):
            raise
        raise Refused("COMPONENT_UNAVAILABLE") from None
    finally:
        ACTIVE.release()


def three_documents(native_port=None):
    docs = []
    calibrations = []
    for recipe in RECIPES:
        doc, control = _document(recipe, time.monotonic() + 181, native_port=native_port)
        if docs:
            need(
                docs[0]["epoch"] == doc["epoch"] and docs[0]["instance"] == doc["instance"],
                "EPOCH_CHANGED",
            )
            if native_port is None:
                need(docs[-1]["probeAfterMs"] <= doc["probeBeforeMs"], "RESOURCE_CHANGED")
        docs.append(doc)
        if control:
            calibrations.append(control)
    need(len(calibrations) == 1 and docs[-1]["recipe"] == "av-control", "INVALID_CALIBRATION")
    outcome = (
        "REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY"
        if docs[-1]["outcome"] == "REFUSED_DETECTION"
        else "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP"
    )
    if native_port is not None:
        outcome = "NATIVE_COMPONENT_ONLY_" + (
            "DECODED_CONTROL_DETECTED"
            if docs[-1]["outcome"] == "REFUSED_DETECTION"
            else "COVERAGE_GAP"
        )
    return {
        "authority": "NONE",
        "result": outcome,
        "documents": docs,
        "calibration": calibrations[0],
    }
