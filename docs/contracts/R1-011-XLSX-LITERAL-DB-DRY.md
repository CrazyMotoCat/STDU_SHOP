# R1-011 · XLSX-TEXT-1-LITERAL-1 · DB-bound dry contract

**Status: OWNER_APPROVED — SYNTHETIC ISOLATED DB-BOUND DRY ONLY; NO DOMAIN AUTHORITY.**

Owner approved only this exact draft.1 on 2027-01-02 05:09 UTC.
Approved source: `d8f1b484d2769e94cd8a54a5d530e218903d8804`,
Git blob `a1d7800470e4619f5733d5abb598cb48e77e07fb`.
Approval does not establish installation, a passing run, or positive admission.
This is the approved contract for a fresh, disposable synthetic-only PostgreSQL contour
after the [separate literal component experiment](proposals/R1-011-XLSX-TEXT-1-LITERAL-1.md).
The 2027-01-02 02:53 UTC owner decision authorizes that standalone experiment,
at that time, not this database change, its isolated SQL roles, or positive admission.
The later approval recorded above covers this DB-bound dry only.
The component PR and independent post-main FULL must prove real mapped E20
detection and exact cleanup before this contract can be installed. The original
whole-file/whole-member XLSX experiment remains NOT_QUALIFIED; neither its
negative result nor a bare calibration is a document-safety verdict.

## 1. Decision and absolute boundaries

Separate owner approval: implement and run the **exact DB-bound dry
contract below** on a disposable, generated-only test stand; install only the
new isolated SQL and narrow test-only SQL principals specified here. SQL EXECUTE
privileges on the dedicated dry wrappers are approved explicitly; **no domain
permission, processing grant, original-release grant, CLEAN, upload/download
authorization, extraction, matching, engineering approval, commercial handoff
or M5 change** follows from them.

Do not alter decisions 1–108, ordinary Prisma migrations, production schema,
production configuration, existing public/staff API/OpenAPI/shared DTOs,
application RBAC, role memberships, existing CSV/PDF proof paths, or any of
their gates. Do not use real/customer documents, external scanners, production
credentials/services, arbitrary paths or additional fixtures. No positive
admission, RC or E2E-07 acceptance is asserted. This approval alone does not
authorize any future positive project slice.

The three exact seals (no configuration override):

| Fixture       | Original SHA-256                                                   | Bytes | Members | Occurrences | Literal bytes |
| ------------- | ------------------------------------------------------------------ | ----: | ------: | ----------: | ------------: |
| e2e07-store   | `960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d` |  4073 |       6 |          32 |           183 |
| e2e07-deflate | `6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258` |  2209 |       7 |          32 |           183 |
| av-control    | `e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f` |  2280 |       7 |          32 |           239 |

All have two sheets and eight physical rows. The third is a **negative
control, never a positive candidate**. Preserve existing source/profile limits
and all three immutable source recipes. No normalization or deduplication.

## 2. Existing precedent, isolated installation and principals

Reference precedent: [PDF DB-dry README](../../services/m46-pdf-profile/db_verify/README.md),
`apps/api/prisma/m46-isolated/06-pdf-dry-proof.sql`,
`scripts/m46-pdf-db-init.mjs`, `scripts/m46-pdf-db-owned-run.py`,
`scripts/m46-pdf-db-ledger-check.py`,
`apps/api/src/scan-worker/m46-pdf-dry{,-raw,-monitor}.ts`, and
`services/m46-pdf-profile/db_verify/{parent,observer_child,contract_probe}.py`.
Reuse reviewed containment and transport primitives only; do not extend or
reinterpret the PDF domain receipt, generic CLEAN path or scanner broker.

