"""Sealed literal-profile measurement. No arbitrary input, admission or DB authority."""

from __future__ import annotations

import os
import socket
import time

from bounded import Refused, canonical, left, need, sha
from observe import (
    ACTIVE,
    SIGNATURES,
    ProtocolRefusal,
    Session,
    _fresh,
    _probe,
    _version,
    require_scope,
)
from xlsx_fixtures import (
    AV_CONTROL,
    AV_CONTROL_CELL,
    AV_CONTROL_MEMBER,
    RECIPES,
    SEALED_DIGESTS,
    build_fixture,
    expected_manifest,
    expected_parts,
)

PROFILE = "XLSX-TEXT-1-LITERAL-1"
CALIBRATION = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f"
OCC_INTS = {
    "ordinal",
    "sheetId",
    "worksheetMemberIndex",
    "cellStart",
    "cellEnd",
    "tokenStart",
    "tokenEnd",
    "literalMemberIndex",
    "literalStart",
    "literalEnd",
    "literalSize",
}
OCC_KEYS = OCC_INTS | {
    "sheetPath",
    "cell",
    "kind",
    "worksheetMemberSha256",
    "literalMemberPath",
    "literalMemberSha256",
    "literalSha256",
}


def _inspect(src, size, digest, stop, cancelled):
    from literal_bounded import inspect_literal_both

    return inspect_literal_both(src, size, digest, stop, cancelled)


def _whole_source(recipe, stop, cancelled):
    need(type(recipe) is str and recipe in RECIPES, "SOURCE_MISMATCH")
    src = build_fixture(recipe)
    digest, size = SEALED_DIGESTS[recipe]
    need(type(src) is bytes and (sha(src), len(src)) == (digest, size), "SOURCE_MISMATCH")
    man, blobs, occurrences = _inspect(src, size, digest, stop, cancelled)
    need(
        canonical(man) == canonical(expected_manifest(recipe))
        and tuple((m["path"], b) for m, b in zip(man["members"], blobs, strict=True))
        == expected_parts(recipe)
        and all(type(b) is bytes for b in blobs)
        and type(occurrences) is list
        and len(occurrences) == 32,
        "FIXTURE_MISMATCH",
    )
    return src, man, blobs, occurrences


def _streams(recipe, man, blobs, occurrences):
    """Bind each submitted stream to an exact physical occurrence before opening a socket."""
    material = []
    cells = ((s, c) for s in man["sheets"] for r in s["rows"] for c in r["cells"])
    entries = man["members"]
    control = recipe == "av-control"
    for ordinal, ((sheet, cell), o) in enumerate(zip(cells, occurrences, strict=True), 1):
        need(
            type(o) is dict
            and set(o) == OCC_KEYS
            and all(type(o[k]) is int for k in OCC_INTS)
            and o["ordinal"] == ordinal
            and o["sheetId"] == sheet["sheetId"]
            and o["sheetPath"] == sheet["path"]
            and o["cell"] == cell["ref"]
            and o["kind"] == cell["kind"],
            "INVALID_OCCURRENCE",
        )
        wi, li = o["worksheetMemberIndex"], o["literalMemberIndex"]
        need(0 <= wi < len(blobs) and 0 <= li < len(blobs), "INVALID_OCCURRENCE")
        work, member = blobs[wi], blobs[li]
        start, end = o["cellStart"], o["cellEnd"]
        ts, te = o["tokenStart"], o["tokenEnd"]
        ls, le = o["literalStart"], o["literalEnd"]
        need(
            entries[wi]["path"] == sheet["path"]
            and entries[wi]["role"] == "worksheet"
            and entries[wi]["decodedSha256"] == o["worksheetMemberSha256"] == sha(work)
            and entries[li]["path"] == o["literalMemberPath"]
            and entries[li]["decodedSha256"] == o["literalMemberSha256"] == sha(member)
            and 0 <= start < ts < te < end <= len(work)
            and 0 <= ls < le <= len(member)
            and le - ls == o["literalSize"]
            and work[ts:te] == cell["raw"].encode("ascii"),
            "INVALID_OCCURRENCE",
        )
        kind = cell["kind"]
        if kind == "shared":
            attr, opening, closing = ' t="s"', b"<v>", b"</v></c>"
            need(li != wi and entries[li]["path"] == "xl/sharedStrings.xml", "INVALID_OCCURRENCE")
            # Bind the original worksheet index to this physical <si>, not any equal text.
            tag = b"<si><t>"
            index = int(cell["raw"])
            need(index in (0, 1) and member.count(tag) == 2, "INVALID_OCCURRENCE")
            first = member.index(tag)
            pos = first if index == 0 else member.index(tag, first + len(tag))
            need(
                ls == pos + len(tag) and member[le:].startswith(b"</t></si>"), "INVALID_OCCURRENCE"
            )
        elif kind == "inline":
            attr, opening, closing = ' t="inlineStr"', b"<is><t>", b"</t></is></c>"
        else:
            need(kind == "number", "INVALID_OCCURRENCE")
            attr = ' t="n"' if sheet["name"] == "Panel A" else ""
            opening, closing = b"<v>", b"</v></c>"
        prefix = f'<c r="{cell["ref"]}"{attr}>'.encode("ascii") + opening
        need(
            work[start:ts] == prefix
            and work[te:end] == closing
            and (kind == "shared" or (wi, ts, te) == (li, ls, le)),
            "INVALID_OCCURRENCE",
        )
        literal = member[ls:le]
        need(
            literal == cell["value"].encode("ascii") and sha(literal) == o["literalSha256"],
            "INVALID_OCCURRENCE",
        )
        target = (
            control
            and sheet["name"] == "Panel B"
            and sheet["path"] == AV_CONTROL_MEMBER
            and cell["ref"] == AV_CONTROL_CELL
        )
        need((len(literal) == 68 and sha(literal) == CALIBRATION) == target, "INVALID_CALIBRATION")
        if target:
            need(
                ordinal == 32 and kind == "inline" and literal == AV_CONTROL.encode("ascii"),
                "INVALID_CALIBRATION",
            )
        material.append((o, literal, target))
    total = sum(len(literal) for _, literal, _ in material)
    need(
        len(material) == 32
        and total == (239 if control else 183)
        and sum(target for _, _, target in material) == int(control),
        "INVALID_OCCURRENCE",
    )
    return material, total


