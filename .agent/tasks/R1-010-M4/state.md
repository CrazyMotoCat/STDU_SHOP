# M4.1 — R1-010 continuation checkpoint

TASK: R1-010-M4
STATUS: IN_PROGRESS (cancellation slice integrated; next deny-only reference slice locally verified; no actual extraction activation)
CHECKPOINT_STATUS: SAFE_FOR_RESUME
PHASE: M4.1 — extraction-admission reference and explicit activation boundary
UPDATED_AT: 2026-12-28
BRANCH: m4/autonomous
BASE_MAIN: 0f514f25c55a53585429297d37f0fc3b8df4cd83
PREVIOUS_DELIVERED_HEAD: d8886d15bd5ec885ecd19186e04c8d0bbc66d1b9
LAST_SAFE_COMMIT: candidate containing this checkpoint, based on `0f514f25c55a53585429297d37f0fc3b8df4cd83` (PR #100)
DELIVERY_MODE: AUTO_MERGE for isolated proposed reference/tests only; REVIEW_REQUIRED for actual processing authorization, schema/API/permissions, new real scanner/infrastructure or production activation.

## COMPLETED AND INTEGRATED

- M4.1 cancellation regression delivered by [PR #99](https://github.com/CrazyMotoCat/STDU_SHOP/pull/99), merged main `7224dcb3d0bd6842573fabfd51fddb2af3a6aafc`. Required FAST CI `52282188682` SUCCESS, FULL + gate `52282188697` SUCCESS; post-integration main FULL + gate `52285029835` SUCCESS. The fix cancels pending exact private scan opens, destroys late streams before reads, propagates abort and preserves lease/hash/size verification, L0 denial and frozen contracts; the bounded transport regression and cleanup are delivered. Preserve prior evidence in the checkpoint at the delivered commit; do not redo that slice.
- The previously merged `m4/autonomous` remote ref was retained because deletion was unavailable; no force and no additional branch. Reused it with local fast-forward to main. Main advanced through #100 to `0f514f25`: only `.github/workflows/ci-full.yml` and `scripts/ci/coverage.node.mjs` changed, adding mandatory R1-006 FULL consistency coverage. Fast-forward preserved both exactly; no overlap or gate change by this task.

## CURRENT SAFE M4.1 REFERENCE

- REQ-04/SPEC-01–02 and decisions 27/62 require separation and preservation of source and extracted results. The FROZEN R1-010 attachment security policy (Trust boundary; Quarantine and download; Open security risks) requires a real configured scanner to mark the exact object CLEAN **and** an independently approved processing path. FROZEN R1-010 data model excludes R1-011 extraction; SEC-API-02 mock negative result remains SCAN_ERROR. Neither L0 nor real-positive authorization may be changed here.
- Added `docs/contracts/proposals/R1-011-extraction-admission-draft.1.md` (PROPOSED/not FROZEN) and its denial-only executable reference model. This model describes hypothetical facts for synthetic fixtures, never trusts client claims or verifies actual authorization. Separate snapshots cover the exact immutable original/inquiry identity, opaque object id/hash/size/MIME, real/current scanner evidence, independent policy version and current scope/actor/purpose/approval-bound authorization, strict expiry/revocation. Every possible outcome denies; complete hypothetical control returns PROCESSING_PATH_NOT_ACTIVATED. No byte reader, library/storage dependency, scanner, actual activation, permission, endpoint, schema, runtime wiring or real inputs.
- Added `scripts/r1-011-extraction-admission.model.test.mjs` to ordinary Vitest discovery, with independent field mutations for source/scan/authorization exact binding, missing/uncertain/mock scanner, non-CLEAN states, absent/unapproved/revoked/stale policy, expired/revoked/uncertain scope or authorization, malformed timestamps/metadata, complete hypothetical control, and forbidden byte-access probe. These are policy-reference tests only; no runtime claim.
- Reused the user's graph as navigation: inquiries service links to identity error helpers and private storage/test paths. The original graph was previously inspected locally (4,877 nodes / 14,649 links), and targeted graph JSON associations and current `inquiries.service.ts`, `scan-stream.server.ts`, `private-file-storage.ts`, Prisma `InquirySourceDocument`, and FROZEN policy were checked on resume. Graph does not contain this new proposal; no graph files or source bytes added to Git.
- Independent initial source review: GO with no BLOCKER/HIGH/MEDIUM; reviewer reported 32 independent pinned-Node cases PASS. LOW suggestions addressed in tests/docs: explicit missing/blank policy version, invalid/missing time on request/auth, and ceiling clarification. Final independent changed-test/doc recheck on current #100 base: GO, LOW addressed, evaluator unchanged. Exact-candidate CI must still precede integration.

## VERIFIED on the current local candidate

- Fresh `pnpm install --frozen-lockfile` with Node 24.19.0 and pnpm 11.25.0: PASS. No dependency or lockfile changes. `pnpm --filter @stdu/api db:generate`: PASS (Prisma 7.10.1). No product source changed in this slice.
- `pnpm exec vitest run scripts/r1-011-extraction-admission.model.test.mjs`: PASS 74/74. `pnpm exec vitest run`: PASS 517, skipped 192; 47 passed test files, 12 skipped. No claim for skipped runtime cases.
- `pnpm exec eslint docs/contracts/proposals/R1-011-extraction-admission-draft.1.mjs scripts/r1-011-extraction-admission.model.test.mjs --max-warnings 0`; `pnpm exec prettier --check` on the proposal model, proposal document and model test: PASS.
- `node docs/contracts/check-R1-010.mjs`; `node --test docs/contracts/check-R1-010.test.mjs`: PASS 33/33; `node docs/contracts/check-R1-010D.mjs`; `node --test docs/contracts/check-R1-010D.test.mjs`: PASS 7/7; `node docs/contracts/check-R1-010D-sec-api-02.mjs`: PASS. `node --test docs/contracts/check-R1-006-contract.test.mjs`: PASS 7/7 (new mandatory #100 gate). `node --test scripts/ci/*.node.mjs`: PASS 76/76. `git diff --check`: PASS. DOCKER_RESOURCES: NOT_USED; no Docker socket/CLI, PostgreSQL/Redis runtime, external scanner or real originals. None was needed for denial-only reference tests; runtime acceptance is not established by these checks.

## FILES_CHANGED

- `docs/contracts/proposals/R1-011-extraction-admission-draft.1.md` — proposed traceable security boundary, diagnostics and explicit blocked steps.
- `docs/contracts/proposals/R1-011-extraction-admission-draft.1.mjs` — pure synthetic denial model only.
- `scripts/r1-011-extraction-admission.model.test.mjs` — CI-discovered negative acceptance fixtures.
- `docs/plans/M4_ROADMAP.md` and this checkpoint — refreshed evidence and distinction between safe reference completion and blocked actual processing.

## PENDING / BOUNDARIES

- No PR for this current slice yet. Publish exactly one ordinary PR on the existing branch after the completed independent GO and verify required FAST, FULL, actual merge candidate and post-main checks; recheck current main and refs. No force or bypass. Previous PR #99 evidence is delivery of cancellation only, not current proposal CI.
- Actual positive processing remains REVIEW_REQUIRED / blocked on separately approved versioned schema/API/authorization/approval/lease and evidence provenance, an operational real configured scanner, safe exact-byte processing bounds, privacy and legal retention, independent runtime/ACL/TOCTOU and security verification. No real data, original release, new grants, scanner activation, migration or production. Existing L0 remains unconditional deny. The safe reference is not complete R1-010 or R1-011 acceptance.
- Approved SPEC-01/02 permit M4.2 offline synthetic fixture-only parser development, isolated from supplier/catalog import and the live inquiry/storage/scanner/admission path. Preserve structure and original values, warnings and exact source coordinates, strict resource limits; no OCR or fabricated rows. No real data, route, new DB state or positive access implied. M4.3/4/5 follow separately within approved scope.

## NEXT_ACTION

Publish the single ordinary PR for this locally verified denial-reference slice with the completed independent GO; follow its exact HEAD / merge-candidate and post-merge gates. Then proceed to the approved M4.2 offline synthetic extraction slice while maintaining the real-processing blocker.

## DO_NOT_REPEAT

Do not redo PR #99 cancellation and LOW, recreate branches or redo initial baseline. No parallel delivery branch or draft. Do not equate fixture booleans/green tests/PROPOSED model with an approved or enabled processing contract.