The new `apps/api/prisma/m46-isolated/11-xlsx-literal-db-dry.sql` is separate
from the ordinary migrations and existing isolated 01–10. Install on a new,
empty `stdu_m46_isolated` database after ordinary migrations and isolated
01–05, with `stdu.m46_isolated=reviewed-synthetic`. Reuse the unchanged
`scripts/m46-init.mjs` bootstrap; distinguish its intentional fixture staff,
catalog, roles and memberships from user-submitted domain records. Before
installing 11, require **zero** inquiries, upload intents, source documents,
scan jobs, profile proofs, processing grants and extraction runs; no prior
XLSX or PDF dry/positive installation or colliding principals, no mixed
control/genuine modes or non-disposable target. Verify the exact existing
bootstrap corpus (two CSV-ASCII-1 rows for its positive CSV and warning CSV,
one NEGATIVE-SCAN-1 row for its unsupported CSV, all initially enabled by
01–05). No additional baseline fixture is allowed and the baseline remains
unchanged. No ordinary startup, automatic migration or service may install
or activate this file.

New NOLOGIN owner and NOLOGIN execution groups, all NOSUPERUSER/NOCREATEDB/
NOCREATEROLE/NOREPLICATION/NOBYPASSRLS, no membership of the owner granted to
any login. Exact test LOGINs created only by the disposable initializer, each
with distinct freshly generated credentials and one corresponding group:

| NOLOGIN group                | LOGIN                         | Allowed new wrapper functions                                                                                                |
| ---------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `stdu_m46_xlsx_dry_owner`    | none                          | owns all new private objects; narrowly scoped existing read/lock, claim and fixed-negative finalization primitives           |
| `stdu_m46_xlsx_dry_raw`      | `stdu_m46_xlsx_scan_test`     | `xlsx_dry_claim(document,lease_hash,request)`, `xlsx_dry_record_raw(body)`, `xlsx_dry_close(job,version,lease_hash,request)` |
| `stdu_m46_xlsx_dry_verifier` | `stdu_m46_xlsx_verifier_test` | `xlsx_dry_snapshot(document)`, `xlsx_dry_record_verifier(body,negative_generation)`                                          |
| `stdu_m46_xlsx_dry_monitor`  | `stdu_m46_xlsx_monitor_test`  | `xlsx_dry_note_health(ready,instance,engine,version,date,fingerprint,probe_before_ms,probe_after_ms)`                        |

All wrappers are in `m46`, fixed signatures, SECURITY DEFINER only where
needed, explicit safe search_path, exact `session_user`/role checks and
REVOKE ALL from PUBLIC. All three dedicated LOGINs may additionally execute
the fixed no-argument `m46.xlsx_dry_identity()` wrapper to obtain and verify
only the immutable installed mode/run identity. The wrapper validates
the designated caller role and has no mutation capability. No direct
table DML/SELECT, ownership, cross-role wrapper, arbitrary original or
broad legacy procedure access for those logins.
Use INHERIT TRUE, SET FALSE, ADMIN FALSE on dedicated memberships. If the
unchanged legacy claim/finalize requires old role membership as in PDF,
the raw LOGIN's **only additional** membership is `stdu_scan_worker` with
INHERIT FALSE, SET FALSE, ADMIN FALSE; PostgreSQL 18 actual tests must prove
MEMBER true but USAGE/SET false and direct old claim/finalize/pin/readiness/
read, generic CLEAN and SET ROLE denied. No membership of roles that can
approve, extract, process or release originals. Owner privileges on existing
tables limited to the exact SELECT and column lock privileges required by
the isolated wrappers; no UPDATE of safety/access states except through the
unchanged fixed-negative finalizer. No credentials enter parser children.

Use existing guest upload/quarantine and private lease stream only. The
disposable setup owner may insert the exact three sealed hashes/sizes into
the existing `m46.fixture_corpus` with `profile='NEGATIVE-SCAN-1'`, not CSV
or a positive profile. Add exactly three initially disabled legacy-negative
rows and exactly three initially disabled new XLSX corpus rows, beyond only
the three existing bootstrap corpus rows. Do not edit the existing CSV or
negative CSV entries. Only this initializer may enable the six new matching
rows, in one transaction after full seed/identity/ACL/isolation preflight;
recheck exact cardinality, tuple, enabled state and generations. No CSV or
PDF jobs are created, and no existing generic scanner, CSV/PDF verifier,
processor or engineer worker credentials are supplied to genuine XLSX
raw/verifier/monitor containers (necessary baseline setup and dedicated
guest/staff denial probes are separate). No existing worker executes real
jobs in this stand. Reject unknown seals, arbitrary fixtures and generation
rollback/deletion/re-insertion. No source body or storage key in diagnostic
or artifact output. No user-facing route added.

