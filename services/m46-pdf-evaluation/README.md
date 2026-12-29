# M4.6.1 PDF-TEXT-1 research package (ADMISSION NOT ACTIVE)

This directory is standalone test-only preparation, not a profile implementation,
an independent proof writer, a worker, a scan verdict, or admission evidence.
R1-010/011 are in scope; M2/CAT-03 authority is **not** imported. Nothing imports
this directory from CI, API, worker, migrations, or runtime.

## Approval prerequisite

The owner's archived OD-010D-07 phased proposal
(`.agent/archive/R1-010D-stage-b/docs/plans/OD-010D-07-phased-clean-enablement.md`)
requires exact numeric limits approved by the owner **before development** of
each eligibility profile; CSV first, then PDF, then XLSX. Every profile
requires a separate contract amendment, independent security/database review,
pinned-engine evidence, and separate approval for enablement. The owner explicitly approved the numeric profile below for development and disposable synthetic qualification on 2026-12-29 00:39:46 UTC. That does not authorize admission, CLEAN, real-data processing, or production. This remains historical characterization, not the profile implementation. The existing frozen deny, authority boundaries and upload policies are untouched; no positive PDF eligibility is established.

## Exact approved development/test pilot bounds (not active admission)

All maxima inclusive, quantities integral unless stated; bytes are octets,
KiB = 1024, MiB = 1048576. Reject unsupported inputs; no partial success, repair,
rewrite, downsampling or exception to fit a limit. This intentionally narrow
profile tests generated synthetic engineering text; broad PDF coverage, OCR,
non-ASCII scripts, real/customer originals and staff file delivery are not
authorized by it.

| Resource/structure                                                                 |                                                                Development/test maximum |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------: |
| Exact original bytes                                                               |                                                                   1,048,576 (minimum 1) |
| Indirect objects (excluding xref object 0)                                         |                                                                                     256 |
| Pages                                                                              |                                                                                      16 |
| Direct container depth, indirect graph depth excluding validated parent back edges |                                                                                 16 each |
| Dictionary entries and array elements per container                                |                                                                                 64 each |
| Named resource fonts per page                                                      |                                                                                       8 |
| Stream objects                                                                     |                                                                                      32 |
| Raw bytes per stream                                                               |                                                                                 262,144 |
| Decoded bytes per stream                                                           |                                                                                 262,144 |
| Aggregate decoded bytes across unique streams                                      |                                                                               2,097,152 |
| Flate decoded-to-raw ratio                                                         |                                     20:1 (integer comparison; reject empty raw/decoded) |
| Physical/parser traversal visits                                                   |                                                                    100,000 per original |
| Content lexemes                                                                    |                                                        16,384 per stream; 100,000 total |
| Content operators                                                                  |                                                          4,096 per stream; 32,768 total |
| Operand stack                                                                      |                                                                                       6 |
| Text-show operators                                                                |                                                                2,048 across all streams |
| Text-show literal bytes                                                            |                                                         1,024 each; 2,097,152 aggregate |
| Output extraction (post-admission; never scanning authority)                       | 2,048 rows, 128 columns/row, 32,768 cells, 1,024 chars/cell, 2,097,152 total text chars |
| Name spelling/number token/absolute numeric value                                  |                     32 ASCII bytes / 12 ASCII bytes / 10,000 (at most 3 decimal places) |
| Parser address space hard ceiling                                                  |                                                                       536,870,912 bytes |
| Parser CPU time                                                                    |                                                                                    20 s |
| Parser elapsed time                                                                |                                                                                    30 s |
| Isolated worker scratch ceiling                                                    |                                   67,108,864 bytes; sandbox child file writes forbidden |
| Whole original + inventory + AV + proof wall deadline                              |                                    180 s maximum and strictly less than remaining lease |
| Evaluated jobs per worker                                                          |                                                                          1 concurrently |

The proposed source maximum fits within existing 10/50 MiB upload caps and
4 MiB M4 offline extraction cap. The proposed structure/output maxima are at
or below current offline extraction ceilings; they do not increase those
limits. The M2 tested parser envelope is broader (20 MiB input, 250 pages,
20,000 objects, depth 64, 32 MiB/stream, 128 MiB decoded); therefore inheriting
its STRUCTURE_OK as proof would be incorrect. The pilot also requires measured
container/engine resource capacity and unchanged current M46 scanner policy;
the numbers are not performance certification.

## Proposed closed representation

