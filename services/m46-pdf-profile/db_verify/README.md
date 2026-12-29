# M4.6 PDF-TEXT-1 DB-bound dry observation

This is a **separate, synthetic-only, default-disabled observation**. No
CLEAN, extraction/processing permit, staff access, original release, ordinary
migration, or production API is added. A dry receipt is historical evidence,
not a signature, credential, verdict, grant or extraction input. No arbitrary
PDF is accepted: the only two sealed generated recipes are the reviewed 967-byte
(two-page, two-stream) and 8351-byte (sixteen-page, thirty-two-stream) PDFs. The
separate component trial already covers actual ClamD and out-of-profile harmless
AV detection. An accepted structural-profile EICAR positive is not claimed.

## Isolated installation and operational boundary

Install `apps/api/prisma/m46-isolated/06-pdf-dry-proof.sql` **only** after
ordinary migrations and isolated 01–05 in a disposable `stdu_m46_isolated` DB,
with the same explicit reviewed-synthetic setting. It creates four NOLOGIN
roles but no login/password or default enablement. The isolated initializer
must arrange **distinct** login passwords and only these memberships:

- `stdu_m46_pdf_scan_test`: `stdu_m46_pdf_dry_raw`; additionally `GRANT
stdu_scan_worker TO stdu_m46_pdf_scan_test WITH INHERIT FALSE, SET FALSE`.
  Old MEMBER is needed by unchanged old claim/finalize's internal guard,
  but actual PG18 must show USAGE and SET false and deny direct old claim,
  finalize, pin, readiness and source-read SQL. Only the dedicated NOLOGIN
  owner can execute the old claim/finalizer via the new wrappers.
- `stdu_m46_pdf_verifier_test`: only `stdu_m46_pdf_dry_verifier`.
- `stdu_m46_pdf_monitor_test`: only `stdu_m46_pdf_dry_monitor`.

The disposable setup owner inserts exact fixture hashes/sizes into existing
`m46.fixture_corpus` with `profile='NEGATIVE-SCAN-1'`, enabled, and enables the
two seeded rows in `m46.pdf_dry_corpus`. This old negative corpus permits the
existing private scan lease reader, not CSV completeness or CLEAN. Both
corpus generations and monitor epoch are independently pinned; revocation,
health gap or instance change invalidates all prior claims, even on recovery.
The historical binding FK prevents deletion/reinsertion of the old negative
corpus identity from resetting a recorded generation; revoke via enabled state.
All dry principal table access is denied. No owner credential enters any
adapter. The existing CSV admissions, scanner and ordinary schema are not
modified.

All processes require `APP_ENV=development`, `NODE_ENV=test`,
`M46_ISOLATED_SCAN=v1`, `M46_PDF_DB_DRY=synthetic-observation-only` plus their
single exact role DSN. Do not mix controlled DB tests and real scanner evidence
in the same installation. Synthetic source creation for actual proof goes
through the **existing guest upload/quarantine** flow, never owner row injection.
Use one active synthetic job at a time; the existing global claim is rolled
back on any EMPTY or mismatched result (including unrelated exhausted-job
mutations). No borrowed or live application credentials, no PII, no external
scanner, and no externally exposed routes or ports.

## Dedicated processes and narrow contract

1. Start compiled `m46-pdf-dry-monitor.js` (no arguments) with
   `M46_PDF_MONITOR_DATABASE_URL`. Own DB + private scan networks only; real
   fixed pinned `m46-clamd:3310/3311`, with Go resource probe before/during/after
   actual pinned ClamD PING/VERSION. `m46.pdf_dry_note_health` returns one row
   `(accepted boolean, health_epoch bigint, observed_at timestamptz)`; no
   duplicate TTL refresh and invalid observations break the epoch. Poll once
   per second. No original, storage, staff or worker network/credential.
2. Start compiled `m46-pdf-dry-raw.js <document-uuid>` with
   `M46_PDF_RAW_DATABASE_URL`. Own DB + scan + private source-stream networks
   only. `m46.pdf_dry_claim(document, lease_hash, request)` returns one row:
   old eight claim columns, then `inquiry_id, fixture_id, negative_generation,
corpus_generation, health_epoch, scanner_instance, scanner_fingerprint,
claimed_ms`. The raw worker generates the lease secret locally; only its
   digest is stored. The existing real scanner and private stream enforce
   EOF, SHA256, size and COMPLETE trailer. The worker writes a bounded
   canonical ASCII `m46-pdf-raw-observation-v1` with actual raw reply, both
   scanner attestations, instance and probe times via
   `m46.pdf_dry_record_raw(text) -> boolean`. It cannot finalize generically.