## 3. New isolated data/evidence model

Create separate `m46.xlsx_dry_*` objects; names and shape are part of this
approved contract, no changes to any PDF/CSV receipt:

- `installation`: immutable single owner-installed marker with unique run
  UUID and exact mode enum GENUINE or CONTROLLED, canonical profile and
  schema version. No runtime principal, environment flag or caller may
  change, replace, add or delete it. Owner-only disposable installation
  creates it once. All bindings, challenges, evidence and receipts bind
  this run and mode; runtime startup verifies the marker with its scoped
  no-argument wrapper against expected mode/run, as does independent host
  readback. A mode mismatch or absent marker refuses every action.
- `corpus`: exact three fixture IDs, SHA/size, member/occurrence/literal
  counts, exact manifest/projection/inventory digests; initially disabled,
  monotonic generation, immutable fixture identities. Existing negative
  corpus tuple and generation are independently bound, as in PDF.
- `expected_member`: exact recipe/order, ZIP physical local/member/packed
  range, size and digest, exact decoded path/size/hash linked to the sealed
  archive; all 20 members, independently derived from source recipe.
- `expected_occurrence`: exact 96 rows; for each recipe preserve the whole
  ABI: ordinal, sheetId/path/cell, kind, worksheetMemberIndex/SHA and source
  cellStart/End + tokenStart/End, literalMemberIndex/path/SHA with literal
  Start/End/size/SHA. Physical half-open byte ranges, including shared
  index and actual shared-table text. Unique (fixture, ordinal); unique
  worksheet cell position within fixture; literal ranges may legitimately
  repeat. No raw text or source bodies in these tables.
- `health`: one independently monitored ready epoch, instance,
  `ClamAV 1.4.7` engine, version/date/fingerprint, real probe times, observed
  at DB time. Monitor gap, instance/epoch/version change, stale or failed
  resource observation revokes readiness; generation never rolls backward.
- `claim_binding`: immutable exact inquiry/document/upload-intent/job and
  current version + 32-byte lease digest + source SHA/size/MIME + fixture +
  both corpus generations + health epoch and complete scanner identity +
  DB claimed/expiry timestamps + exact claim request UUID + immutable run
  UUID/mode. Match storage identity and intent to the actual job and
  document under locks, not to caller-supplied values.
- `challenge`: immutable, exactly one verifier challenge per binding,
  canonical ASCII DB-authored snapshot + digest and DB snapshot time;
  maximum 4 KiB, no secret or source identifier usable outside this lease.
- `raw_evidence`: exact original-only stream observation, verified private
  source SHA/size/COMPLETE, matcher identity, observed raw reply and exact
  allowlisted signature when applicable, independent before/after scanner
  attestation, start/end/probe times, producer identity and body digest;
  maximum canonical body 8 KiB.
- `verifier_evidence`: full source-bound numbered session and scanner
  observations, immutable challenge/snapshot hash and lease binding,
  manifest/projection/occurrence digests, exact member and occurrence
  inventories, original observation, calibration identity and terminal
  VERSION/EOF, timing and producer. Maximum canonical body 96 KiB.
- `receipt`: immutable one per completed (job,version), foreign keys to both
  evidence rows and claim; body digest and receipt hash; source identity,
  fixture, old/completed/current version, both generations, monitor epoch,
  installation run UUID/mode and claim/close request UUIDs, scanner identity,
  source/manifest/projection/occurrence and evidence digests, per-stream
  observation result, explicit component outcome.
  Store no raw content; never expose through public API. The receipt is
  historical evidence, not a credential and not an admission input.

