# M4.6 XLSX-TEXT-1 | approved for isolated development, not admission

On 2026-12-30 at 05:11:31 UTC the owner approved the [exact numerical and
grammar proposal](https://github.com/CrazyMotoCat/STDU_SHOP/blob/b3662ea149e631d584389c01eba6073f016ab8c7/services/m46-xlsx-evaluation/README.md#exact-proposed-numeric-limits-owner-approval-required)
**for development and isolated synthetic testing only**. All numerical
limits and the closed representation below are unchanged. This standalone
trial is distinct from the existing offline extractor, the CSV/PDF profiles
and any application, database, upload, processing or access policy.
Its only possible evidence is a dry observation with `authority=NONE`.
Positive activation requires separate actual DB-bound evidence, independent
review and a subsequent explicit owner decision. No customer files,
external scanners, production settings, original download or quote.

## Historical gate

OD-010D-07
(`.agent/archive/R1-010D-stage-b/docs/plans/OD-010D-07-phased-clean-enablement.md`)
requires exact numeric owner-approved limits **before developing each eligibility
profile**, in order CSV → PDF → XLSX. XLSX remains specifically blocked: a
previous legitimate worksheet carrying a standard harmless AV control received
outer archive OK; complete detection coverage was not established. Separate
reviewed contract amendment, independent security/database review, actual
pinned-engine evidence and owner authorization for enablement are required.
The original proposal and its characterization did not constitute an
approval. The new decision above resolves the numerical development gate
only; an outer scanner result remains insufficient.

## Exact approved development and isolated test limits

All maxima inclusive, quantities integral unless stated. 1 KiB = 1,024
bytes; 1 MiB = 1,048,576 bytes; lengths are exact octets unless defined
as characters. Empty streams/files are rejected. Unsupported feature,
limit, incomplete scan or ambiguity means refusal, never partial approval,
repair or rewriting. This pilot is intentionally constrained to simple
generated workbooks and ASCII literal data, not a general XLSX product promise.

| Resource/structure                                    |                                                                     Proposed maximum |
| ----------------------------------------------------- | -----------------------------------------------------------------------------------: |
| Exact original bytes                                  |                                                                1,048,576 (minimum 1) |
| Physical ZIP member count                             |                             32 hard ceiling; closed package below permits at most 13 |
| ZIP member name bytes                                 |                                                                                  128 |
| Raw packed bytes per member                           |                                                                            1,048,576 |
| Actual unpacked bytes per member                      |                                                                            1,048,576 |
| Aggregate actual unpacked bytes (all members once)    |                                                                            4,194,304 |
| Member and aggregate decompressed:packed ratio        |                                                      32:1 each (integer comparisons) |
| XML element count across all members                  |                                                                               50,000 |
| XML depth including root                              |                                                                                   32 |
| Attributes per XML element / total                    |                                                                          8 / 100,000 |
| Namespace declarations per member                     |                                                                                    4 |
| XML names/namespace URI / attribute value lengths     |                                                                192 bytes / 255 bytes |
| XML lexical text token                                |                                  1,024 bytes (excluding permitted syntax whitespace) |
| Physical/semantic traversal visits                    |                                                                        200,000 total |
| Workbook sheets                                       |                                                                                    8 |
| Relationship edges                                    |                               10 (including root workbook + optional shared strings) |
| Row coordinate per sheet / actual rows globally       |                                                                        2,048 / 2,048 |
| Column coordinate / cells per row                     |                                                                              32 / 32 |
| Total cell count (including explicit empty)           |                                                                               32,768 |
| Shared string count                                   |                                    32,768, with every index referenced at least once |
| Literal cell/shared string text                       |                                                1,024 characters (= ASCII bytes) each |
| Aggregate literal text / projected repeated text      |                               2,097,152 characters each, including shared-string use |
| Sheet name                                            |                                                                        31 characters |
| Numeric token                                         | 20 characters: up to 12 integer digits, 6 fractional digits, optional sign and point |
| Parser address-space ceiling                          |                                                                    536,870,912 bytes |
| Parser CPU time                                       |                                                                                 20 s |
| Parser wall time                                      |                                                                                 30 s |
| Isolated worker scratch ceiling                       |                                67,108,864 bytes; sandbox child file writes forbidden |
| Whole original + inventory + AV + proof wall deadline |                                 180 s maximum and strictly less than remaining lease |
| Evaluated jobs per worker                             |                                                                       1 concurrently |

These do not expand either existing 10/50 MiB upload cap or the existing
candidate extraction limits (4 MiB input, 128 members, 4 MiB/member, 16 MiB
unpacked, 100:1 ratio, 32 sheets, 200,000 XML nodes, depth 64, 4,096 rows,
128 columns, 32,768 cells, 8,192 chars/cell, 2 MiB aggregate text). They do
not establish scanner capacity or imply approval. Check actual measured
memory/CPU/wall/scan limits of the proposed separately reviewed pinned
scanner configuration before qualification. Prove the exact boundary
fixtures, including limits made unreachable by the narrower grammar.

## Approved closed representation for development and isolated tests

### Physical ZIP

- Exact declared `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`,
  `.xlsx` and independently verified physical content agree.
- Byte-zero ZIP local header. Exactly one ZIP32, single disk, one contiguous
  central directory and final fixed 22-byte EOCD with zero comment,
  no ZIP64, preamble, trailing bytes, descriptors, unknown extra fields,
  empty directory entries, aliases, symlinks, archive comments or split media.
  No unindexed records, padding or gaps anywhere. Local record spans exactly
  account for all bytes before the directory and match central order
  and count; no overlapping offsets or entries.
- Case-sensitive canonical permitted ASCII names listed below, with no
  case-fold aliases, duplicate names, traversal, escapes, drive/absolute
  paths, directories or path normalization. General-purpose flags 0 only;
  no encryption or data descriptor. ZIP stored or raw DEFLATE methods only,
  local and central name/flags/method/version/time/date/CRC/packed and declared
  length agree. ZIP version needed and DOS host creation version 20, archive
  regular file DOS external attribute 0x20, internal attributes 0. Valid
  DOS calendar date and time in their normal ranges, no special metadata,
  extra or comment fields. Require recorded offsets, declared lengths and
  sizes inside exact source before any data access.
- For STORE exact packed=unpacked; for DEFLATE complete one raw stream,
  bounded expansion before each allocation and cumulatively, exact complete
  EOF, no unused/unconsumed trailing data, no concatenated stream. Exact
  output length and CRC for every member, not only declared directory totals.
  Retain the immutable original; no extracting a file onto a filesystem,
  executing, repairing or ignoring a member. Every XML member is fully
  independently accounted for and appears in the ordered manifest, not just
  worksheet values retained by the existing extractor.

### Closed OPC/XML graph

- Exactly four mandatory control files: `[Content_Types].xml`,
  `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`;
  1–8 `xl/worksheets/sheetN.xml` with contiguous N starting at 1;
  optionally exactly one `xl/sharedStrings.xml` (only when actually used).
  No other parts, including styles, themes, properties, calculation chains,
  external links, drawings, pictures, comments, macros, named ranges,
  hyperlinks, validation/conditional formatting, or other controls. This
  is not intended to accept ordinary feature-rich commercial workbooks.
- Exact namespaces from transitional Office 2006 package/content-types,
  relationships and spreadsheetML; permitted prefixes only (the default
  namespace in each element context and workbook `r` binding to the exact
  officeDocument relationship URI). No substitutions, rebindings, unknown
  declarations, alternate content or foreign elements/attributes.
  `[Content_Types].xml` contains only the exact rels Default and one exact
  Override for each workbook, worksheet and optional sharedStrings part.
  No absent, duplicate or unconsumed override.
- Root relationship `rId1` is exactly the internal officeDocument target
  `xl/workbook.xml`. Workbook root exactly `workbook/sheets/sheet` with
  ordered unique visible sheets, canonical sheetId=1..N, r:id=rId1..rIdN;
  sheet name nonempty ASCII letters/digits/space/underscore/dot/hyphen,
  no leading/trailing whitespace or case-fold duplicates. Workbook
  relationships are exactly the ordered internal worksheet targets
  `worksheets/sheetN.xml`; sole optional sharedStrings relation rId(N+1)
  -> `sharedStrings.xml`. The two relationship namespaces, IDs, exact role
  URIs, canonical relative targets and exact target MIME/context all agree;
  no TargetMode declaration, URI escapes, external targets, fragments,
  absolute paths, parent traversal, unresolved/ambiguous targets or orphan
  parts. Every member consumed exactly once by the closed graph.
- Strict UTF-8/ASCII pilot: no BOM, NUL or malformed UTF-8; only printable
  ASCII literal content; syntax may also contain ASCII space/tab/LF.
  No CR/newline normalization inside data, DTD, entity references (including
  numeric/predefined references), processing instructions other than optional
  exact initial XML declaration `<?xml version="1.0" encoding="UTF-8"?>`,
  CDATA, comments, XInclude or entity expansion. Elements/attributes restricted
  to exact names/context/grammar; no unknown elements, mixed or ignored
  content, duplicate attributes/tags or arbitrary metadata. All literal
  strings direct printable ASCII excluding `<`, `>`, `&`. Preserve spaces
  exactly; a `t` with leading/trailing spaces requires the exact
  `xml:space="preserve"` attribute, otherwise no extra attributes.
- Worksheet exactly `worksheet/sheetData/row/c`; rows increasing canonical
  decimal coordinates 1–2,048, explicit source coordinate gaps retained;
  cells increasing canonical uppercase columns A..AF with matching row,
  no duplicates or hidden/merged cells. Cell allowed shapes only:
  `c[r]` empty, `c[r,t="inlineStr"]/is/t` exact plain string,
  `c[r,t="s"]/v` canonical zero-based index of exactly one shared string,
  `c[r,t="n"]/v` or `c[r]/v` finite decimal. Decimal lexical grammar:
  `[+-]?(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?`, no exponent, preserve lexical
  bytes (no calculation, rounding or interpretation of style).
  No other cell type, cached result, formula, style or operational field.
  Optional shared string table exactly `sst/si/t` plain values with
  canonical count and uniqueCount attributes matching references and items;
  disallow duplicate/unused items and rich/phonetic text or transformed
  encodings. Validate every node, text, attribute and relationship, not only
  those used to create extraction rows.

This narrow grammar removes XML unescaping/representation transforms; raw
member bytes already contain every permitted literal value. If future
profiles allow escaped entities, rich text or another encoded form,
separately check and scan all interpreted bytes under explicit bounds.
No unknown structure is an opportunity to infer absence of malware or
strip bytes to force success. Real Unicode, styled sheets, formula-bearing
or metadata-heavy documents require separately reviewed future profiles.

## Evidence required before any separate admission decision

1. Reuse the bounded physical/CRC/DEFLATE/graph concepts in
   `services/ingestion/src/ingestion/specification_xlsx.py` but do not confuse
   the current **offline extraction** result with an authorization. It
   consumes raw contents and returns projected source records; it has a
   broader accepted subset (including formulas as inert source warnings,
   styles, rich strings, extra/control fields), larger limits, no independent
   complete manifest emission or real scanner epoch. A separately implemented
   strict physical parser and second independently pinned ZIP/XML model,
   operating in a bounded non-networked child with sanitized environment
   and no inherited storage/DB descriptors, must cross-check every physical
   span/entry and exact context/decoded bytes; fail closed if either disagrees.
   Existing stdlib ZipFile and the extractor share parts of the same model;
   this characterization alone is not independence certification. Pin and
   measure exact runtime/library/decoder versions and the OS isolation
   barrier in subsequent reviewed implementation, not via a monkeypatch.
2. Manifest: immutable exact original SHA-256/length and ordered physical
   entries, each canonical path/index, local/central offsets, packed size/CRC/
   digest, decoded size/digest, MIME and closed graph role. Explicit complete
   accounting for physical bytes and every allowed XML member. Parent verifies
   bounded parser output framing, exact original and manifest and every raw
   and decoded digest/size; no generic trust in the parser returning a boolean
   or projected rows. Member index ordering and manifest digest must bind then
   to actual scanner stream identities; reject omissions, repeats or changes.
3. Actual pinned trustworthy local ClamD, one absolute deadline strictly
   inside lease and same verified service instance, fresh signature/resource
   evidence before and after the full IDSESSION covering original plus
   **each and every** exact decoded member. No normalized export, CSV or
   text projection in place of exact original/member observations. Actual
   per-stream result, length and digest verified against ordered manifest;
   timeout, disconnect, unknown warning, incomplete/partial bytes or missing
   member, parser/probe/scanner/resource failure, changed/stale epoch or
   detection gives refusal. Outer archive OK by itself is never CLEAN.
4. Distinct restricted verifier principal alone creates immutable, expiring,
   one-shot eligibility _evidence_ linked to document/job/current lease
   and version, independent physical/graph/manifest proof, actual scanner
   epoch/results, profile/policy and exact original size/hash. The scanner
   worker, runtime and operator cannot register/mint the proof. Separate
   reviewed DB finalization atomically rechecks roles, evidence bindings,
   lease/fence, current readiness, revocation and expiry; also checks
   admission/open/release, retry/replay and concurrent revocation. No actual
   evidence table, GRANT, upload route or policy change in this package.
5. Tests before any enablement: real independently readable ordinary
   synthetic workbooks (STORE and DEFLATE, multiple sheets, plain inline
   and shared lexical strings), full exact ordered inventory and actual
   same-epoch per-member scan. A legitimate compressed worksheet with
   the standard harmless AV control must be independently opened and its
   exact accessible decoded member submitted to actual pinned ClamD. Observe
   outer original separately, require the decoded worksheet detection and
   overall refusal even if outer answer is OK. Raw marker occurrence,
   controlled fake response, candidate extraction and successful independent
   workbook open are not malware scanner evidence. If actual decoder/member
   detection is not established, do not approve activation; broader value
   scanning or grammar/engine changes require further explicit approval and
   evidence. No external scanner or customer data.
6. Negative matrix: exact and one-over effective size/ratio/member/text/
   XML/coordinate/depth/time/visit/memory/scratch bounds, invalid physical
   header/directory/CRC/offset/duplicate/truncated/suffix, unsupported
   encryption/containers/relationships/features/namespaces/entities/formulas,
   orphan/unknown structure, wrong MIME/name/digest/size, parser/scanner/
   probe unavailable, mid-stream loss/cancel/lease expiry, incomplete/forged
   inventory, altered member, stale or changed epoch, role/evidence
   impersonation, replay, fences and concurrent revoke. For every denial
   verify absence of grant/CLEAN, unchanged original and consistent audit.
   Distinguish real scanner observations, controlled protocol fault tests,
   structural tests and SQL/API runtime evidence. Keep L0 unchanged.

## Current standalone dry trial

The mandatory `m46-xlsx-dry` job runs on a disposable hosted Linux runner
in a clean checkout. It compares a byte-oriented ZIP/zlib and XML grammar
implementation to an independently implemented ZIP directory, libdeflate
and namespace-aware Expat model, including entire decoded members and exact
cell projections. For the three sealed synthetic recipes, a current real
local ClamD receives the original plus **every** decoded XML part. The
two ordinary workbooks require no detection at either layer. The separately
audited harmless 68-byte calibration must actually be detected in the
control's scanner session in either outcome. It never substitutes for the
1,164-byte decoded DEFLATE worksheet itself.

| Genuine observation on the control worksheet                                              | Standalone measurement and consequence                                                                                                             |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Detection, with complete expected observations                                            | `PASS_REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY`; the control is refused, no document admission.                                                       |
| No detection, with complete expected observations and bare calibration detection          | `VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP / NOT_QUALIFIED`; the harness refuses qualification. The scanner did **not** detect the control worksheet. |
| Any missing/unexpected result, stale epoch, version change, timeout or incomplete cleanup | CI fails; no proof, no qualification.                                                                                                              |

A green component job may therefore certify a **measured refusal only**.
The profile and E2E-07 remain blocked for positive use. The independent
checker binds the exact tested Git revision, three original and canonical
manifest hashes, physical member identities/bytes and complete per-member
observations, all three before/after epoch checks and disposable resource
cleanup. It retains no raw cell text and issues no authority.

On 2026-12-30 05:19 UTC the separate native test using ClamD 1.4.7 and
fresh authentic daily 28225 (2026-12-29 06:25:39 UTC) observed no detection
for three originals and all 20 decoded parts, including the negative
worksheet. The bare 68-byte calibration was detected (`Eicar-Test-Signature`).
This native run alone does not establish hosted scope, same-session probes
or DB proof. The [separate proposed literal amendment](../../docs/contracts/proposals/R1-011-XLSX-TEXT-1-LITERAL-1.md)
does not weaken this original criterion and is not authorized by the
original numerical decision.

### Verified hosted characterization (PR #133 and independent post-main)

[#133](https://github.com/CrazyMotoCat/STDU_SHOP/pull/133) merged at `a320d159d10121cb58068231c357ce727a8c6827`, tested merge candidate `f2e3591009a11712ad12fbb72635225aa9b1bdac`; [FAST 52687220951](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52687220951) and [FULL 52687221090](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52687221090) retry success, [exact merge gate 163067604398](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52687221090/job/163067604398) PASS. XLSX [job 163055288100](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52687221090/job/163055288100) and [retry log 163060071383](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52687221090/job/163060071383) identify one run `ff82413cfe0b472186439fc8f6e95e58`, 753/774/805 ms. [Independent post-main FULL 52691316621](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52691316621) (15/15), [genuine repeat 163068617881](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52691316621/job/163068617881) on exact main `a320d159d10121cb58068231c357ce727a8c6827`: new run `f5e215e4dbd040729d6aefe3e9eae171`, 962/988/1000 ms; [exact push gate 163074507393](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52691316621/job/163074507393) PASS.

Both disposable hosted trials measured three original and twenty exact member NO_DETECTION observations (6+7+7) on current ClamAV 1.4.7 daily 28225; the 1,164-byte control XML was missed and the separate official 68-byte calibration was detected in the same control session. The exact epoch/instance probes, all 32 required native-library/model/source/Office/guard unit tests, 17/31 structural cases through 96 real OS-confined children, and cleanup of all 8 owned resources passed. Both ledgers reported `VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP / NOT_QUALIFIED`, authority NONE, positiveAdmission false and databaseProof false. This is a verified refusal of qualification, not a document verdict, and no positive E2E acceptance follows.

### Cloud provider boundary

The owner reminder of 2026-12-30 confirms the intended Cloudmersive-primary, ClamAV-fallback direction, not a new operational authorization. [SEC-API-02](../../docs/contracts/R1-010D-amendment-SEC-API-02.md) still allows only a synthetic loopback mock; [SEC-API-03](../../docs/plans/SEC-API-03-live-validation.md) provides a separate HTTPS client for two fixed CSV fixtures, excludes XLSX, and requires explicit approval before actual provider traffic. No reviewed runtime auto-switch exists. The [historical cloud trial summary](../../docs/plans/SEC-API-02-cloudmersive-amendment-draft.md) reports a worksheet-cell control miss in both cloud modes; its older integration criterion does not relax the present numerical XLSX profile. A Cloudmersive XLSX campaign requires separate explicit account, quota, transfer/region, fixture, and provider approval and independent evidence. No external scanner use, customer file, provider key, production activation or positive admission is authorized by this clarification.

```sh
# Exact tested GitHub revision, fresh per-job directory, hosted Linux only.
task_temp="$(mktemp -d "$RUNNER_TEMP/m46-xlsx-dry-XXXXXXXX")"
RUNNER_TEMP="$task_temp" python3 -I -B services/m46-xlsx-evaluation/hosted/run.py
python3 -I -B scripts/m46-xlsx-dry-ledger-check.py "$task_temp" "$GITHUB_SHA"
```

This tests the standalone component only, not the application. No database
authorization, scanner grant, extraction, employee workflow or E2E-07
acceptance follows from the exit status. See the [current M4.6 acceptance
matrix](../../docs/plans/M4_6_ACCEPTANCE.md) for what was actually observed.

## Historical local commands and observed results (2026-12-29 UTC)

On clean retrieved main `efc66718cbac293b304b23cf5e996979678237a2`:

- Existing pinned ingestion runtime/test dependencies installed from unchanged
  `uv.lock` with CPython 3.14.3 in an isolated worktree. Existing
  `uv run --locked pytest tests/test_specification_xlsx.py -q`:
  **50 PASS** (0.21 s), no changed limits or monkeypatch beyond test cases
  already provided by repository.
- New five standalone known-artifact tests through the current real
  `parse_xlsx` code on that pinned 3.14.3 environment: **5 PASS** (0.006 s).
  Actual extraction preserves two sheets, source row coordinates, lexical
  text and numeric data; exact decoder and independent stdlib ZIP compare
  full member bytes against the fixed generated part list, and CRC check
  succeeds. Damaged archive and orphan rejected; same existing extractor
  accepts 9-sheet/formula-containing fixture with inert warning. These
  observations deliberately demonstrate why its broader result cannot
  establish the narrow proposed profile.
- All six new tests including separate independent format compatibility
  ran on the available CPython 3.12.16 with OpenPyXL 3.1.5: **6 PASS**
  (0.250 s). Both the plain and standard harmless-control workbooks open
  correctly; the control is exactly a text cell in the **DEFLATED** second
  worksheet, the observed decoded member matches the generated bytes.
  OpenPyXL is only a local research compatibility check, not an approved
  future runtime dependency or scanner. No fixture files written to disk.
- Ruff lint/format using existing project config: PASS, no modification
  to existing code. Local DOCKER_RESOURCES: NOT_USED. No ClamD runtime test
  of these XLSX fixtures was performed. Previous hosted CSV jobs'
  genuine harmless AV recognition and runtime are **not XLSX evidence**.
  All positive profile qualification, decoded worksheet detection and DB/API
  admission remain NOT_PERFORMED / BLOCKED_BY_PROFILE_GATE.

From repository root, pinned ingestion venv for the five stdlib-only tests:

```sh
PYTHONPATH="$PWD/services/ingestion/src" PYTHONDONTWRITEBYTECODE=1 \
  services/ingestion/.venv/bin/python \
  services/m46-xlsx-evaluation/test_characterization.py ExistingExtractorCharacterization
```

For all six research tests, use a separate Python environment with
installed OpenPyXL 3.1.5; for example the observed existing cloud
Python 3.12.16 environment:

```sh
PYTHONPATH="$PWD/services/ingestion/src" PYTHONDONTWRITEBYTECODE=1 \
  python3 services/m46-xlsx-evaluation/test_characterization.py
```

Do not point these tests at user files or run a scanner against an
unverified or production service; the current hosted runner accepts no caller-supplied document.
