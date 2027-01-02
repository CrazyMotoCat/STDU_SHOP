"""Synthetic source/IPC/OS tests, not scanner evidence or a document verdict."""

import copy
import signal
import struct
import subprocess
import sys
import threading
import time
import unittest
from unittest.mock import patch

import bounded
import literal_bounded as trial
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
from xlsx_literal import evaluate_literal_with_members

DIGESTS = (
    "72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5",
    "d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6",
    "4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6",
)


def _block(data):
    return struct.pack("!I", len(data)) + data


def _frame(manifest, occurrences, parts):
    header = bounded.canonical({"manifest": manifest, "occurrences": occurrences})
    return _block(header) + b"".join(_block(part) for part in parts)


def _source(recipe):
    src = build_fixture(recipe)
    man, parts = evaluate_literal_with_members(src)
    return src, man, parts, man.pop("occurrences")


class LiteralBounded(unittest.TestCase):
    def test_exact_source_slices_and_frozen_inventory_per_recipe(self):
        for recipe, digest in zip(RECIPES, DIGESTS, strict=True):
            with self.subTest(recipe=recipe):
                src, man, parts, occ = _source(recipe)
                self.assertEqual(man, expected_manifest(recipe))
                self.assertEqual(parts, tuple(b for _, b in expected_parts(recipe)))
                self.assertEqual(bounded.sha(bounded.canonical(occ)), digest)
                self.assertEqual([x["ordinal"] for x in occ], list(range(1, 33)))
                self.assertEqual(
                    sum(x["literalSize"] for x in occ), 239 if recipe == "av-control" else 183
                )
                self.assertEqual(
                    trial.decode_literal(src, _frame(man, occ, parts), recipe), (man, parts, occ)
                )
                for x in occ:
                    ws = parts[x["worksheetMemberIndex"]]
                    self.assertTrue(ws[x["cellStart"] : x["cellEnd"]].startswith(b"<c "))
                    self.assertTrue(ws[x["cellStart"] : x["cellEnd"]].endswith(b"</c>"))
                    literal = parts[x["literalMemberIndex"]][x["literalStart"] : x["literalEnd"]]
                    self.assertEqual(bounded.sha(literal), x["literalSha256"])
                    if recipe == "av-control" and (x["sheetPath"], x["cell"]) == (
                        AV_CONTROL_MEMBER,
                        AV_CONTROL_CELL,
                    ):
                        self.assertEqual((x["sheetId"], literal), (2, AV_CONTROL.encode("ascii")))
                        self.assertEqual(x["literalSize"], 68)

    def test_shared_refs_are_physical_per_occurrence_not_unique_values(self):
        _, _, parts, occ = _source("e2e07-deflate")
        shared = [x for x in occ if x["kind"] == "shared"]
        self.assertEqual(len(shared), 6)
        self.assertEqual(len({(x["sheetPath"], x["cellStart"]) for x in shared}), 6)
        self.assertEqual(len({(x["literalStart"], x["literalEnd"]) for x in shared}), 2)
        for x in shared:
            self.assertEqual(x["literalMemberPath"], "xl/sharedStrings.xml")
            index = parts[x["worksheetMemberIndex"]][x["tokenStart"] : x["tokenEnd"]]
            literal = parts[x["literalMemberIndex"]][x["literalStart"] : x["literalEnd"]]
            self.assertIn((index, literal), ((b"0", b"00017"), (b"1", b"pcs")))

    def test_each_occurrence_field_types_and_same_bytes_wrong_origin_refuse(self):
        recipe = "e2e07-deflate"
        src, man, parts, occ = _source(recipe)
        for key, original in occ[0].items():
            for value in (
                (True, float(original), original + 1)
                if type(original) is int
                else (None, original + "_")
            ):
                with self.subTest(key=key, bad=value):
                    mutated = [dict(x) for x in occ]
                    mutated[0][key] = value
                    with self.assertRaises(bounded.Refused):
                        trial.decode_literal(src, _frame(man, mutated, parts), recipe)
        # Repoint the first header to identical bytes in the second sheet:
        # literal size/SHA and text stay genuine, but this is the wrong source.
        other = next(
            x
            for x in occ
            if x["sheetId"] != occ[0]["sheetId"] and x["literalSha256"] == occ[0]["literalSha256"]
        )
        self.assertEqual(other["literalSha256"], occ[0]["literalSha256"])
        mutated = copy.deepcopy(occ)
        for key in (
            "literalMemberIndex",
            "literalMemberPath",
            "literalMemberSha256",
            "literalStart",
            "literalEnd",
        ):
            mutated[0][key] = other[key]
        with self.assertRaises(bounded.Refused):
            trial.decode_literal(src, _frame(man, mutated, parts), recipe)

    def test_framing_cardinality_types_and_complete_eof(self):
        recipe = "e2e07-store"
        src, man, parts, occ = _source(recipe)
        frame = _frame(man, occ, parts)
        h = int.from_bytes(frame[:4], "big")
        good_header, tail = frame[4 : 4 + h], frame[4 + h :]
        wrong_man = copy.deepcopy(man)
        wrong_man["sheets"][0]["sheetId"] = True
        bad_headers = (
            good_header[:-1] + b',"occurrences":[]}',
            b'{"manifest":{},"occurrences":NaN}',
            good_header + b" ",
            bounded.canonical({"manifest": man, "occurrences": occ, "raw": "extra"}),
        )
        for bad in (
            b"",
            frame[:-1],
            frame + b"x",
            b"\xff\xff\xff\xff",
            bytes(trial.MAX_FRAME + 1),
            *(_block(header) + tail for header in bad_headers),
            _frame(man, occ[:-1], parts),
            _frame(man, [occ[0], *occ[:-1]], parts),
            _frame(man, list(reversed(occ)), parts),
            _frame(wrong_man, occ, parts),
            _frame(man, occ, parts[:-1]),
            _frame(man, occ, (*parts, parts[-1])),
            _frame(man, occ, parts[::-1]),
        ):
            with self.assertRaises(bounded.Refused):
                trial.decode_literal(src, bad, recipe)

    def test_seal_budget_and_disagreement_are_not_success(self):
        k = "e2e07-store"
        src, man, parts, occ = _source(k)
        digest, size = SEALED_DIGESTS[k]
        stop = time.monotonic() + 30
        cancel = threading.Event()
        cancel.set()
        for data, n, h, until, event in (
            (src, size, digest, time.monotonic() - 1, None),
            (src, size, digest, stop, cancel),
            (src, True, digest, stop, None),
            (bytearray(src), size, digest, stop, None),
            (src, size, "0" * 64, stop, None),
            (src + b"x", size + 1, digest, stop, None),
        ):
            with (
                patch.object(trial, "run_literal_child") as child,
                self.assertRaises(bounded.Refused),
            ):
                try:
                    trial.inspect_literal_both(data, n, h, until, event)
                finally:
                    child.assert_not_called()
        for bad in (b"", bytearray(src), bytes(size), src + b"x"):
            with self.assertRaises(ValueError):
                evaluate_literal_with_members(bad)
        with (
            patch.object(
                trial, "run_literal_child", side_effect=[(man, parts, occ), (man, parts, occ[::-1])]
            ),
            self.assertRaisesRegex(bounded.Refused, "INDEPENDENT_DISAGREEMENT"),
        ):
            trial.inspect_literal_both(src, size, digest, stop)
        with (
            patch.object(trial, "_cpu", side_effect=(1, 21)),
            patch.object(trial, "run_literal_child", return_value=(man, parts, occ)) as child,
            self.assertRaisesRegex(bounded.Refused, "PARSER_RESOURCE_LIMIT"),
        ):
            try:
                trial.inspect_literal_both(src, size, digest, stop)
            finally:
                self.assertEqual(child.call_count, 1)

    def test_actual_primary_os_isolation_and_both_kernel_guard_signals(self):
        for recipe in RECIPES:
            src, man, parts, occ = _source(recipe)
            self.assertEqual(
                trial.run_literal_child("primary", src, recipe, time.monotonic() + 30, None, 20),
                (man, parts, occ),
            )
        for guard in ("guard-file", "guard-socket"):
            proc = subprocess.run(
                [sys.executable, "-I", "-S", "-B", str(trial.CHILD), guard],
                cwd="/",
                input=b"",
                capture_output=True,
                timeout=10,
                check=False,
                close_fds=True,
                start_new_session=True,
                env={"LANG": "C.UTF-8", "TZ": "UTC"},
                preexec_fn=lambda: bounded._limits(5),
            )
            self.assertEqual(
                (proc.returncode, proc.stdout, proc.stderr), (-signal.SIGSYS, b"", b"")
            )
