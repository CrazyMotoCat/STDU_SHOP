"""Physical-source conformance of the independent, three-seal literal observer."""

from __future__ import annotations

import hashlib
import json
import unittest
from unittest.mock import patch

import xlsx_second
import xlsx_second_literal as model
from xlsx_fixtures import RECIPES, build_fixture, expected_manifest, expected_parts

_FIELDS = frozenset(
    "ordinal sheetId sheetPath cell kind worksheetMemberIndex worksheetMemberSha256 "
    "cellStart cellEnd tokenStart tokenEnd literalMemberIndex literalMemberPath "
    "literalMemberSha256 literalStart literalEnd literalSize literalSha256".split()
)
# Canonical metadata computed independently for all 32 occurrences of each original.
_DIGESTS = {
    "e2e07-store": "72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5",
    "e2e07-deflate": "d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6",
    "av-control": "4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6",
}


def _digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _canonical(rows: list) -> str:
    return _digest(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode("ascii"))


def _source(recipe: str) -> tuple[dict, tuple[bytes, ...], int, int]:
    manifest = expected_manifest(recipe)
    parts = tuple(payload for _, payload in expected_parts(recipe))
    return manifest, parts, len(parts), 239 if recipe == "av-control" else 183


class SecondLiteralEvidence(unittest.TestCase):
    def test_exact_field_set_and_all_96_known_source_positions(self):
        examined = 0
        for recipe in RECIPES:
            with self.subTest(recipe=recipe):
                manifest, parts, count, octets = _source(recipe)
                records = model._occurrences(manifest, parts, count, octets)
                self.assertEqual(_canonical(records), _DIGESTS[recipe])
                cells = [
                    cell for s in manifest["sheets"] for row in s["rows"] for cell in row["cells"]
                ]
                for ordinal, (record, cell) in enumerate(zip(records, cells, strict=True), 1):
                    self.assertEqual(set(record), _FIELDS)
                    self.assertEqual(record["ordinal"], ordinal)
                    self.assertEqual(record["cell"], cell["ref"])
                    sheet = parts[record["worksheetMemberIndex"]]
                    self.assertEqual(_digest(sheet), record["worksheetMemberSha256"])
                    elem = sheet[record["cellStart"] : record["cellEnd"]]
                    self.assertTrue(elem.startswith(f'<c r="{cell["ref"]}"'.encode("ascii")))
                    self.assertTrue(elem.endswith(b"</c>"))
                    self.assertEqual(
                        sheet[record["tokenStart"] : record["tokenEnd"]],
                        cell["raw"].encode("ascii"),
                    )
                    dest = parts[record["literalMemberIndex"]]
                    self.assertEqual(_digest(dest), record["literalMemberSha256"])
                    literal = dest[record["literalStart"] : record["literalEnd"]]
                    self.assertEqual(literal, cell["value"].encode("ascii"))
                    self.assertEqual(len(literal), record["literalSize"])
                    self.assertEqual(_digest(literal), record["literalSha256"])
                    examined += 1
                self.assertEqual(sum(r["literalSize"] for r in records), octets)
        self.assertEqual(examined, 96)

    def test_repeated_shared_uses_need_distinct_source_cells(self):
        rows = [r for r in model._occurrences(*_source("e2e07-deflate")) if r["kind"] == "shared"]
        sources = {(r["sheetPath"], r["cellStart"], r["cellEnd"]) for r in rows}
        tokens = {(r["sheetPath"], r["tokenStart"], r["tokenEnd"]) for r in rows}
        self.assertEqual(len(sources), 6)
        self.assertEqual(len(tokens), 6)
        destinations = [(r["literalMemberPath"], r["literalStart"], r["literalEnd"]) for r in rows]
        self.assertEqual({d[0] for d in destinations}, {"xl/sharedStrings.xml"})
        self.assertEqual(sorted(destinations.count(d) for d in set(destinations)), [2, 4])

    def test_source_offsets_include_optional_xml_declaration(self):
        manifest, parts, _, _ = _source("e2e07-deflate")
        declaration = b'<?xml version="1.0" encoding="UTF-8"?>\n'
        for path, is_shared in (
            ("xl/worksheets/sheet1.xml", False),
            ("xl/sharedStrings.xml", True),
        ):
            idx = next(m["index"] for m in manifest["members"] if m["path"] == path)
            before, table = model._spans(parts[idx], shared=is_shared)
            after, moved = model._spans(declaration + parts[idx], shared=is_shared)
            shift = len(declaration)
            for a, b in zip(before, after, strict=True):
                self.assertEqual((a.row, a.ref, a.kind), (b.row, b.ref, b.kind))
                self.assertEqual((a.start + shift, a.end + shift), (b.start, b.end))
                self.assertEqual(tuple(n + shift for n in a.token), b.token)
            self.assertEqual([(lo + shift, hi + shift) for lo, hi in table], moved)

    def test_different_member_semantic_value_and_cell_reference_refused(self):
        for field in ("original_member_bytes", "raw", "value", "ref"):
            with self.subTest(field=field):
                manifest, parts, count, octets = _source("e2e07-store")
                if field == "original_member_bytes":
                    parts = (*parts[:-1], parts[-1] + b" ")
                else:
                    manifest["sheets"][0]["rows"][0]["cells"][0][field] = "different"
                with self.assertRaisesRegex(ValueError, "^XLSX_LITERAL_NOT_VERIFIED$"):
                    model._occurrences(manifest, parts, count, octets)

    def test_unsealed_inputs_refused_with_fixed_diagnostic(self):
        valid = build_fixture("e2e07-store")
        with patch.object(xlsx_second, "evaluate_with_members") as decoder:
            for malformed in (b"", b"not an xlsx", valid[:-1], valid[:-1] + b"X", bytearray(valid)):
                with self.assertRaisesRegex(ValueError, "^XLSX_LITERAL_NOT_VERIFIED$"):
                    model.literal_occurrences(malformed)
            decoder.assert_not_called()


class PinnedSecondLiteral(unittest.TestCase):
    def test_full_independent_projection_on_all_three_seals(self):
        # No mock, skip or fallback: run with the pinned Python/Expat/libdeflate bootstrap.
        xlsx_second.preload_decoder()
        for recipe in RECIPES:
            with self.subTest(recipe=recipe):
                original = build_fixture(recipe)
                manifest, parts = model.evaluate_literal_with_members(original)
                expected, expected_payloads, _, _ = _source(recipe)
                self.assertEqual(parts, expected_payloads)
                self.assertEqual(
                    {k: v for k, v in manifest.items() if k != "occurrences"}, expected
                )
                self.assertEqual(_canonical(manifest["occurrences"]), _DIGESTS[recipe])
                self.assertEqual(model.literal_occurrences(original), manifest["occurrences"])


if __name__ == "__main__":
    unittest.main()