Verify canonical JSON text and exact shape/keys/types, bounded parser depth
(at most 16), size, arrays/counts and integer range (no floats, coercion,
boolean-as-number, duplicate keys, unknown fields, unsafe integers or
trailing bytes). SQL compares every ordered member and occurrence metadata
against the independent seeded inventory, all observed stream IDs and
approved outcomes, then recomputes canonical evidence-body, occurrence
inventory and receipt digests from the strictly bound metadata. The
existing manifest and projection digests also cover raw lexical values:
SQL compares them to independently regenerated pinned source-oracle
digests, validated at seed time and independently against both parser
models and in host readback. SQL does not attempt to reconstruct those
raw-text-bearing manifests or projections; no raw strings enter the DB.
In particular, hash agreement without source offsets/position/stream
identity is insufficient. Repeated equal/shared text does not collapse
physical source positions. Seed/check oracle separately from both runtime
models; pin source inventory digests in test vectors. All new historical
tables must deny update/delete/truncate except the explicit monotonic corpus
enable/disable and monitor state changes.

## 4. Genuine execution and timing

Require `APP_ENV=development`, `NODE_ENV=test`, `M46_ISOLATED_SCAN=v1`,
`M46_XLSX_DB_DRY=synthetic-observation-only`; a separate controlled mode
requires `M46_XLSX_DB_CONTRACT_TEST=controlled-db-only` and its own fresh
DB, no genuine scanner/evidence. These environment values are necessary,
not sufficient: before any work each raw/verifier/monitor startup checks
the immutable DB installation mode/run and its own exact role; no runtime
flag or command can promote a CONTROLLED database to GENUINE. Host
and independent readback require exact mode/run as well. Dedicated
roles/credentials/DSNs bound to fixed local test hosts/database, no owner
credentials in runtime adapters, no ambient PG* routing or proxy configuration.

1. Real guest create → intent with exact XLSX MIME, `.xlsx` filename,
   declared size and expected SHA → upload through ordinary HTTP → exact
   quarantine. Resolve their actual private source/job in the isolated
   owner's readback, not by inserting fake source rows in the genuine run.
   Process only one active synthetic job at a time. The old global
   `public.inquiry_scan_claim` may mutate an exhausted or invalid job to
   STOPPED and append audit before returning **zero rows**. Inside the
   wrapper's transaction read the claim and immediately require FOUND
   (exactly one result) and the expected document/job identity, as in
   `m46.pdf_dry_claim` in isolated 06. EMPTY, mismatch or any unexpected
   result must RAISE; never return a normal empty/no-op value or catch
   that failure as success. The error must roll back legacy status,
   version, lease fields, source changes and every audit side effect,
   including unrelated exhausted/invalid jobs. The wrapper validates
   intent CONSUMED, exact declared/observed MIME, size, hash, file
   extension, storage link, source/job IDs, source state QUARANTINED and
   no prior grant. Genuine requires the initial fresh quarantine and
   exactly one claim/attempt. An already SCAN_ERROR document is refused
   by this new claim wrapper, including in controlled mode (the legacy
   state-change audit would otherwise be absent); no claim/recovery loop
   and no stale or reused synthetic original.
2. Dedicated monitor polls every second, real scanner PING/VERSION and
   resource probes on fixed private network, independently records real
   epoch. Require pinned engine, fresh authentic signatures age 0–86400 s,
   ready DB heartbeat age strictly less than 10 seconds before claim/
   snapshot/record/close plus actual resource probe age 0–5000 ms, no
   future timestamps, strict monotonic probe time and explicit ready=true,
   oom=0, oomKill=0, scratchAvailableBytes 384–512 MiB on the scanner.
   Verify these exact bounds and closed probe shape as in
   `apps/api/src/scan-worker/m46-runtime.ts` and
   `services/m46-pdf-profile/pdf_text_one/observation.py` / isolated SQL 06;
   late or changed readings refuse. Scanner scratch is distinct from the
   parser/evaluator's <=64 MiB scratch. Require both the probe and DB
   heartbeat fences, not one as a proxy for the other. Reject stale or
   replayed heartbeat; failure invalidates epoch and cannot be repaired
   by replaying old snapshots.
