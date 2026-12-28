# M4.1 — R1-010 continuation checkpoint

TASK: R1-010-M4
STATUS: IN_PROGRESS (cancellation slice locally verified; not yet integrated)
CHECKPOINT_STATUS: SAFE_FOR_RESUME
PHASE: M4.1 — private scan stream cancellation regression
UPDATED_AT: 2026-12-28
BRANCH: m4/autonomous
BASE_MAIN: 8ce6487f1232ce251e4556562848d6a6bf19d6b8 (includes PR #96)
PREVIOUS_CHECKPOINT: 0c5787700d6d8813886dfda9b3f50d223192ffa1
LAST_SAFE_COMMIT: candidate containing this checkpoint, based on the normal main integration 3eca953761a83fe12f252c9991d251e7a7670887
DELIVERY_MODE: AUTO_MERGE only under AGENTS.md; T3/security independent review and required CI

## COMPLETED

- The previous checkpoint fixed a confirmed late storage-open race: request cancellation reaches storage, and a late stream is disposed before its contents are consumed. Lease checks, byte/hash verification, synthetic-only SEC-API-02, L0 denial and FROZEN contracts are unchanged.
- Continued on the same branch; integrated main `8ce6487f` normally without conflicts or rewriting history. No extra branch or draft PR.
- Closed the independent review's LOW test reliability finding. The two event waits in the loopback test have named 1.5-second deadlines with timer cleanup; the client is destroyed in `finally`, the deferred open is released, the synthetic stream is destroyed, the server is shut down, and environment restoration is protected by a nested `finally`. Server startup is still awaited, not raced against an orphanable timeout.
- Used the dependency graph (4,877 nodes / 14,649 links) to identify scan-server relationships to response lifecycle, private storage, the synthetic profile and database. Confirmed imports/calls in current sources. The graph predates the new loopback test; no graph files were added.
- Prior checkpoint had independent read-only security review plus 29 focused tests. Fresh independent **source review**: GO, LOW closed, no BLOCKER/HIGH/MEDIUM. Fresh independent test execution was unavailable in the read-only checkout (Vite cache write: EROFS); the execution evidence below is from the implementation checkout, not from that reviewer.

## VERIFIED on the current candidate

- `pnpm install --frozen-lockfile`; `pnpm toolchain:check`: PASS on pinned Node 24.19.0, pnpm 11.25.0, Python 3.14.3 and uv 0.13.3. No lockfile change.
- `pnpm exec vitest run apps/api/test/inquiry-scan-stream.test.ts apps/api/test/private-file-storage.inquiry.test.ts apps/api/test/sec-api-02.test.ts apps/api/test/sec-api-03.test.ts apps/api/test/inquiry-upload-meter.test.ts`: PASS 29/29, including real loopback transport with synthetic DB/storage. In two separate disposable **test-harness-only** variants, deliberately withholding each internal test notification produced its own expected timeout and cleanup assertions confirmed destroyed client/fixture stream, closed listener and restored environment. These intentionally failing variants are not committed and are not extra product test passes.
- `pnpm exec vitest run`: 443 passed, 189 skipped; 46 passed files, 12 skipped files. No claim for skipped runtime cases.
- `pnpm --filter @stdu/api typecheck`: PASS (Prisma generation + TypeScript for source and tests). `pnpm exec eslint <five TS paths below> --max-warnings 0` and `pnpm exec prettier --check <same five paths>`: PASS.
- `node docs/contracts/check-R1-010.mjs`; `node --test docs/contracts/check-R1-010.test.mjs`: PASS (33/33). `node docs/contracts/check-R1-010D.mjs`; `node --test docs/contracts/check-R1-010D.test.mjs`: PASS (7/7). `node docs/contracts/check-R1-010D-sec-api-02.mjs`: PASS.
- `pnpm inquiry:contract:check` could not start the tsx CLI's temporary IPC socket (`EPERM`). The same exporter ran without IPC from `apps/api`: `node --env-file=../../.env.local --import tsx scripts/export-inquiry-openapi.ts`. From the root, `node scripts/validate-openapi.mjs docs/contracts/R1-010-inquiries.openapi.json .local/contracts/generated-inquiry.openapi.json` and `node scripts/inquiry-openapi-contract.mjs docs/contracts/R1-010-inquiries.openapi.json .local/contracts/generated-inquiry.openapi.json`: both PASS, all 15 operations match FROZEN including L0. Only generated local development settings used.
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

Publish the single ordinary M4.1 PR for this verified cancellation slice and follow its exact HEAD / merge-candidate checks through normal protected integration and post-merge verification.

## DO_NOT_REPEAT

Do not recreate the branch, redo the initial baseline, reimplement the cancellation fix or redo the closed LOW. Open no parallel M4 delivery branch or draft. Resume remaining milestones only after verified integration of this slice.
