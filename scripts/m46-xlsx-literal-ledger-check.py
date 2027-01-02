"""Verify the sealed literal trial from source recipes alone; never grant admission."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import stat
import sys
import time
from pathlib import Path

# Reuse only common strict primitives and the existing sealed source oracle.
# In particular, do NOT import either parser or the scanner observer.
path = Path(__file__).with_name("m46-xlsx-dry-ledger-check.py")
spec = importlib.util.spec_from_file_location("original_xlsx_policy", path)
if not spec or not spec.loader:
    raise RuntimeError("source policy missing")
dry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dry)
canonical, check, sha = dry.canonical, dry.check, dry.sha
matches, number, text = dry.matches, dry.number, dry.text
IMAGE, HEX64, RUN, SHA, INSTANCE = dry.IMAGE, dry.HEX64, dry.RUN, dry.SHA, dry.INSTANCE
PROFILE = "XLSX-TEXT-1-LITERAL-1"
OBSERVED = "OBSERVED_SEALED_XLSX_LITERAL_COMPONENT_ONLY"
GAP = "VERIFIED_FAIL_CLOSED_XLSX_LITERAL_COVERAGE_GAP"
PREFIX = "stdu-m46-xlsx-literal-"
SCOPE = "GENERATED_ONLY_XLSX_LITERAL_NO_DB_OR_AUTHORITY"
LIMIT = 256 * 1024
OBSERVATION_LIMIT = 96 * 1024
FLAGS = {"authority": "NONE", "positiveAdmission": False, "databaseProof": False}
INVENTORIES = {
    "e2e07-store": "72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5",
    "e2e07-deflate": "d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6",
    "av-control": "4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6",
}
SIGS = ("Win.Test.EICAR_HDB-1", "Eicar-Test-Signature")
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def decode(raw):
    return json.loads(
        raw.decode("utf-8"),
        object_pairs_hook=dry.unique,
        parse_float=dry.not_integer,
        parse_constant=dry.not_integer,
    )


def read_ledger(root):
    # Unique fresh host directory, never a caller-provided ledger file or log.
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    base = os.open(root, directory_flags)
    try:
        # The outer task directory is exclusively created for this invocation.
        names = os.listdir(base)
        check(
            len(names) == 1
            and re.fullmatch(r"stdu-m46-xlsx-literal-[0-9a-f]{32}-[A-Za-z0-9_-]+", names[0])
        )
        directory = os.open(names[0], directory_flags, dir_fd=base)
        try:
            fd = os.open(
                "ledger.json",
                os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW,
                dir_fd=directory,
            )
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                check(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= LIMIT)
                raw = stream.read(LIMIT + 1)
                check(len(raw) == info.st_size)
        finally:
            os.close(directory)
    finally:
        os.close(base)
    data = decode(raw)
    return data, names[0]


def check_resources(records, run):
    prefix = PREFIX + run + "-"
    # One row per creation identity, including independent networkless negative
    # evaluator. No extra record, unknown image, alias, volume or residual.
    roles = {
        ("image", "clam:trial"): None,
        ("image", "profile:trial"): None,
        ("image", "evaluator:trial"): None,
        ("network", "scan"): None,
        ("network", "signatures"): None,
        ("container", "signatures"): "clam:trial",
        ("container", "scanner"): "clam:trial",
        ("container", "negative"): "evaluator:trial",
        ("container", "positive"): "evaluator:trial",
    }
    check(type(records) is list and len(records) == len(roles))
    found, ids = {}, set()
    for rec in records:
        check(type(rec) is dict)
        kind, name = rec["kind"], rec["name"]
        check(type(name) is str and name.startswith(prefix))
        ident = (kind, name[len(prefix) :])
        check(ident in roles and ident not in found)
        keys = {"kind", "name", "id", "request_returned", "cleanup"}
        if kind == "container":
            keys.add("image")
            if ident[1] in ("signatures", "negative", "positive"):
                keys.add("exit")
                check(number(rec["exit"], 0, 0))
        check(set(rec) == keys and rec["request_returned"] is True and rec["cleanup"] == "ABSENT")
        uid = rec["id"]
        check(matches(uid, IMAGE if kind == "image" else HEX64))
        check(uid not in ids)
        ids.add(uid)
        found[ident] = rec
    check(set(found) == set(roles))
    for ident, expected_image in roles.items():
        if expected_image is not None:
            check(found[ident]["image"] == found[("image", expected_image)]["id"])


def check_negative(obj):
    fixed = {
        **FLAGS,
        "profile": PROFILE,
        "result": "NETWORKLESS_XLSX_LITERAL_TESTS_ONLY",
        "guardSignals": {"file": "SIGSYS", "socket": "SIGSYS"},
        "networklessRefusal": True,
        "independentTests": 6,
        "boundedTests": 6,
        "observerTests": 8,
    }
    check(canonical(obj) == canonical(fixed))


def source_occurrences(recipe, man, parts):
    """Emit by cursor from the declarative sealed source, not a byte-string search.

    Verify the reconstructed WHOLE parts before using offsets: swapping repeated
    equal values, taking the worksheet index as the literal, or relabeling equal
    hashes cannot move an occurrence. No source/values escape this checker.
    """
    lookup = {name: (i, blob, sha(blob)) for i, (name, blob) in enumerate(parts)}
    shared = "xl/sharedStrings.xml"
    shared_ranges = []
    if recipe != "e2e07-store":
        buf = bytearray(f'<sst xmlns="{NS}" count="6" uniqueCount="2">'.encode("ascii"))
        for value in (b"00017", b"pcs"):
            buf += b"<si><t>"
            begin = len(buf)
            buf += value
            shared_ranges.append((begin, len(buf)))
            buf += b"</t></si>"
        buf += b"</sst>"
        check(bytes(buf) == lookup[shared][1])
    out = []
    for sheet in man["sheets"]:
        wi, worksheet, whash = lookup[sheet["path"]]
        buf = bytearray(f'<worksheet xmlns="{NS}"><sheetData>'.encode("ascii"))
        for row in sheet["rows"]:
            buf += f'<row r="{row["row"]}">'.encode("ascii")
            for item in row["cells"]:
                ref, kind, value = item["ref"], item["kind"], item["value"].encode("ascii")
                token = item["raw"].encode("ascii")
                if kind == "shared":
                    a, b = ' t="s"><v>', "</v></c>"
                elif kind == "number":
                    a = (' t="n"' if sheet["name"] == "Panel A" else "") + "><v>"
                    b = "</v></c>"
                else:
                    check(kind == "inline")
                    a, b = ' t="inlineStr"><is><t>', "</t></is></c>"
                cell_start = len(buf)
                buf += (f'<c r="{ref}"' + a).encode("ascii")
                token_start = len(buf)
                buf += token
                token_end = len(buf)
                buf += b.encode("ascii")
                check(worksheet[token_start:token_end] == token)
                literal_path = shared if kind == "shared" else sheet["path"]
                li, literal_blob, lhash = lookup[literal_path]
                if kind == "shared":
                    check(token in (b"0", b"1"))
                    left, right = shared_ranges[int(token)]
                else:
                    left, right = token_start, token_end
                check(value and value == literal_blob[left:right])
                out.append(
                    {
                        "ordinal": len(out) + 1,
                        "sheetId": sheet["sheetId"],
                        "sheetPath": sheet["path"],
                        "cell": ref,
                        "kind": kind,
                        "worksheetMemberIndex": wi,
                        "worksheetMemberSha256": whash,
                        "cellStart": cell_start,
                        "cellEnd": len(buf),
                        "tokenStart": token_start,
                        "tokenEnd": token_end,
                        "literalMemberIndex": li,
                        "literalMemberPath": literal_path,
                        "literalMemberSha256": lhash,
                        "literalStart": left,
                        "literalEnd": right,
                        "literalSize": len(value),
                        "literalSha256": sha(value),
                    }
                )
            buf += b"</row>"
        buf += b"</sheetData></worksheet>"
        check(bytes(buf) == worksheet)
    check(len(out) == 32 and sha(canonical(out)) == INVENTORIES[recipe])
    return out


def reply(value, signature, permitted, cal_sig):
    if value == "NO_DETECTION":
        check(signature is None)
        return False
    check(permitted and value == "DETECTION" and signature == cal_sig and signature in SIGS)
    return True


def check_documents(obj, now_ms, result):
    check(
        type(obj) is dict
        and set(obj) == set(FLAGS) | {"profile", "result", "documents", "calibration"}
    )
    check(canonical({k: obj[k] for k in FLAGS}) == canonical(FLAGS))
    check(result in (OBSERVED, GAP) and obj["result"] == result and obj["profile"] == PROFILE)
    cal = obj["calibration"]
    check(
        type(cal) is dict
        and set(cal) == {"size", "sha256", "streamId", "reply", "signature", "sessionRecipe"}
    )
    check(
        number(cal["size"], 68, 68)
        and cal["sha256"] == dry.CALIBRATION == sha(dry.AV_CONTROL.encode("ascii"))
    )
    check(
        cal["reply"] == "DETECTION"
        and cal["signature"] in SIGS
        and cal["sessionRecipe"] == "av-control"
    )
    docs = obj["documents"]
    check(type(docs) is list and len(docs) == 3)
    expected_keys = {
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
    }
    summaries = []
    prev = epoch = instance = None
    for doc, recipe in zip(docs, dry.RECIPES, strict=True):
        check(type(doc) is dict and set(doc) == expected_keys and doc["recipe"] == recipe)
        before, after = doc["probeBeforeMs"], doc["probeAfterMs"]
        check(
            number(before, now_ms - 3600000, now_ms)
            and number(after, before + 1, min(now_ms, before + 179999))
        )
        check(number(doc["elapsedMs"], 1, 179999) and after - before <= doc["elapsedMs"] + 1)
        check(matches(doc["instance"], INSTANCE))
        dry.check_epoch(doc["epoch"], before, after)
        if prev is not None:
            check(epoch == doc["epoch"] and instance == doc["instance"] and prev <= before)
        prev, epoch, instance = after, doc["epoch"], doc["instance"]
        src = dry.build_fixture(recipe)
        parts = dry.expected_parts(recipe)
        man = dry.expected_manifest(recipe)
        check((sha(src), len(src)) == dry.SEALED_DIGESTS[recipe])
        check(doc["originalSha256"] == sha(src) and number(doc["originalSize"], len(src), len(src)))
        check(doc["manifestSha256"] == sha(canonical(man)) == dry.PROFILE_MANIFESTS[recipe])
        check(doc["projectionSha256"] == sha(canonical(man["sheets"])))
        control = recipe == "av-control"
        check(number(doc["originalStreamId"], 3, 3))
        reply(doc["originalReply"], doc["originalSignature"], control, cal["signature"])
        stream = 4
        members = doc["members"]
        check(type(members) is list and len(members) == len(parts))
        member_detections = 0
        for obs, member, (path, decoded) in zip(members, man["members"], parts, strict=True):
            keys = {"index", "path", "decodedSize", "decodedSha256"}
            check(
                type(obs) is dict and set(obs) == keys | {"streamId", "scannerReply", "signature"}
            )
            check(canonical({k: obs[k] for k in keys}) == canonical({k: member[k] for k in keys}))
            check(
                path == member["path"]
                and (len(decoded), sha(decoded)) == (member["decodedSize"], member["decodedSha256"])
            )
            offset, length = member["dataOffset"], member["packedSize"]
            packed = src[offset : offset + length]
            check(len(packed) == length and sha(packed) == member["packedSha256"])
            check(number(obs["streamId"], stream, stream))
            member_detections += reply(
                obs["scannerReply"],
                obs["signature"],
                control and path == dry.AV_CONTROL_MEMBER,
                cal["signature"],
            )
            stream += 1
        wanted = source_occurrences(recipe, man, parts)
        check(doc["occurrenceInventorySha256"] == sha(canonical(wanted)))
        obs_list = doc["occurrences"]
        check(type(obs_list) is list and len(obs_list) == len(wanted))
        literal_bytes = sum(x["literalSize"] for x in wanted)
        check(
            literal_bytes == (239 if control else 183)
            and number(doc["literalBytes"], literal_bytes, literal_bytes)
        )
        hits = 0
        mapped_control = None
        for obs, ref in zip(obs_list, wanted, strict=True):
            check(
                type(obs) is dict
                and set(obs) == set(ref) | {"streamId", "scannerReply", "signature"}
            )
            check(
                canonical({k: obs[k] for k in ref}) == canonical(ref)
                and number(obs["streamId"], stream, stream)
            )
            target = (
                control
                and ref["sheetId"] == 2
                and ref["sheetPath"] == dry.AV_CONTROL_MEMBER
                and ref["cell"] == "E20"
            )
            if target:
                check(
                    ref["ordinal"] == 32
                    and ref["literalSize"] == 68
                    and ref["literalSha256"] == dry.CALIBRATION
                )
            hits += reply(obs["scannerReply"], obs["signature"], target, cal["signature"])
            if target:
                # Persist the independently bound source occurrence, not merely a
                # counter or the later bare calibration from a different stream.
                check(mapped_control is None)
                mapped_control = {
                    "sheet": "Panel B",
                    "cell": ref["cell"],
                    "streamId": obs["streamId"],
                    "scannerReply": obs["scannerReply"],
                    "signature": obs["signature"],
                }
            stream += 1
        check(
            (mapped_control is not None) == control and hits == int(control and result == OBSERVED)
        )
        if control:
            check(number(cal["streamId"], stream, stream))
            stream += 1
        check(number(doc["endVersionId"], stream, stream))
        expected = (
            ("REFUSED_LITERAL_DETECTION" if hits else "REFUSED_CONTROL_LITERAL_NOT_DETECTED")
            if control
            else "OBSERVED_NO_DETECTION"
        )
        check(doc["outcome"] == expected)
        summaries.append(
            {
                "recipe": recipe,
                "originalSha256": sha(src),
                "originalReply": doc["originalReply"],
                "members": len(members),
                "memberDetections": member_detections,
                "occurrences": len(wanted),
                "literalBytes": literal_bytes,
                "mappedLiteralDetections": hits,
                "occurrenceInventorySha256": doc["occurrenceInventorySha256"],
                "endVersionId": doc["endVersionId"],
                **({"mappedControl": mapped_control} if control else {}),
                "outcome": expected,
            }
        )
    return summaries, epoch, instance


def validate(root, commit):
    check(matches(commit, SHA))
    obj, dirname = read_ledger(root)
    check(
        type(obj) is dict
        and set(obj) == dry.TOP
        and obj["task"] == "M4.6"
        and matches(obj["run"], RUN)
    )
    check(dirname.startswith(PREFIX + obj["run"] + "-"))
    check(obj["source_commit"] == commit and obj["scope"] == SCOPE)
    check(obj["cleanup"] == "CONFIRMED" and obj["residual"] == [])
    check(
        text(obj["context"], 128)
        and text(obj["clean_client_context"], 128)
        and text(obj["daemon"], 256)
    )
    check(
        text(obj["endpoint"], 256)
        and obj["endpoint"].startswith("unix:///")
        and "@" not in obj["endpoint"]
    )
    check(
        obj["retained"] == "shared base images, build cache, owned signature-only bind and ledger"
    )
    check_resources(obj["resources"], obj["run"])
    check_negative(obj["negative"])
    result = obj["result"]
    summary, epoch, instance = check_documents(obj["positive"], int(time.time() * 1000), result)
    # This gate measures a real, reproducible component result, not a document
    # verdict. A proved coverage gap is a safety refusal, NEVER qualification.
    return {
        "source_commit": commit,
        "run": obj["run"],
        "result": result,
        "profile": PROFILE,
        "mappedLiteralDetected": result == OBSERVED,
        "qualification": "NOT_QUALIFIED" if result == GAP else "COMPONENT_EVIDENCE_ONLY",
        "authority": "NONE",
        "positiveAdmission": False,
        "databaseProof": False,
        "cleanup": "CONFIRMED",
        "resources": len(obj["resources"]),
        "epoch": epoch,
        "instance": instance,
        "documents": summary,
        "calibration": obj["positive"]["calibration"],
        "pinnedTests": obj["negative"],
    }


if __name__ == "__main__":
    try:
        check(len(sys.argv) == 3)
        evidence = validate(Path(sys.argv[1]), sys.argv[2])
        print("XLSX_LITERAL_EVIDENCE " + canonical(evidence).decode("ascii"))
        raise SystemExit(0 if evidence["result"] == OBSERVED else 1)
    except (OSError, ValueError, UnicodeError, TypeError, RecursionError, KeyError, OverflowError):
        print("XLSX literal ledger refused", file=sys.stderr)
        raise SystemExit(1) from None