3. Dedicated raw worker obtains one existing **240-second** lease through
   the wrapper, using a local random secret (database stores only SHA-256).
   The private source stream must return exact byte size/identity, actual
   bytes equal to the exact sealed original, explicit COMPLETE trailer and
   EOF; independently validate, then really scan the source once. The existing
   lease stream authorizes the read under its own legacy checks at acquisition;
   it is not evidence that the new corpus/monitor/fence remains current after
   the read or after revocation. Independently revalidate those current facts
   at every DB evidence write and at close; an in-flight read cannot provide a
   processing or finalization capability. This additional original-only
   attestation follows the PDF DB-dry precedent.
   Compare the raw role's exact observation to the independent verifier's
   original observation. The existing generic TS classifier loses the
   signature name; do not widen it or rely on its DETECTION enum for the
   control. A dedicated isolated adapter must preserve only the two
   previously reviewed calibration signatures; unknown/unclassified,
   incomplete and mismatched observations refuse the dry evidence.
4. Dedicated independent verifier reads exactly its own current DB
   challenge and observes the same sealed source independently regenerated
   from the approved immutable recipe. It has no raw worker input,
   private source stream access, original mount, storage key, lease
   secret or monitor credential. The raw role's actual stored bytes have
   already been compared to that exact recipe. Trusted DB-connected
   verifier parent sets/validates PR_SET_DUMPABLE=0, rejects ambient
   libpq config, passes only the canonical bound snapshot to the fixed
   credentialless observer, with closed extra FDs and bounded output.
   Observer runs both pinned independent parser models and the independent
   oracle, then the original/all-member/all-occurrence literal sequence
   in one numbered session, fresh equal before/after scanner version and
   resource instance, strict EOF. Inner parser sandboxes deny file/network/
   process access; the trusted observer alone may use fixed local scanner.
   Its sibling DB-owned transport is **not** standalone `_document` or
   `_probe` (which hardcode same-namespace 127.0.0.1:3310/3311 and start
   a fresh 180-second timer). For this separate DB topology, each trusted
   raw/verifier/monitor transport resolves only fixed private DNS name
   `m46-clamd` to exactly one RFC1918 IPv4 on the verified scan network;
   reject absence, multiple results, IPv6/public/loopback/changed identity
   or any DNS/configuration mismatch. Pin that exact resolved address for
   socket/probe operations on fixed ports 3310/3311 for each observation
   and verify owned scanner network identity plus same measured instance
   and epoch. No redirects, caller endpoints, native_port argument,
   ambient proxy or monkeypatch of the standalone observer. The sibling
   receives the absolute job-bound external deadline from the trusted DB
   parent/challenge, maps once to a monotonic stop before acquisition,
   and passes it unchanged through every child/inventory/scan/probe/EOF;
   never starts a new 180-second allowance. The original component
   transport and its standalone gates stay unchanged.