- Exact declared application/pdf, .pdf, and content agree. At offset zero:
  `%PDF-1.4\n%\xe2\xe3\xcf\xd3\n` only. Outside exact stream payloads,
  grammar allows LF, ASCII space and tab separators only; no arbitrary comments,
  NUL, alternative magic, or alternate header. Exact EOF ends in `%%EOF\n`;
  no suffix. Single classic xref subsection; contiguous object numbers 1..N,
  generation 0; object 0 exact conventional free entry. Every xref offset
  points to the exact complete corresponding object. One unambiguous trailer
  with only Size and Root, canonical startxref; no duplicate key/definition,
  repairs, unused holes, hidden or unaccounted spans.
- Catalog exactly Type and Pages. Root Pages exactly Type, Kids and Count;
  flat, unique Page references matching count, no alternate page subtree.
  Page exactly Type, Parent, MediaBox, Resources, Contents. Parent is the sole
  verified back edge to the root. MediaBox coordinates bounded and increasing.
  Each Contents is a direct ref to a stream or array of up to two distinct
  stream refs. Each content stream is owned by exactly one page; all objects
  reachable and all references valid in their context; only immutable shared
  font objects permitted, no arbitrary recursion/cycles.
- Inline Resources exactly Font. Font aliases are F followed by 1–2 ASCII
  digits (nonzero leading digit). Ref target exactly Type=Font, Subtype=Type1,
  BaseFont in Helvetica, Courier, Times-Roman. No embedded/programmatic font,
  alternate encoding, CMap, image, external resources or unknown dictionary key.
- Direct integer stream Length; one raw payload or exact single
  Filter=/FlateDecode. No parameter dictionary, filter chain/array or
  structural stream. Consume exactly the declared raw bytes. Flate requires
  normal single zlib stream, no preset dictionary, complete end, no unused
  or unconsumed input, no concatenated stream/trailing bytes. Expansion
  limit enforced _before_ decode allocation, combining per-stream, aggregate
  and ratio budgets. Distinct stream inventory is ordered by object number.
- Content grammar: restricted literal ASCII strings (0x20–0x7e excluding
  parentheses and backslash), no encoded/escaped/hex strings or names,
  comments, alternate operators or byte encodings. Text-only operators
  BT/ET, Tf, Td, Tj, TL, Tm, T*; exact operand counts/types, finite
  bounded numbers, valid font alias/positive font size, all non-BT/ET
  operations inside a balanced non-nested text block, no dangling operands,
  font selected before text show. Independently validate the complete
  decoded stream, not just text extracted by a renderer. No unknown structure,
  metadata, annotation, form, attachment, actions, encryption, xref stream,
  object stream, linearization, incremental update or content outside this
  closed subset.

This is an initial synthetic pilot proposal, not a decision to reject otherwise
valid commercial PDFs indefinitely. Generalizing it requires new evidence
and approved scope. Further exact grammar/operand semantics and all boundary
fixtures must be agreed in the separate reviewed amendment.

## Subsequent implementation and evidence requirements (not implemented)

1. Reuse tested M2 physical grammar/cross-check design and pinned
   pikepdf 10.19.0/libqpdf 12.4.4 in a separate sandboxed verifier. The existing
   M2 parser permits additional objects/operators/filters and its budget
   constants are larger. Do not edit M2/CAT-03 contracts/code or transfer its
   ELIGIBLE verdict, privileges, files or DB state; apply stricter numeric
   bounds at every allocation/parse/visit and independently cross-check the
   full raw+decoded inventory with the pinned non-recovering second parser.
2. Maintain the exact immutable original, bound to document/job/lease/version,
   MIME/extension, policy version, SHA-256 and length. Prove total physical
   coverage and all decoded streams. A bounded independent non-networked
   child supplies the ordered object-id/raw-size/raw-sha/decoded-size/
   decoded-sha inventory and decoded bytes to its constrained parent;
   no parser-provided eligibility boolean. Parent verifies complete framed
   output, original digest, inventory and exact byte hashes. Raw original
   and every decoded stream are separately submitted to the actual local
   pinned ClamD over trustworthy internal transport. No normalized, rewritten,
   rendered or text-only replacement of original. Scan all interpreted literal
   bytes as required if any representation later permits transformed strings.
3. One absolute time budget, actual same authorized scanner instance,
   clean same-session sequencing and fresh VERSION/script/resource/epoch
   attestations before and after **the complete** set of original and
   member observations. Each reply and exact sent length/hash must bind to
   the corresponding inventory entry. Any partial/error/detection, changed
   or stale epoch, resource/probe loss, malformed output, unknown alert or
   deadline fails closed. Treat ClamD OK as observation only.