3. Independently launch the pinned Python image extending the existing PDF
   profile image (`db_verify/Dockerfile`, `PDF_BASE` must be the exact owned
   digest-pinned built base, pinned linux/amd64 CPython and wheel hashes)
   as `python -B -m db_verify.parent <document-uuid>` with
   `M46_PDF_DB_VERIFIER_DATABASE_URL`. Own DB + scan networks only, no original
   mount, private stream access, raw worker or monitor credential. The parent
   reads `m46.pdf_dry_snapshot(document)` exactly once; one row
   `(snapshot_text text, negative_generation bigint, snapshot_sha256 bytea)`.
   The DB mints immutable canonical exact challenge bytes from the locked
   current claim and its real clock. Parent passes only those bytes to a
   fixed `-I -B` trusted child with sanitized environment and closed FDs.
   Parent refuses ambient `PG*` libpq configuration (including hostaddr,
   service, options and password-file inputs) before connection and verifies
   `PR_SET_DUMPABLE=0` to prevent same-UID `/proc` reads of its initial
   credential environment and FDs; the hosted container must have no
   `CAP_SYS_PTRACE`.
   The child independently regenerates the identical sealed fixture and
   uses both strict inventory parsers and actual fixed private ClamD
   `INSTREAM` original plus **every** decoded member, one session, same
   pre/post version and resource instance. Parent verifies complete bounded
   output, exit and candidate digest/snapshot; then
   `m46.pdf_dry_record_verifier(text, negative_generation) -> boolean` performs
   exact locked DB revalidation against the one canonical challenge, all
   expected member coordinates/hashes/order and trusted scanner/clock fences.
4. The raw worker attempts `m46.pdf_dry_close(job, version, lease_hash,
request) -> jsonb` within the single 240-second lease, **180 seconds work
   max** including close and 60 seconds reserve. A new monitor heartbeat
   strictly after both actual post-probes is mandatory. The DB checks facts
   after locks and after inserts, calls the unchanged old finalizer with only
   fixed `SCAN_ERROR / ENCRYPTED_OR_UNSCANNABLE`, verifies STOPPED and creates
   the immutable `m46-pdf-db-dry-receipt-v1` in the same transaction. The
   receipt binds lease digest via the immutable claim FK (the secret is never
   in the receipt) and contains authority NONE, both body digests, exact
   manifest digest, source/job/fixture/generation/instance, completion and
   receipt hash. Duplicate close and record are refused, not idempotent
   successes. Partial immutable observations may remain historical only;
   failure can never manufacture a receipt or capability.

The hosted integration must provide the pinned image and actual private
network isolation, nonroot, read-only, no capabilities, no-new-privileges,
512 MiB/20 CPU sec/30 wall parser limits, no shared writable IPC, aggregate
scratch at most 64 MiB, networked scanner deadline at most 180 sec, exact
unique resource ownership and cleanup. The trusted parent/transport has
network/DB capability, but its parser sandbox does not. No local or native
synthetic result is accepted as hosted scanner evidence. The owner-side
proof harness must independently check both fixture receipts, all 34 exact
member rows, no positive existing profile proof/qualification/grant, and
actual distinct login denies. No production enablement follows from this.

## Tests and evidence distinction

- Unit tests: `apps/api/test/m46-pdf-dry.test.ts` and
  `PYTHONPATH=services/m46-pdf-profile python -m unittest db_verify.test_private
verifier.test_evidence`. These are **pure** and do not claim scanner results.
- `python -m db_verify.contract_probe` is an explicit **controlled SQL-only**
  regression suite requiring additional
  `M46_PDF_DB_CONTRACT_TEST=controlled-db-only`, a **separate fresh** disposable
  database, the three distinct dry role DSNs, controlled owner DSN
  `M46_PDF_PROOF_OWNER_URL`, and exact existing test worker/verifier/processor
  and runtime role DSNs. It constructs synthetic DB rows and controlled
  candidate values solely to test the locked DB contract; it does not scan an
  actual original or provide genuine scanner evidence. Destroy its resources
  separately from the hosted genuine trial.
- Native PG18.6 controlled installation and ACL/rollback matrix have been
  exercised: exact ordinary migration SQL with migration metadata and exact
  isolated 01–06; no Docker container or real scanner DB proof is claimed by
  this isolated author run. Mandatory separate hosted end-to-end trial must
  exercise the actual existing guest storage, independent real monitor and
  raw/decoded scan paths, current DB close and exact cleanup, with no
  positive admission or staff download.