5. The single absolute stop for the entire job is the earlier of
   `claimed_at + 180 seconds` and `lease_expires_at - 60 seconds`, strict
   inequality including acquisition, both role scans, inventory, proof
   persistence, close and independently observed committed readback.
   Independent process-local timers are derived from that DB deadline,
   not renewed per process or stream. Monitor, snapshots, roles, DB
   arguments and observed clocks are checked under locks and again after
   lock waits and every relevant insert. The new XLSX dry wrapper calls use
   trusted
   autocommit, one wrapper call per transaction; enforce bounded server
   and client settings (lock timeout <=1.5 s, statement timeout <=3.5 s,
   transaction timeout <=5 s, idle-in-transaction timeout <=1 s, client
   socket/query/connect timeouts bounded by the remaining deadline).
   The unchanged legacy private HTTP lease reader retains its existing
   5 s statement and 7.5 s transaction limits; its complete read remains
   inside the same absolute job deadline. Do not change the legacy reader.
   Reserve the time needed for commit and independent committed readback;
   refusal/timeout/cancel or ambiguous completion never meets the genuine
   evidence gate. A last locked clock check is not a guarantee of
   immediate COMMIT; see section 5. No late close is accepted as evidence
   and no old-evidence reuse is allowed.
   Parser AS 512 MiB, total 20 CPU seconds/30 wall seconds for both
   models, total scratch <=64 MiB; networked evaluator has 512 MiB,
   one CPU, no writable root, no capabilities, no writable shared IPC,
   bounded processes/FDs, no egress. Separate signed-definition updater
   alone may reach official signature service, with no fixture/data
   access and no other network shared with the evaluators.

The verifier's per-document observation uses the accepted component
numbering unchanged: PING 1, VERSION 2, original 3, physical members
starting 4, every occurrence afterward; ordinary terminal VERSION 42/43,
control E20 stream 42, separately numbered bare calibration 43, terminal
VERSION 44. For each of the three workbooks, all original/member/occurrence
rows are retained; all three must remain in the same authenticated
scanner instance/signature/monitor epoch in the genuine run.
Normal fixtures require NO_DETECTION everywhere. For av-control require
actual mapped E20 DETECTION and the separate matching calibration; only
the original and the known control worksheet may also report the exact
same reviewed signature. Original/member miss is not converted into a
hit. All other replies, including a bare-only hit, stale or changed epoch,
missing or extra result, disagreement or late close, refuse qualification.

## 5. Atomic dry close and fail-closed semantics

Close is not a request for a verdict or permission. Neither role supplies
a finalization state. The wrapper reads both separate immutable evidence
rows for the same current binding and exact challenge and the independent
monitor health row, with a fresh monitor post-probe strictly after both
worker post-probes. It verifies source/job/intent equality, active version,
lease hash, corpus generations, health epoch, timestamps and every
required observation, rejects missing/extra/repeated, mismatched,
late or revoked data and rechecks under locks. Only after passing does it
call the unchanged legacy finalizer with **fixed**
`SCAN_ERROR / ENCRYPTED_OR_UNSCANNABLE`, `STOPPED`, version increment by
one and cleared lease, then insert the receipt atomically. Apply this same
terminal negative processing state even for the ordinary no-detection
fixtures; record the actual mapped control refusal separately in the
receipt, never describe SCAN_ERROR as proof of detection. No generic
CLEAN fallback, no caller-supplied state, no positive old/new profile proof.
Require exact legacy audit rows for this one genuine attempt: exactly one
`inquiry.document.scan_job_control_changed` / SUCCESS /
`SCAN_ATTEMPT_CLAIMED` on the bound job, claim request UUID and claimed
version; exactly one `inquiry.document.scan_state_changed` / FAILURE /
`INTERNAL_ERROR` on the bound source document, close request UUID,
previousState=QUARANTINED, state=SCAN_ERROR and resulting version.
The job's actual failure_code is ENCRYPTED_OR_UNSCANNABLE; this maps to
INTERNAL_ERROR in the existing isolated 01 legacy audit, not a detection
reason. The source-state audit is emitted only on a real transition
(01-local-scanner.sql:662–672). Do not manufacture a duplicate audit for an
already SCAN_ERROR source; that starting condition is rejected, with no
new claim or transition/audit in the controlled negative test.
Re-read exact job/source/audit/receipt and current monitor/clock under the
same transaction after any lock, insert, audit or index wait. If a checked
condition fails inside SQL, RAISE and roll back the entire close transaction;
previous incomplete evidence may remain historical, with no completed
receipt, authority, grant or extraction input. The last lock-protected SQL
clock check is the last in-transaction fence, **not** a proof of when the
client or server commits. The trusted genuine runner must use the single-call
autocommit transaction above, enforce its server/client/remaining budgets,
and have a separate host owner connection observe the exact committed
STOPPED/SCAN_ERROR job, receipt and audit strictly before the original
deadline; a still-uncommitted, ambiguous, late or unobservable completion is
NOT_QUALIFIED, never a genuine proof. Do not claim a SQL function can prevent
a delayed external/client COMMIT after its final check. If a transaction
with a historical negative receipt nonetheless commits late, preserve its
denied state, record it as unqualified and reject the aggregate; do not
promote or interpret that receipt as authority. Replay/duplicate close and
record are refusals, not idempotent successes; do not retry an uncertain
commit or with a different lease/version. Expired/failed jobs stay denied
and can be cleaned only by the owned disposable harness.