4. Independent restricted verifier principal alone writes immutable,
   expiring, nonreplayable evidence binding original and inventory plus
   actual scanner epoch and policy. A separate restricted worker
   principal cannot create or mint that proof. Transactional DB review
   must prove version/lease/fence/role/identity/revocation and freshness
   checks before finalize and at admission/open/release, including
   concurrent revoke/retry. Do not broaden the CSV proof contract or
   authorize an arbitrary fixture hash. No direct SQL patch exists here.
5. Subsequent synthetic tests: known multi-page raw+Flate text with full
   per-stream actual observations; standard harmless antivirus control in an
   accessible decoded stream; exact bounds and one-over each limit;
   mismatch type/name/hash/size; damaged physical xref/end/graph; unsupported
   structures; failed/deadline/cancelled parser, scanner and probe; missing
   or incomplete inventory, forged principal/evidence, stale epoch,
   lease/replay/fencing and concurrent revocation. Real engine observation,
   OS sandbox/resource tests, DB/API integration and synthetic fixture
   characterization each reported separately. No production, live
   originals, protected download or activation.

## Explicit local characterization command

Install the four existing hashed Linux CPython 3.12 x86-64 wheels from
`services/catalog-document-scanner/requirements-linux-py312-x86_64.txt` into
a private dependency directory. From repo root (substitute its absolute path):

```sh
PYTHONPATH="$PWD/services/catalog-document-scanner:<absolute-pinned-deps>" \
  PYTHONDONTWRITEBYTECODE=1 python3 services/m46-pdf-evaluation/test_characterization.py
```

This runs the existing M2 sandbox child on deterministic generated inputs and
checks actual raw/decoded bytes on those known fixtures. The 17-page and
object-stream examples demonstrate broader M2 behavior; no new profile
decision, positive scan verdict, grants or admission route is produced.
See the exact independent M2 component proof in
`docs/plans/M2-CAT-DOCUMENTS-scanner-proof.json` (COMPONENT_GO_ONLY).
Pinned ClamD tests are separate from parser tests. Do not run these tests
against customer PDFs or a production service.

### Observed evidence (2026-12-29 UTC)

- On exact retrieved main `efc66718cbac293b304b23cf5e996979678237a2`,
  installed the unchanged four M2 SHA-256-pinned wheels into a separate
  ephemeral dependency directory and ran Python 3.12.16 on Linux x86-64.
  Existing `python -m unittest discover -s tests -v` from M2:
  11 passed, 2 skipped (no owned local pinned ClamD), 13.319 s. Its actual
  seccomp process forbids open/socket/exec; this is M2 characterization.
  New explicit local test command above: 6/6 passed in 3.276 s, including
  actual sandbox structure and byte-exact physical-vs-qpdf inventory for
  two synthetic text-only pages (one raw and one Flate stream).
- Independently read the actual hosted M46 real-isolated-admission job
  logs [run 52408199843, job 162113533312](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52408199843/job/162113533312)
  and [run 52410943721, job 162122667304](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52410943721/job/162122667304):
  both reported genuine isolated harmless AV recognition without a document
  or grant, exact uploaded CSV/independent proof/fresh ClamD agreement,
  real login/assignment and broker, replay/foreign authorization/revocation/
  cancel/stale readiness/negative file and L0 audit, independent PostgreSQL
  ACLs and confirmed exact disposable resource cleanup. This is actual
  scanner and CSV runtime evidence, **not PDF stream AV coverage**.
- No local Docker or ClamD was used by this package; local
  DOCKER_RESOURCES: NOT_USED. No changes were made to shared API, schema,
  authority, scanner, CI or production assets. PDF combined eligibility,
  decoded stream real AV test, current-profile exact resource bounds,
  proof/DB admission and activation: NOT_PERFORMED / BLOCKED_BY_PROFILE_GATE.

The standard harmless EICAR control contains parentheses and a backslash,
which are excluded by the proposed literal grammar. A generated compressed
stream carrying this exact control is therefore a **scanner component negative
control** and also a structural rejection; it cannot be claimed as a
profile-conforming combined fixture. The separate approval/review must
explicitly account for this distinction. If interpreted-marker combined
coverage is required, review a different grammar with only the three canonical
literal escapes (backslash, opening and closing parentheses), independent
cross-checked unescaping and separate exact interpreted literal scanning
under the same actual scanner epoch (proposed maximum 32 transformed
literals of 1,024 bytes each / 32,768 bytes total), before any such extension.
That is an alternative, not part of this proposal or an enabled fallback.
