"""Finite benign conformance corpus for XLSX-TEXT-1, all bytes synthetic.

These workbooks exercise structural boundaries; none are sealed scan recipes,
eligible originals or inputs to an application route. Even a structurally valid
file confers no authority. The generator is lazy and never reads/writes a file.

Coverage of limits that *cannot* be exhausted in an accepted document:

* The closed graph permits 13 entries and 10 relationships, not 32 matching
  entries. Its longest part name is 26 bytes, so 128 is a physical ceiling.
  One packed member cannot fill the whole 1 MiB original, due to mandatory
  headers, directory, EOCD and other nonempty members.
* The deepest path is worksheet/sheetData/row/c/is/t (6), not 32. The graph
  uses <=3 attributes per element, <=2 namespace declarations per member,
  fixed tag/URI names and short attributes (well below 192/255 bytes).
  Cell grammar needs >=1 element per attribute: c alone for empty; c/v
  for numeric/shared; c/is/t for inline (including optional xml:space).
  Row and worksheet elements need at most one attribute each. Adding the
  small fixed control structures never lifts the 50,000 element bound
  anywhere near 100,000 attributes. Lexer caps are tested separately.
* U distinct shared literals must *all* be referenced: >=4U elements for
  si/t and c/v, plus overhead, so U < 12,500 under 50,000 elements.
  Even repeated SST references require c/v each, so fewer than 25,000
  references fit. Explicit empty cells do reach 32,768 total cells.
* Let E be XML elements, C cells, S shared references, N sheets, U distinct
  shared literals, R rows, H=1 if shared table present. Counters charge
  3E + C + S + 2(4+N+H) + (1+N+H) visits; the closed graph requires at
  least C+S+8+5N+3H+2U+R elements. Thus visits <=4E+1-2N-2U-R < 200,000.
* All members at exactly 32:1 attain aggregate 32:1. Above 32:1 on the
  whole package necessarily means some member is over. Literal overage
  likewise implies projected overage because every shared item is used;
  the converse is not true. Both independent ceilings must be enforced.

The fixed 512 MiB/20 s CPU/30 s wall/64 MiB scratch/180 s scan/one-job
runtime limits are measured/enforced in the separate isolated runner, not
asserted by this structural suite. No resource/AV/DB/production claim here.

"""

from __future__ import annotations

import hashlib
import zipfile
import zlib
from collections.abc import Callable, Iterator
from typing import NamedTuple

from xlsx_fixtures import _write_archive, expected_parts

_MIB = 1 << 20
_BASE = "http://schemas.openxmlformats.org/"
_PKG = _BASE + "package/2006/relationships"
_OFFICE = _BASE + "officeDocument/2006/relationships"
_BOOK = _BASE + "spreadsheetml/2006/main"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml."
_CT = "[Content_Types].xml"
_WB = "xl/workbook.xml"
_WREL = "xl/_rels/workbook.xml.rels"
_S1 = "xl/worksheets/sheet1.xml"
_SS = "xl/sharedStrings.xml"
_COLS = (*"ABCDEFGHIJKLMNOPQRSTUVWXYZ", "AA", "AB", "AC", "AD", "AE", "AF", "AG")
_STORE = zipfile.ZIP_STORED
_DEFLATE = zipfile.ZIP_DEFLATED


class Case(NamedTuple):
    name: str
    valid: bool  # structural conformance only, not a scan result
    source: bytes


def _worksheet(rows: str) -> bytes:
    return f'<worksheet xmlns="{_BOOK}"><sheetData>{rows}</sheetData></worksheet>'.encode("ascii")