def _observe(session, stream_id, data, digest, *, allow=False):
    need(session.seq == stream_id - 1 and sha(data) == digest, "STREAM_MISMATCH")
    reply, sig = session.observe_stream(data, digest, allow_standard=allow)
    need(session.seq == stream_id, "STREAM_MISMATCH")
    need(
        (reply == "NO_DETECTION" and sig is None)
        or (allow and reply == "DETECTION" and sig in SIGNATURES.values()),
        "UNEXPECTED_DETECTION",
    )
    return reply, sig


def _document(recipe, cancelled=None):
    """One sealed document, one fixed endpoint, one deadline and exactly one closed IDSESSION."""
    require_scope()
    need(os.environ.get("M46_XLSX_LITERAL_EVALUATION") == PROFILE, "ISOLATED_PROFILE_REQUIRED")
    start = time.monotonic()
    stop = start + 180
    left(stop, cancelled)
    need(ACTIVE.acquire(blocking=False), "WORKER_BUSY")
    try:
        src, man, blobs, occ = _whole_source(recipe, stop, cancelled)
        material, total = _streams(recipe, man, blobs, occ)
        left(stop, cancelled)
        before = _probe(stop, cancelled)
        is_control = recipe == "av-control"
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(min(2, left(stop, cancelled)))
            sock.connect(("127.0.0.1", 3310))
            sock.setblocking(False)
            session = Session(sock, stop, cancelled)
            session.quiet()
            session.send(b"zIDSESSION\0")
            need(session.command(b"PING") == b"PONG" and session.seq == 1, "SCANNER_UNAVAILABLE")
            first_raw = session.command(b"VERSION")
            first = _version(first_raw)
            need(session.seq == 2, "STREAM_MISMATCH")
            original, original_sig = _observe(session, 3, src, sha(src), allow=is_control)
            signatures = [original_sig] if original_sig else []
            members = []
            for stream_id, (m, b) in enumerate(zip(man["members"], blobs, strict=True), 4):
                reply, sig = _observe(
                    session,
                    stream_id,
                    b,
                    m["decodedSha256"],
                    allow=is_control and m["path"] == AV_CONTROL_MEMBER,
                )
                if sig:
                    signatures.append(sig)
                members.append(
                    {
                        **{k: m[k] for k in ("index", "path", "decodedSize", "decodedSha256")},
                        "streamId": stream_id,
                        "scannerReply": reply,
                        "signature": sig,
                    }
                )
            observations = []
            target_hit = False
            for stream_id, (o, literal, target) in enumerate(material, 4 + len(members)):
                reply, sig = _observe(session, stream_id, literal, o["literalSha256"], allow=target)
                if sig:
                    signatures.append(sig)
                    target_hit = target
                observations.append(
                    {**o, "streamId": stream_id, "scannerReply": reply, "signature": sig}
                )
            next_id = 4 + len(members) + len(observations)
            calibration = None
            if is_control:
                marker = AV_CONTROL.encode("ascii")
                need(len(marker) == 68 and sha(marker) == CALIBRATION, "INVALID_CALIBRATION")
                reply, sig = _observe(session, next_id, marker, CALIBRATION, allow=True)
                need(
                    reply == "DETECTION" and all(s == sig for s in signatures), "CALIBRATION_FAILED"
                )
                calibration = {
                    "size": len(marker),
                    "sha256": CALIBRATION,
                    "streamId": next_id,
                    "reply": reply,
                    "signature": sig,
                    "sessionRecipe": recipe,
                }
                next_id += 1
            last_raw = session.command(b"VERSION")
            last = _version(last_raw)
            need(session.seq == next_id, "STREAM_MISMATCH")
            need(first_raw == last_raw and first == last, "EPOCH_CHANGED")
            session.end()  # includes exact EOF; no trailing data or extra scanner replies
            _fresh(last)
        after = _probe(stop, cancelled)
        need(
            type(before[0]) is str
            and bool(before[0])
            and before[0] == after[0]
            and type(before[1]) is int
            and type(after[1]) is int
            and 0 <= before[1] < after[1],
            "RESOURCE_CHANGED",
        )
        _fresh(last)
        doc = {
            "recipe": recipe,
            "originalSize": len(src),
            "originalSha256": sha(src),
            "originalReply": original,
            "originalSignature": original_sig,
            "originalStreamId": 3,
            "manifestSha256": sha(canonical(man)),
            "projectionSha256": sha(canonical(man["sheets"])),
            "occurrenceInventorySha256": sha(canonical(occ)),
            "members": members,
            "occurrences": observations,
            "literalBytes": total,
            "endVersionId": next_id,
            "epoch": {
                "engine": "ClamAV 1.4.7",
                "dbVersion": last.version,
                "dbDate": last.date,
                "fingerprint": last.fingerprint,
            },
            "instance": after[0],
            "probeBeforeMs": before[1],
            "probeAfterMs": after[1],
            "outcome": (
                "OBSERVED_NO_DETECTION"
                if not is_control
                else (
                    "REFUSED_LITERAL_DETECTION"
                    if target_hit
                    else "REFUSED_CONTROL_LITERAL_NOT_DETECTED"
                )
            ),
        }
        # Both resource probes and all receipt digests must fit inside the original deadline.
        left(stop, cancelled)
        elapsed = int((time.monotonic() - start) * 1000)
        need(0 <= elapsed < 180_000, "DEADLINE_EXPIRED")
        doc["elapsedMs"] = elapsed
        return doc, calibration
    except ProtocolRefusal as exc:
        raise Refused(str(exc)) from None  # fixed protocol code, never scanner/source text
    except Refused:
        raise
    except (OSError, ValueError, TypeError, KeyError, IndexError, RuntimeError, OverflowError):
        raise Refused("COMPONENT_UNAVAILABLE") from None
    finally:
        ACTIVE.release()


def three_documents():
    docs, controls = [], []
    for recipe in RECIPES:
        doc, cal = _document(recipe)
        if docs:
            need(docs[0]["epoch"] == doc["epoch"], "EPOCH_CHANGED")
            need(
                docs[0]["instance"] == doc["instance"]
                and docs[-1]["probeAfterMs"] <= doc["probeBeforeMs"],
                "RESOURCE_CHANGED",
            )
        docs.append(doc)
        if cal is not None:
            controls.append(cal)
    need(len(controls) == 1 and docs[-1]["recipe"] == "av-control", "INVALID_CALIBRATION")
    return {
        "profile": PROFILE,
        "authority": "NONE",
        "databaseProof": False,
        "positiveAdmission": False,
        "result": (
            "OBSERVED_SEALED_XLSX_LITERAL_COMPONENT_ONLY"
            if docs[-1]["outcome"] == "REFUSED_LITERAL_DETECTION"
            else "VERIFIED_FAIL_CLOSED_XLSX_LITERAL_COVERAGE_GAP"
        ),
        "documents": docs,
        "calibration": controls[0],
    }
