# M4.1 — R1-010 continuation checkpoint

TASK: R1-010-M4
STATUS: IN_PROGRESS (PR #99 open; refreshed integration candidate locally verified, not merged)
CHECKPOINT_STATUS: SAFE_FOR_RESUME
PHASE: M4.1 — private scan stream cancellation regression
UPDATED_AT: 2026-12-28
BRANCH: m4/autonomous
BASE_MAIN: dbcab4320fa3d0d519893f2bfc4f121986428ec9 (includes PR #96, #98, #95 and #97)
PREVIOUS_CHECKPOINT: 0c5787700d6d8813886dfda9b3f50d223192ffa1
PRE_REFRESH_PR_HEAD: 6e41b948ba76b15a681de1c49c81860b6052f6cf
LAST_SAFE_COMMIT: candidate containing this refreshed checkpoint, with merged source tree 975f2e7410f11632444e6ac1c83801fe838ba74d before this checkpoint update
PR: #99 (ordinary PR; existing branch only)
DELIVERY_MODE: AUTO_MERGE only under AGENTS.md; T3/security independent review and required CI

## COMPLETED

- The previous checkpoint fixed a confirmed late storage-open race: request cancellation reaches storage, and a late stream is disposed before its contents are consumed. Lease checks, byte/hash verification, synthetic-only SEC-API-02, L0 denial and FROZEN contracts are unchanged.
- Continued on the same branch; integrated main `8ce6487f` normally without conflicts or rewriting history. No extra branch or draft PR.
- Closed the independent review's LOW test reliability finding. The two event waits in the loopback test have named 1.5-second deadlines with timer cleanup; the client is destroyed in `finally`, the deferred open is released, the synthetic stream is destroyed, the server is shut down, and environment restoration is protected by a nested `finally`. Server startup is still awaited, not raced against an orphanable timeout.
- Used the dependency graph (4,877 nodes / 14,649 links) to identify scan-server relationships to response lifecycle, private storage, the synthetic profile and database. Confirmed imports/calls in current sources. The graph predates the new loopback test; no graph files were added.
- Prior checkpoint had independent read-only security review plus 29 focused tests. Fresh independent **source review**: GO, LOW closed, no BLOCKER/HIGH/MEDIUM. Fresh independent test execution was unavailable in the read-only checkout (Vite cache write: EROFS); the execution evidence below is from the implementation checkout, not from that reviewer.

## REFRESH after main advancement

- Main advanced from `8ce6487f1232ce251e4556562848d6a6bf19d6b8` to `edbf39f3ad06a094dfb3808c603607717272e690` after PR #98 merged. Integrated normally with the prior PR HEAD `14dda9bbd8b3f87e70d7964adaf38dc896d2b29a`; no conflicts. Both remote refs were rechecked unchanged after the fresh local tests.
- PR #98 changed only `apps/api/src/inquiries/inquiries.service.ts` and `apps/api/test/r1-010b.inquiry.runtime.test.ts` (616 insertions, 42 deletions). No same-path merge conflict with the seven M4 files. Its new owned-upload compensation verifier calls `openInquiryQuarantineForScan` with the original three arguments, compatible with the M4 optional cancellation signal. Independent source integration review: GO; existing private owned-original verification and L0 denial remain intact. No additional product changes in this refresh.
- Previous PR #99 FAST result relates to its earlier HEAD/base; the previous FULL merge candidate is stale. No current hosted acceptance is claimed. Preserve current branch protections and exact-HEAD/merge-candidate requirements; refresh against any newer main before integration.

## SECOND REFRESH after PR #95

- Main advanced to `ebbdede6fed818448a1af7201237e4e61b089729` via M3 PR #95. Its only four changed paths are supplier journal checkpoint, mock-extraction contract documentation, supplier_ingestion.py and its Python tests. Normal merge with `787bae4f746200a6d3159406ee652e476da97a27` succeeded without conflicts; no JS, inquiry, Prisma, shared contracts, dependency or CI changes. Git diff checks confirmed all four #95 paths preserved exactly from main and all prior M4 code/test paths unchanged. Independent source integration review GO; no new product changes.
- Static FROZEN inquiry checks re-executed on this source candidate (Node 24.24.0): R1-010 checker and 33/33 test cases, R1-010D checker and 7/7 cases, SEC-API-02 checker all PASS; `git diff --check origin/main...HEAD` PASS.
- The prior inquiry local Vitest/typecheck/OpenAPI evidence below remains applicable to the byte-identical JS/tests/configs but was **not rerun** after this unrelated M3 Python-only base delta. Do not claim fresh runtime acceptance; new exact-candidate FAST/FULL and merge gate required.

## THIRD REFRESH after PR #97

- Main advanced to `dbcab4320fa3d0d519893f2bfc4f121986428ec9` after M3 PR #97. The only four changed paths are its checkpoint, M3 roadmap, supplier_backend.py, and supplier backend tests. Normal merge with `6e41b948ba76b15a681de1c49c81860b6052f6cf` succeeded. All M4 code/test, JS/packages, lock/config, inquiry contracts and CI/scripts are byte-identical to prior candidate; all four #97 paths preserved exactly from main. No additional product changes.
- `git diff --check origin/main...HEAD`, R1-010 checker and 33/33 tests, R1-010D checker and 7/7 tests, SEC-API-02 checker re-run locally: PASS (Node 24.24.0). Prior Vitest/typecheck/OpenAPI evidence applies to unchanged M4 implementation, was not re-run for unrelated Python-only base delta. Fresh hosted exact-candidate checks remain mandatory.

## VERIFIED on prior candidate tree 24c320224f954c781e2edf24ccd8c84e2b0f9e38

- `pnpm install --frozen-lockfile`; `pnpm toolchain:check`: PASS (fresh resumed checkout) on pinned Node 24.19.0, pnpm 11.25.0, Python 3.14.3 and uv 0.13.3. No lockfile change.
- `pnpm exec vitest run apps/api/test/inquiry-scan-stream.test.ts apps/api/test/private-file-storage.inquiry.test.ts apps/api/test/sec-api-02.test.ts apps/api/test/sec-api-03.test.ts apps/api/test/inquiry-upload-meter.test.ts`: PASS 29/29, including real loopback transport with synthetic DB/storage. On the previous candidate, in two separate disposable **test-harness-only** variants, deliberately withholding each internal test notification produced its own expected timeout and cleanup assertions confirmed destroyed client/fixture stream, closed listener and restored environment. These intentionally failing variants are not committed and are not extra product test passes.
- `pnpm exec vitest run`: 443 passed, 192 skipped; 46 passed files, 12 skipped files. No claim for skipped runtime cases, including three added by #98.
- `pnpm --filter @stdu/api typecheck`: PASS (Prisma generation + TypeScript for source and tests). `pnpm exec eslint <five M4 TS paths and two PR #98 paths above> --max-warnings 0` and `pnpm exec prettier --check <same seven TS paths>`: PASS.
- `node docs/contracts/check-R1-010.mjs`; `node --test docs/contracts/check-R1-010.test.mjs`: PASS (33/33). `node docs/contracts/check-R1-010D.mjs`; `node --test docs/contracts/check-R1-010D.test.mjs`: PASS (7/7). `node docs/contracts/check-R1-010D-sec-api-02.mjs`: PASS.
- The previous candidate's `pnpm inquiry:contract:check` could not start the tsx CLI's temporary IPC socket (`EPERM`). Re-ran the same exporter without IPC on the refreshed candidate from `apps/api`: `node --env-file=../../.env.local --import tsx scripts/export-inquiry-openapi.ts`. From the root, `node scripts/validate-openapi.mjs docs/contracts/R1-010-inquiries.openapi.json .local/contracts/generated-inquiry.openapi.json` and `node scripts/inquiry-openapi-contract.mjs docs/contracts/R1-010-inquiries.openapi.json .local/contracts/generated-inquiry.openapi.json`: both PASS, all 15 operations match FROZEN including L0. Only generated local development settings used.
- `git diff --check` and `git diff --check origin/main`: PASS. DOCKER_RESOURCES: NOT_USED. No local Docker CLI/socket or PostgreSQL/Redis runtime; no real scanner, real documents or production actions. Hosted exact-candidate verification is a separate remaining gate.

## FILES_CHANGED

- `apps/api/src/inquiries/response-lifecycle.ts`: abort-aware open and late disposal helper.
- `apps/api/src/inquiries/scan-stream.server.ts`: use helper and propagate cancellation.
- `apps/api/src/storage/private-file-storage.ts`: abort guards and pipeline signal.
- `apps/api/test/inquiry-scan-stream.test.ts`: bounded loopback regression and cleanup on failure.
- `apps/api/test/private-file-storage.inquiry.test.ts`: descriptor/cancellation/original immutability tests.
- `docs/plans/M4_ROADMAP.md` and this checkpoint: scope, delivery checks and handoff.

## PENDING / BOUNDARIES

- The cancellation slice is not yet merged. Recheck live base, parallel M2/M3 PRs, branch protection, exact HEAD and actual merge-candidate CI before integration. Earlier main or PR checks are not evidence for this change.
- R1-011 extraction-admission and a positive processing path have **not** been implemented. Existing FROZEN rules require real configured scanner CLEAN for the exact original plus independently approved processing eligibility. SEC-API-02 mock negative result maps to SCAN_ERROR, not CLEAN. No real data, original release, new grants, production activation or migration. Do not equate this slice with full R1-010 acceptance.

## NEXT_ACTION

Update the existing PR #99 with the verified refreshed candidate, then follow its current exact HEAD / merge-candidate checks through normal protected integration and post-merge verification.

## DO_NOT_REPEAT

Do not recreate the branch, redo the initial baseline, reimplement the cancellation fix or redo the closed LOW. Open no parallel M4 delivery branch or draft. Resume remaining milestones only after verified integration of this slice.