Receipt schema marker `m46-xlsx-literal-db-dry-receipt-v1`, profile
`XLSX-TEXT-1-LITERAL-1`, authority `NONE`, `positiveAdmission=false`,
`databaseProof=true` applies **only to a complete DB dry evidence receipt**
(it says the historical binding was checked, never that a workbook can
be admitted). Distinguish `OBSERVED_NO_DETECTION_DRY_ONLY` for the two
ordinary receipts and `REFUSED_LITERAL_DETECTION_DRY_ONLY` for the control
receipt; preserve actual signatures and stream IDs. If any of the three
fails, no aggregate success. The receipt always identifies the immutable
installation run UUID and GENUINE/CONTROLLED mode; a CONTROLLED receipt
is explicitly non-genuine with `genuineScannerEvidence=false` and may
not be counted, translated or relabelled through environment flags as
genuine evidence. Genuine uses `genuineScannerEvidence=true` only after
the required actual observations, with independent timely committed
readback mandatory for certification. Partial, controlled or failed
evidence never has the genuine success marker. Required aggregate:
`PASS_SEALED_XLSX_LITERAL_DB_DRY_NO_AUTHORITY`, only after genuine three
receipts and independent source/ACL/no-positive readback and cleanup
CONFIRMED. Bare-only or other control miss: NOT_QUALIFIED; not a successful
dry trial. Any partial failure remains NOT_QUALIFIED.

## 6. Implementation separation, verification and hosted gates

- Isolated SQL file only as above, new wrappers `m46-xlsx-dry{,-raw,-monitor}.ts`
  and exact-source adapter in `apps/api/src/scan-worker/`; no shared DTO,
  generic scanner, existing authorization, product runtime or API change.
  New `apps/api/test/m46-xlsx-dry.test.ts` unit suite.
- Dedicated `services/m46-xlsx-evaluation/db_verify/` sibling with bounded
  `parent.py`, `observer_child.py`, strict evidence codec/oracle, pinned
  Dockerfile, networkless tests and separate `contract_probe.py`; keep
  standalone XLSX observer tests and the prior whole-member experiment
  intact. Add no new profile entry or API route.
- New `scripts/m46-xlsx-db-{init.mjs,http.mjs,fixtures.py,owned-run.py,ledger-check.py}`
  and corresponding host policy tests, and distinct
  `infra/compose/compose.m46-xlsx-db-{dry,control}.yaml`. Use existing
  reviewed exact resource-ownership/cleanup primitives. Real mode has
  separate DB, cache, source-stream and scan internal networks; monitor
  on DB/scan only, raw on DB/scan/stream, verifier on DB/scan only, and the
  signature updater has egress alone with a signature-only bind. No
  published ports, external connections carrying documents, production
  volumes, uncontrolled mounts or reused credentials. Pin all images,
  including exact derived base ID, platform, toolchain/wheels, signature
  freshness, resource/configuration and network membership. Readback checks
  immutable stored rows, no profile proof/grant/admission/extraction or
  download. Cleanup after genuine and controlled trials is separately
  required using exact owned IDs on the same daemon; never adopt/delete
  unknown resources. Retain bounded source/role/receipt/stream digests and
  run identities only; raw originals/cell strings, secrets, storage keys,
  unbounded logs and temporary volumes never become artifacts.
