"""Offline sequencing and failure tests. Controlled transport is never scanner evidence."""

from __future__ import annotations

import os
import unittest
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime, timedelta
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

import literal_observe as live
from bounded import Refused, canonical, sha
from observe import ProtocolRefusal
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

MARKER = AV_CONTROL.encode("ascii")
FOUND = ("DETECTION", "Eicar-Test-Signature")
CLEAN = ("NO_DETECTION", None)
ENV = {
    "NODE_ENV": "test",
    "APP_ENV": "development",
    "M46_XLSX_EVALUATION": "XLSX-TEXT-1",
    "M46_XLSX_LITERAL_EVALUATION": live.PROFILE,
}
INSTANCE = "f0000000-0000-0000-0000-000000000001:1:111"


def generated(recipe):
    """Test oracle from complete cell spellings, not by using a production occurrence parser."""
    m = expected_manifest(recipe)
    parts = tuple(b for _, b in expected_parts(recipe))
    items = {e["path"]: e for e in m["members"]}
    os_ = []
    for s in m["sheets"]:
        member = items[s["path"]]
        ws = parts[member["index"]]
        for row in s["rows"]:
            for c in row["cells"]:
                raw, val = c["raw"].encode("ascii"), c["value"].encode("ascii")
                lo, hi = b"<v>", b"</v>"
                if c["kind"] == "inline":
                    attr, lo, hi = ' t="inlineStr"', b"<is><t>", b"</t></is>"
                elif c["kind"] == "shared":
                    attr = ' t="s"'
                else:
                    attr = ' t="n"' if s["sheetId"] == 1 else ""
                opening = f'<c r="{c["ref"]}"{attr}>'.encode("ascii") + lo
                spell = opening + raw + hi + b"</c>"
                assert ws.count(spell) == 1
                begin = ws.index(spell)
                ts = begin + len(opening)
                te = ts + len(raw)
                typ = c["kind"]
                target, ls = member, ts
                if typ == "shared":
                    target = items["xl/sharedStrings.xml"]
                    ss = parts[target["index"]]
                    needle = b"<si><t>" + val + b"</t></si>"
                    assert ss.count(needle) == 1
                    ls = ss.index(needle) + len(b"<si><t>")
                os_.append(
                    {
                        "ordinal": len(os_) + 1,
                        "sheetId": s["sheetId"],
                        "sheetPath": s["path"],
                        "cell": c["ref"],
                        "kind": typ,
                        "worksheetMemberIndex": member["index"],
                        "worksheetMemberSha256": member["decodedSha256"],
                        "cellStart": begin,
                        "cellEnd": begin + len(spell),
                        "tokenStart": ts,
                        "tokenEnd": te,
                        "literalMemberIndex": target["index"],
                        "literalMemberPath": target["path"],
                        "literalMemberSha256": target["decodedSha256"],
                        "literalStart": ls,
                        "literalEnd": ls + len(val),
                        "literalSize": len(val),
                        "literalSha256": sha(val),
                    }
                )
    return m, parts, os_


def version(age=0, number=28225):
    stamp = datetime.now(UTC) - timedelta(seconds=2 + age)
    return (f"ClamAV 1.4.7/{number}/" + stamp.strftime("%a %b %d %H:%M:%S %Y")).encode("ascii")