def _parts(
    rows: tuple[str, ...] = ("",),
    *,
    names: tuple[str, ...] | None = None,
    shared: tuple[int, tuple[str, ...]] | None = None,
) -> dict[str, bytes]:
    """Writer inputs are fixed by the finite cases below (not a general workbook API)."""
    names = names if names is not None else tuple(f"Panel {i}" for i in range(1, len(rows) + 1))
    paths = [f"xl/worksheets/sheet{i}.xml" for i in range(1, len(rows) + 1)]
    parts = dict(expected_parts("e2e07-store")[:4])
    overrides = [(_WB, "sheet.main"), *[(p, "worksheet") for p in paths]]
    if shared is not None:
        overrides.append((_SS, "sharedStrings"))
    parts[_CT] = (
        f'<Types xmlns="{_BASE}package/2006/content-types"><Default Extension="rels" '
        'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + "".join(f'<Override PartName="/{p}" ContentType="{_MIME}{t}+xml"/>' for p, t in overrides)
        + "</Types>"
    ).encode("ascii")
    parts[_WB] = (
        f'<workbook xmlns="{_BOOK}" xmlns:r="{_OFFICE}"><sheets>'
        + "".join(
            f'<sheet name="{name}" sheetId="{i}" r:id="rId{i}"/>' for i, name in enumerate(names, 1)
        )
        + "</sheets></workbook>"
    ).encode("ascii")
    targets = [("worksheet", p.removeprefix("xl/")) for p in paths]
    if shared is not None:
        targets.append(("sharedStrings", "sharedStrings.xml"))
    parts[_WREL] = (
        f'<Relationships xmlns="{_PKG}">'
        + "".join(
            f'<Relationship Id="rId{i}" Type="{_OFFICE}/{kind}" Target="{p}"/>'
            for i, (kind, p) in enumerate(targets, 1)
        )
        + "</Relationships>"
    ).encode("ascii")
    for p, page in zip(paths, rows, strict=True):
        parts[p] = _worksheet(page)
    if shared is not None:
        refs, unique = shared
        parts[_SS] = (
            f'<sst xmlns="{_BOOK}" count="{refs}" uniqueCount="{len(unique)}">'
            + "".join(f"<si><t>{s}</t></si>" for s in unique)
            + "</sst>"
        ).encode("ascii")
    return parts


def _zip(parts: dict[str, bytes], method: int = _DEFLATE) -> bytes:
    return _write_archive(tuple(parts.items()), method)


def _grid(count: int, cell: Callable[[int, str], str], width: int = 32) -> str:
    out = []
    for start in range(0, count, width):
        r = 1 + start // width
        out.append(f'<row r="{r}">')
        for i in range(start, min(start + width, count)):
            out.append(cell(i, f"{_COLS[i - start]}{r}"))
        out.append("</row>")
    return "".join(out)


def _empty(_i: int, ref: str) -> str:
    return f'<c r="{ref}"/>'


def _ref(_i: int, ref: str) -> str:
    return f'<c r="{ref}" t="s"><v>0</v></c>'


def _inline(ref: str, text: str) -> str:
    return f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>'


def _padded(data: bytes, length: int, seed: bytes) -> bytes:
    """Budget-only XML syntax whitespace, never normalized into literal cell text.

    A deterministic mix of SP/TAB/LF lets us vary decoded length independently
    of original size without excessive compression. All parts stay small.
    """
    assert len(data) <= length <= _MIB + 1
    alphabet = bytes(32 if k < 192 else 9 if k < 224 else 10 for k in range(256))
    return data + hashlib.shake_256(seed).digest(length - len(data)).translate(alphabet)


def _wire_and_decoded() -> Iterator[Case]:
    base = _parts()
    overhead = len(_zip(base, _STORE)) - len(base[_S1])
    for over in (0, 1):
        exact = _MIB + over
        src = _zip(base | {_S1: _padded(base[_S1], exact - overhead, b"wire")}, _STORE)
        assert len(src) == exact
        yield Case(f"original-{exact}", not over, src)

        src = _zip(base | {_S1: _padded(base[_S1], exact, b"member")})
        assert len(src) < _MIB
        yield Case(f"member-decoded-{exact}", not over, src)

        parts = _parts(("",) * 5)
        paths = [p for p in parts if p.startswith("xl/worksheets/")]
        other = sum(len(d) for n, d in parts.items() if n not in paths)
        each, rem = divmod(4 * _MIB + over - other, len(paths))
        for i, p in enumerate(paths):
            parts[p] = _padded(parts[p], each + int(i < rem), p.encode("ascii"))
        assert sum(map(len, parts.values())) == 4 * _MIB + over
        src = _zip(parts)
        assert len(src) < _MIB and all(len(v) < _MIB for v in parts.values())
        yield Case(f"all-members-decoded-{4 * _MIB + over}", not over, src)


def _compressed_len(data: bytes) -> int:
    stream = zlib.compressobj(6, zlib.DEFLATED, -15)
    return len(stream.compress(data) + stream.flush())