- Networkless local tests with actual pinned CPython 3.12.16/Expat 2.9.0,
  libdeflate and complete source-position revalidation. Native controlled
  PostgreSQL 18.6 tests actual distinct login ACL+, constraints and
  rollback; separate controlled Docker job may synthesize DB rows to
  test the contract only, never produce evidence for genuine mode.
- Controlled negative matrix (all must reject without partial close or
  authority): wrong/extra/missing seal, source storage/intent/MIME/hash/
  size or COMPLETE mismatch; unrelated job despite global claim; EMPTY
  global claim after unrelated STOPPED/audit with exact rollback readback;
  wrong preinstalled baseline corpus, extra/active unexpected fixture;
  already SCAN_ERROR input with zero new claim/transition audit, wrong
  genuine audit reason/request/source/version, absent/duplicated audit;
  immutable mode/run mismatch, GENUINE environment on controlled database
  and controlled receipt substituted for genuine; stale resource probe,
  false ready, oom/oomKill, insufficient/excess scanner scratch (separate
  from parser scratch), future timestamp or expired DB heartbeat;
  wrong/empty/multiple/public DNS resolution, unexpected network/endpoint
  or fresh per-observer timer; wrong/future/stale version, lease hash,
  repeated challenge/evidence/
  close, revoked corpus and re-enable/new generation, health stale/replay/
  epoch/instance/signature swap, stale evidence after recovery, mismatch
  of raw and verifier, swapped same-value positions or shared index,
  reordered/missing/duplicate member/occurrence or IDs, mapped E20 miss
  even if calibration hit, unexpected signature/detection, malformed
  canonical evidence, cap/timeout/cancel at deadline equality, post-lock
  or post-insert expiry, revocation after legacy read/COMPLETE, stale
  monitor post-probe, delayed/ambiguous commit or missing timely independent
  committed readback, rollback after close/audit/receipt fault,
  cross-role/SET ROLE/owner/table/PUBLIC denials,
  guessed storage path or lease/read denied, all old generic CLEAN, pin,
  access, processing/grant/extraction/download paths denied. Staff/guest
  download must specifically return safe 401/403/404 with no original
  content, not merely any non-200. Test exact no-permit state in ordinary
  and controlled mode, including independent observed legacy CSV/PDF
  regressions and absence of existing unintended role/schema changes.
- Add independent exact-SHA FULL jobs `m46-xlsx-db-dry` (genuine)
  and `m46-xlsx-db-controlled` (fresh separate DB), policy tests for
  both, exact known resource inventory and strict mode-specific ledger
  decoder, trust only fresh bounded host-produced ledger (maximum 512 KiB,
  no symlink or ambiguous records, no arbitrary path). Report canonical
  receipt and source/inventory digests, counts (3/20/96), E20 vs bare
  stream IDs/replies, terminal versions, scanner epoch, actual role/ACL
  gates, resource IDs and cleanup status. Both jobs mandatory success at
  the existing exact-candidate merge gate, no `continue-on-error`, no
  substitution by networkless/controlled checks. Require independent
  security/DB review, FAST+FULL exact PR and independent post-main FULL
  evidence before stating successful DB-bound dry delivery. Earlier
  standalone m46-xlsx-dry/literal and CSV/PDF gates remain mandatory.

## 7. What remains blocked after a successful dry delivery

Even three genuine historical receipts with clean resource teardown do not
qualify production, enable real files, make the negative control safe,
activate a scanner provider, authorize positive XLSX processing, or close
E2E-07. A **separate explicit owner-approved positive scan-only contract**
would have to bind only the two ordinary exact fixture seals, with separate
roles, immutable positive receipt, atomic positive close and currentness/
revocation checks, and prove that the control/other documents remain
negative. It must not promote, consume or translate these dry receipts
into authority. Subsequent separate extraction/admission, provenance and
current catalog matching, reversible aggregation, staff browser/history,
recovery, business/legal and production gates are not part of this contract.