@contextmanager
def controlled(**opts):
    """No TCP, scanner, resource monitor, DB, scheduler or arbitrary inputs."""
    h = SimpleNamespace(sessions=[], probes=[], inspections=[], sockets=[], **opts)
    normal_version = version()

    def inspect(src, size, digest, stop, cancelled):
        (recipe,) = (r for r in RECIPES if (digest, size) == SEALED_DIGESTS[r])
        assert src == build_fixture(recipe)
        h.inspections.append((recipe, stop, cancelled))
        manifest, blobs, occ = generated(recipe)
        if hasattr(h, "mutate"):
            h.mutate(manifest, occ)
        return manifest, blobs, occ

    def probe(stop, cancelled):
        count = len(h.probes)
        h.probes.append((stop, cancelled))
        if hasattr(h, "probing"):
            return h.probing(count)
        return INSTANCE, 1000 + count

    class Channel:
        def __init__(self, family, kind):
            assert (family, kind) == (live.socket.AF_INET, live.socket.SOCK_STREAM)
            self.addr = None
            self.closed = False
            h.sockets.append(self)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            self.closed = True

        def settimeout(self, value):
            assert 0 < value <= 2

        def connect(self, addr):
            assert addr == ("127.0.0.1", 3310)
            self.addr = addr

        def setblocking(self, value):
            assert value is False

    class Controlled:
        def __init__(self, channel, stop, cancelled):
            assert channel.addr == ("127.0.0.1", 3310)
            self.stop, self.cancelled, self.index = stop, cancelled, len(h.sessions)
            self.seq, self.started, self.ended = 0, False, False
            self.commands, self.streams = [], []
            h.sessions.append(self)

        def quiet(self):
            assert not self.ended

        def send(self, raw):
            assert self.seq == 0 and not self.started and raw == b"zIDSESSION\0"
            self.started = True

        def command(self, cmd):
            assert self.started and not self.ended
            self.seq += 1
            self.commands.append((self.seq, cmd))
            if cmd == b"PING":
                assert self.seq == 1
                return b"PONG"
            assert cmd == b"VERSION"
            return getattr(h, "versions", {}).get((self.index, self.seq), normal_version)

        def observe_stream(self, data, digest, *, allow_standard=False):
            assert self.started and not self.ended and sha(data) == digest
            self.seq += 1
            pos = (self.index, self.seq)
            self.streams.append((self.seq, data, allow_standard))
            if hasattr(h, "skew") and self.seq == h.skew:
                self.seq += 1
            return getattr(h, "replies", {}).get(pos, FOUND if data == MARKER else CLEAN)

        def end(self):
            assert self.started and not self.ended and self.commands[-1] == (self.seq, b"VERSION")
            if getattr(h, "bad_eof", False):
                raise ProtocolRefusal("SCANNER_PROTOCOL")
            self.ended = True

    with ExitStack() as stack:
        stack.enter_context(patch.dict(os.environ, ENV, clear=True))
        stack.enter_context(patch.object(live, "_inspect", side_effect=inspect))
        stack.enter_context(patch.object(live, "_probe", side_effect=probe))
        stack.enter_context(patch.object(live, "Session", Controlled))
        stack.enter_context(patch.object(live.socket, "socket", Channel))
        yield h