def _ratio_parts() -> Iterator[Case]:
    # The weights in the aggregate ratio are the actual packed byte counts.
    # Exact aggregate 32:1 requires *all* entries to have exact 32:1. One extra
    # decoded byte on one member then exceeds both ceilings in one small fixture.
    base = _parts()
    # Published raw-zlib level-6 outputs of these five known XML parts
    # (a syntax-space inserted between two existing tags where noted).
    # No search, trial-and-error input tuning or dependence on a local path.
    padding = {
        _CT: (0, 7456),
        "_rels/.rels": (0, 4992),
        _WB: (1, 5344),
        _WREL: (1, 5120),
        _S1: (0, 3424),
    }
    exact = {}
    for p, data in base.items():
        space, decoded_size = padding[p]
        data = data.replace(b"><", b">" + b" " * space + b"<", 1)
        padded = data.ljust(decoded_size, b" ")
        assert len(padded) == 32 * _compressed_len(padded)
        exact[p] = padded
    assert sum(map(len, exact.values())) == 32 * sum(map(_compressed_len, exact.values()))
    yield Case("all-members-exact-ratio-32", True, _zip(exact))
    plus = exact | {_S1: exact[_S1] + b" "}
    assert sum(map(len, plus.values())) == 1 + 32 * sum(map(_compressed_len, plus.values()))
    yield Case("all-members-exact-ratio-32-plus-byte", False, _zip(plus))
    yield Case("one-member-exact-ratio-32-plus-byte", False, _zip(base | {_S1: plus[_S1]}))


def _dimensions() -> Iterator[Case]:
    for over in (0, 1):
        n = 8 + over
        parts = _parts((_grid(1, _ref),) * n, shared=(n, ("item",)))
        assert len(parts) == n + 5
        yield Case(f"{n}-sheets-with-shared", not over, _zip(parts))

        n = 2048 + over
        yield Case(f"last-row-coordinate-{n}", not over, _zip(_parts((f'<row r="{n}"/>',))))
        a, b = 1024, n - 1024
        pages = tuple("".join(f'<row r="{i}"/>' for i in range(1, s + 1)) for s in (a, b))
        yield Case(f"global-rows-{n}", not over, _zip(_parts(pages)))
        n = 32 + over
        yield Case(f"columns-and-cells-per-row-{n}", not over, _zip(_parts((_grid(n, _empty, n),))))
        n = 32_768 + over
        yield Case(f"global-cells-{n}", not over, _zip(_parts((_grid(n, _empty),))))
        n = 31 + over
        yield Case(f"sheet-name-{n}", not over, _zip(_parts(names=("a" * n,))))
        n = 1024 + over
        yield Case(
            f"inline-token-{n}",
            not over,
            _zip(_parts((_grid(1, lambda i, ref, length=n: _inline(ref, "a" * length)),))),
        )
        yield Case(
            f"shared-token-{n}", not over, _zip(_parts((_grid(1, _ref),), shared=(1, ("a" * n,))))
        )

    # Max-length legal token has 12+6 digits, a sign and a decimal point.
    for token, valid in (
        ("+123456789012.345678", True),
        ("+1234567890123.345678", False),
        ("+123456789012.3456789", False),
    ):
        numeric = _grid(1, lambda i, ref, word=token: f'<c r="{ref}"><v>{word}</v></c>')
        yield Case(f"numeric-{token}", valid, _zip(_parts((numeric,))))


def _elements() -> Iterator[Case]:
    # Control parts and an empty worksheet provide constant baseline nodes.
    # Replace empty c elements by numeric c/v to increase exactly one node at
    # a time without increasing the number of row/cell occurrences.
    count = 32_768
    skeleton = _parts((_grid(count, _empty),))
    base_nodes = sum(data.count(b"<") - data.count(b"</") for data in skeleton.values())
    for target in (50_000, 50_001):
        positive_numbers = target - base_nodes
        assert 0 < positive_numbers < count

        def cell(i: int, ref: str, numbers: int = positive_numbers) -> str:
            return f'<c r="{ref}"><v>{i}</v></c>' if i < numbers else _empty(i, ref)

        parts = _parts((_grid(count, cell),))
        assert sum(data.count(b"<") - data.count(b"</") for data in parts.values()) == target
        assert all(len(d) < _MIB for d in parts.values())
        yield Case(f"xml-elements-{target}", target == 50_000, _zip(parts))


def _text_totals() -> Iterator[Case]:
    for over in (0, 1):
        # Every reference points to the one 1,024-byte literal. One extra
        # *inline* byte (not an extra reference) tests exactly 2 MiB + 1.
        rows = _grid(2048, _ref) + ('<row r="65">' + _inline("A65", "x") + "</row>" if over else "")
        parts = _parts((rows,), shared=(2048, ("a" * 1024,)))
        yield Case(f"projected-{2 * _MIB + over}", not over, _zip(parts))

        # Spread literal cells over four members so that no member is over
        # 1 MiB. A four-symbol alphabet keeps original size below 1 MiB and
        # member ratios below 32:1 while lexical/expanded totals reach 2 MiB.
        alphabet = bytes(65 + k % 4 for k in range(256))
        text = (
            hashlib.shake_256(b"XLSX fixture literal budget").digest(2 * _MIB).translate(alphabet)
        )
        pages = []
        for s in range(4):
            chunk = text[s * 512 * 1024 : (s + 1) * 512 * 1024].decode("ascii")

            def literal(i: int, ref: str, block: str = chunk) -> str:
                return _inline(ref, block[1024 * i : 1024 * (i + 1)])

            pages.append(_grid(512, literal))
        if over:
            pages[-1] += '<row r="17">' + _inline("A17", "x") + "</row>"
        parts = _parts(tuple(pages))
        source = _zip(parts)
        assert len(source) < _MIB and all(len(d) < _MIB for d in parts.values())
        yield Case(f"literal-and-projected-{len(text) + over}", not over, source)


def _syntax() -> Iterator[Case]:
    base = dict(expected_parts("e2e07-deflate"))
    # Well-formed ordinary office constructs, not accepted in this narrow pilot.
    for name, path, old, new in (
        ("formula", _S1, b"<v>1.125</v>", b"<f>1+1</f><v>2</v>"),
        ("xml-normalized-name", _WB, b"Panel A", b"Panel\tA"),
        ("transformed-shared-value", _SS, b">00017<", b">_x0030_0017<"),
        ("missing-preserve", _SS, b">pcs<", b"> pcs<"),
        ("extra-namespace", _WB, b"<sheets>", b'<sheets xmlns:u="urn:unused">'),
        ("wrong-target-id", _WREL, b'rId1"', b'rId77"'),
        ("wrong-mime", _CT, b".worksheet+xml", b".sharedStrings+xml"),
        ("wrong-shared-count", _SS, b'count="6"', b'count="5"'),
    ):
        assert old in base[path]
        yield Case(name, False, _zip(base | {path: base[path].replace(old, new)}))

    unused = (
        base[_SS]
        .replace(b'uniqueCount="2"', b'uniqueCount="3"')
        .replace(b"</sst>", b"<si><t>unused</t></si></sst>")
    )
    yield Case("unused-shared-item", False, _zip(base | {_SS: unused}))
    yield Case("extra-orphan-part", False, _zip(base | {"xl/metadata.xml": b"<unused/>"}))
    rows = (
        '<row r="17"><c r="A17"/><c r="D17" t="inlineStr">'
        '<is><t xml:space="preserve"> 00017 </t></is></c>'
        '<c r="AF17" t="n"><v>-0.000000</v></c></row>'
    )
    yield Case("sparse-empty-and-literal", True, _zip(_parts((rows,))))
    src = _zip(base, _STORE)
    for name, wire in (
        ("bad-final-byte", src[:-1]),
        ("trailing-byte", src + b" "),
        ("leading-byte", b" " + src),
    ):
        yield Case(name, False, wire)


def boundary_cases() -> Iterator[Case]:
    """Fixed corpus; callers must test both acceptance and rejection, never scan it."""
    yield from _wire_and_decoded()
    yield from _ratio_parts()
    yield from _dimensions()
    yield from _elements()
    yield from _text_totals()
    yield from _syntax()


def _cross_check() -> None:
    # Test-only entry point: use the exact independent interpreter and pinned
    # libraries. No run without the second model, no fallback on pin failure.
    import sys
    from pathlib import Path

    from xlsx_physical import evaluate_with_members as physical

    sys.path.insert(0, str(Path(__file__).resolve().with_name("independent")))
    from xlsx_second import evaluate_with_members as second
    from xlsx_second import preload_decoder

    preload_decoder()
    valid = invalid = 0
    seen: set[str] = set()
    for case in boundary_cases():
        if case.name in seen:
            raise AssertionError("duplicate conformance case")
        seen.add(case.name)
        observations = []
        for model, denial in ((physical, "XLSX_TEXT_1_REFUSED"), (second, "XLSX_NOT_VERIFIED")):
            try:
                observation = model(case.source)
            except ValueError as exc:
                if case.valid or str(exc) != denial:
                    raise AssertionError(f"unexpected refusal: {case.name}") from None
            else:
                if not case.valid:
                    raise AssertionError(f"unexpected structural acceptance: {case.name}")
                observations.append(observation)
        if case.valid:
            if len(observations) != 2 or observations[0] != observations[1]:
                raise AssertionError(f"different full manifests/member bytes: {case.name}")
            valid += 1
        else:
            invalid += 1
    if (valid, invalid) != (17, 31):
        raise AssertionError("incomplete structural coverage")
    print(f"PASS dual structural boundary corpus: {valid} exact acceptances, {invalid} refusals")


if __name__ == "__main__":
    _cross_check()