class LiteralObservationTests(unittest.TestCase):
    def test_exact_stream_bytes_order_receipt_and_distinct_occurrences(self):
        with controlled() as h:
            result = live.three_documents()
        self.assertEqual(len(h.sessions), 3)
        self.assertEqual(result["profile"], live.PROFILE)
        self.assertEqual(result["authority"], "NONE")
        self.assertIs(result["positiveAdmission"], False)
        self.assertIs(result["databaseProof"], False)
        self.assertEqual(result["result"], "OBSERVED_SEALED_XLSX_LITERAL_COMPONENT_ONLY")
        docs = result["documents"]
        self.assertEqual([d["recipe"] for d in docs], list(RECIPES))
        for i, (recipe, doc, sess) in enumerate(zip(RECIPES, docs, h.sessions, strict=True)):
            m, parts, os_ = generated(recipe)
            literals = [
                c["value"].encode("ascii")
                for s in m["sheets"]
                for r in s["rows"]
                for c in r["cells"]
            ]
            expected = [build_fixture(recipe), *parts, *literals] + ([MARKER] if i == 2 else [])
            end = (42, 43, 44)[i]
            self.assertTrue(h.sockets[i].closed and sess.ended)
            self.assertEqual(sess.commands, [(1, b"PING"), (2, b"VERSION"), (end, b"VERSION")])
            self.assertEqual(sess.streams[0][0], doc["originalStreamId"])
            self.assertEqual(doc["originalStreamId"], 3)
            self.assertEqual([(n, b) for n, b, _ in sess.streams], list(enumerate(expected, 3)))
            self.assertEqual(doc["endVersionId"], end)
            self.assertEqual(doc["literalBytes"], (183, 183, 239)[i])
            self.assertEqual(doc["occurrenceInventorySha256"], sha(canonical(os_)))
            self.assertEqual(
                doc["occurrenceInventorySha256"],
                (
                    "72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5",
                    "d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6",
                    "4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6",
                )[i],
            )
            self.assertEqual(doc["manifestSha256"], sha(canonical(m)))
            self.assertEqual(doc["projectionSha256"], sha(canonical(m["sheets"])))
            self.assertEqual(
                [v["streamId"] for v in doc["members"]], list(range(4, 4 + len(parts)))
            )
            self.assertEqual(len(literals), 32)
            self.assertLess(len(set(literals)), len(literals))
            for n, (o, val) in enumerate(zip(doc["occurrences"], os_, strict=True), 4 + len(parts)):
                self.assertEqual({k: v for k, v in o.items() if k in live.OCC_KEYS}, val)
                self.assertEqual(o["streamId"], n)
                want = FOUND if i == 2 and n == 42 else CLEAN
                self.assertEqual((o["scannerReply"], o["signature"]), want)
            self.assertEqual(
                doc["outcome"], "REFUSED_LITERAL_DETECTION" if i == 2 else "OBSERVED_NO_DETECTION"
            )
            self.assertEqual(doc["originalReply"], "NO_DETECTION")
            self.assertIsNone(doc["originalSignature"])
            self.assertEqual(doc["instance"], INSTANCE)
            self.assertLess(doc["probeBeforeMs"], doc["probeAfterMs"])
        self.assertEqual(
            (docs[2]["occurrences"][-1]["cell"], docs[2]["occurrences"][-1]["sheetPath"]),
            (AV_CONTROL_CELL, AV_CONTROL_MEMBER),
        )
        self.assertEqual(
            result["calibration"],
            {
                "size": 68,
                "sha256": live.CALIBRATION,
                "streamId": 43,
                "reply": FOUND[0],
                "signature": FOUND[1],
                "sessionRecipe": "av-control",
            },
        )
        public = canonical(result)
        for forbidden in [
            MARKER,
            b"ANTIVIRUS-TEST-FILE",
            b"manual check",
            b"00017",
            b"<worksheet",
            b'"raw"',
            b'"value"',
        ]:
            self.assertNotIn(forbidden, public)

    def test_separate_control_cannot_rescue_missed_mapped_literal(self):
        with controlled(replies={(2, 42): CLEAN, (2, 3): FOUND, (2, 9): FOUND}):
            outcome = live.three_documents()
        self.assertEqual(outcome["result"], "VERIFIED_FAIL_CLOSED_XLSX_LITERAL_COVERAGE_GAP")
        self.assertEqual(outcome["calibration"]["reply"], "DETECTION")
        doc = outcome["documents"][-1]
        self.assertEqual(doc["originalReply"], "DETECTION")
        self.assertEqual(doc["members"][5]["scannerReply"], "DETECTION")
        self.assertEqual(doc["occurrences"][-1]["scannerReply"], "NO_DETECTION")
        self.assertEqual(doc["outcome"], "REFUSED_CONTROL_LITERAL_NOT_DETECTED")

    def test_unexpected_detection_or_invalid_calibration_refuses(self):
        for recipe, seq, fake, code in [
            (RECIPES[0], 3, FOUND, "UNEXPECTED_DETECTION"),
            (RECIPES[2], 4, FOUND, "UNEXPECTED_DETECTION"),
            (RECIPES[2], 14, FOUND, "UNEXPECTED_DETECTION"),
            (RECIPES[2], 42, ("DETECTION", "Unrecognised"), "UNEXPECTED_DETECTION"),
            (RECIPES[2], 43, CLEAN, "CALIBRATION_FAILED"),
            (RECIPES[2], 43, ("DETECTION", "Win.Test.EICAR_HDB-1"), "CALIBRATION_FAILED"),
            (RECIPES[0], 3, ("NO_DETECTION", "Unexpected"), "UNEXPECTED_DETECTION"),
        ]:
            with (
                self.subTest(seq=seq, fake=fake),
                controlled(replies={(0, seq): fake}),
                self.assertRaisesRegex(Refused, code),
            ):
                live._document(recipe)

    def test_bad_inventory_never_opens_socket(self):
        def wrong_shared(_, occ):
            o = next(o for o in occ if o["kind"] == "shared")
            o["literalStart"] += 1
            o["literalEnd"] += 1

        for mut in [
            lambda _m, o: o.reverse(),
            lambda _m, o: o.pop(),
            lambda _m, o: o[0].update(extra=True),
            lambda _m, o: o[0].update(ordinal=True),
            lambda _m, o: o[0].update(worksheetMemberSha256="0" * 64),
            lambda _m, o: o[0].update(cellStart=o[0]["cellStart"] + 1),
            lambda _m, o: o[0].update(literalSha256="0" * 64),
            wrong_shared,
            lambda m, _o: m["members"][2].update(index=22),
        ]:
            with self.subTest(mut=mut), controlled(mutate=mut) as h, self.assertRaises(Refused):
                try:
                    live._document("av-control")
                finally:
                    self.assertFalse(h.sockets)

    def test_epoch_fresh_before_and_after_and_resource_failures(self):
        for opts, expected in [
            ({"versions": {(0, 2): version(age=90000)}}, "SIGNATURES_STALE"),
            ({"versions": {(0, 42): version(number=33333)}}, "EPOCH_CHANGED"),
            ({"versions": {(0, 42): version(age=90000)}}, "SIGNATURES_STALE"),
            ({"probing": lambda i: (INSTANCE + str(i), 1000 + i)}, "RESOURCE_CHANGED"),
            ({"probing": lambda _i: (INSTANCE, 1000)}, "RESOURCE_CHANGED"),
            ({"probing": lambda i: (None, 1000 + i)}, "RESOURCE_CHANGED"),
        ]:
            with (
                self.subTest(expected=expected),
                controlled(**opts),
                self.assertRaisesRegex(Refused, expected),
            ):
                live._document(RECIPES[0])

    def test_exact_sequence_and_final_eof(self):
        for args, code in [
            ({"skew": 3}, "STREAM_MISMATCH"),
            ({"skew": 42}, "STREAM_MISMATCH"),
            ({"bad_eof": True}, "SCANNER_PROTOCOL"),
        ]:
            with (
                self.subTest(args=args),
                controlled(**args) as h,
                self.assertRaisesRegex(Refused, code),
            ):
                try:
                    live._document(RECIPES[2])
                finally:
                    self.assertTrue(h.sockets[0].closed)

    def test_fixed_scope_busy_cancel_and_no_unknown_source(self):
        for name, value in (
            ("NODE_ENV", "production"),
            ("APP_ENV", "production"),
            ("M46_XLSX_EVALUATION", ""),
            ("M46_XLSX_LITERAL_EVALUATION", ""),
        ):
            with (
                self.subTest(name=name),
                controlled() as h,
                patch.dict(os.environ, {name: value}),
                self.assertRaisesRegex(Refused, "ISOLATED_PROFILE_REQUIRED"),
            ):
                try:
                    live._document(RECIPES[0])
                finally:
                    self.assertEqual((h.inspections, h.sockets), ([], []))
        flag = Event()
        flag.set()
        with controlled(), self.assertRaisesRegex(Refused, "CANCELLED"):
            live._document(RECIPES[0], flag)
        with controlled(), live.ACTIVE, self.assertRaisesRegex(Refused, "WORKER_BUSY"):
            live._document(RECIPES[0])
        with controlled() as h, self.assertRaisesRegex(Refused, "SOURCE_MISMATCH"):
            try:
                live._document("foreign")
            finally:
                self.assertFalse(h.inspections or h.sockets)

    def test_single_absolute_deadline_and_cross_document_binding(self):
        with controlled() as h, patch.object(live.time, "monotonic", return_value=10.0):
            live._document(RECIPES[2])
        self.assertEqual([s.stop for s in h.sessions], [190.0])
        self.assertEqual([d for _, d, _ in h.inspections], [190.0])
        self.assertEqual(h.probes, [(190.0, None), (190.0, None)])
        now = [10.0]

        def expire_on_second(i):
            if i:
                now[0] += 180.0
            return INSTANCE, 100 + i

        with (
            controlled(probing=expire_on_second),
            patch.object(live.time, "monotonic", side_effect=lambda: now[0]),
            self.assertRaisesRegex(Refused, "DEADLINE_EXPIRED"),
        ):
            live._document(RECIPES[2])
        other = version(number=33333)
        for opts, code in [
            ({"versions": {(1, 2): other, (1, 43): other}}, "EPOCH_CHANGED"),
            ({"probing": lambda i: (INSTANCE + str(i // 2), 1000 + i)}, "RESOURCE_CHANGED"),
            ({"probing": lambda i: (INSTANCE, 1000 + i % 2)}, "RESOURCE_CHANGED"),
        ]:
            with self.subTest(code=code), controlled(**opts), self.assertRaisesRegex(Refused, code):
                live.three_documents()


if __name__ == "__main__":
    unittest.main()
