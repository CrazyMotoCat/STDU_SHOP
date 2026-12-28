# M4.1 — R1-010 continuation checkpoint

TASK: R1-010-M4
STATUS: IN_PROGRESS (paused for handoff at owner request)
CHECKPOINT_STATUS: SAFE_FOR_RESUME (focused local checks; not merged or accepted)
PHASE: M4.1 — private scan stream cancellation regression
UPDATED_AT: 2026-12-28
BRANCH: m4/autonomous
BASE_MAIN: 1d415540b278456601f09220ff205f6528b0c0d0
LAST_SAFE_COMMIT: checkpoint commit containing this file (parent f7554e242a1e6d68170edbdd8cd79286d0ca31b4)
DELIVERY_MODE: AUTO_MERGE only under AGENTS.md; T3/security independent review required

## COMPLETED

- Reproduced an actual regression: after disconnect while storage open is outstanding, the late stream is consumed (`reads=1` instead of `0`) and the storage adapter receives no abort signal. The new loopback test failed on the pre-fix code.
- Race pending storage open with the request abort, dispose late stream before consumption, propagate signal into same-handle storage checks and pipeline; check abort again before emitting a response. Preserve existing lease authorization, byte/hash verification, synthetic-only SEC-API-02, L0 denial and all existing contracts.
- Added real loopback transport regression with fake DB/storage, plus storage exact SHA/size, pre-aborted and mid-stream cancel checks. Tests use synthetic bytes only.
- Independent read-only security review: PASS, no BLOCKER/HIGH/MEDIUM; reviewer independently ran 29 focused tests, three frozen checkers and diff check. LOW: add bounds to awaited test events and ensure client destruction in `finally` so unexpected transport regressions cannot leave a listener until worker teardown.

## VERIFIED

- `pnpm exec vitest run apps/api/test/inquiry-scan-stream.test.ts apps/api/test/private-file-storage.inquiry.test.ts apps/api/test/sec-api-02.test.ts apps/api/test/sec-api-03.test.ts apps/api/test/inquiry-upload-meter.test.ts`: PASS 29/29.
- `pnpm --filter @stdu/api typecheck`: PASS (Prisma generated and TypeScript check).
- `pnpm exec eslint apps/api/src/inquiries/response-lifecycle.ts apps/api/src/inquiries/scan-stream.server.ts apps/api/src/storage/private-file-storage.ts apps/api/test/inquiry-scan-stream.test.ts apps/api/test/private-file-storage.inquiry.test.ts --max-warnings 0`: PASS.
- `node docs/contracts/check-R1-010.mjs`; `node --test docs/contracts/check-R1-010.test.mjs`: PASS 33/33. `node docs/contracts/check-R1-010D.mjs`; `node --test docs/contracts/check-R1-010D.test.mjs`: PASS 7/7. `node docs/contracts/check-R1-010D-sec-api-02.mjs`: PASS.
- `pnpm exec vitest run`: PASS 437, skipped 189; 45 passed files, 12 skipped files. No claim for skipped runtime scenarios. `git diff --check`: PASS.
- Node 24.24.0 (not pinned 24.19.0), pnpm 11.25.0. Docker unavailable; DOCKER_RESOURCES: NOT_USED. No fresh PostgreSQL/Redis runtime, external scanner or exact-HEAD CI on these changes; no production action.

## FILES_CHANGED

- `apps/api/src/inquiries/response-lifecycle.ts`: abort-aware open and late disposal helper.
- `apps/api/src/inquiries/scan-stream.server.ts`: use helper and propagate cancellation.
- `apps/api/src/storage/private-file-storage.ts`: abort guards and pipeline signal.
- `apps/api/test/inquiry-scan-stream.test.ts`: loopback race regression.
- `apps/api/test/private-file-storage.inquiry.test.ts`: descriptor/cancellation/original immutability tests.

## PENDING / BOUNDARIES

- No PR or merge yet; active branch only. Before PR, resolve LOW test cleanup note, refresh main and open PRs #95/#96, rerun affected checks and review final diff. Then normal protected PR, exact-HEAD CI and merge only after every required gate passes. No force or bypass.
- R1-011 extraction-admission contract and positive processing path are not implemented. Existing FROZEN rules require real configured scanner CLEAN for the exact original plus independently approved processing path. SEC-API-02 mock negative result maps to SCAN_ERROR, not CLEAN. No real data, file-release eligibility, grants, production activation or migration. An offline synthetic fixture extractor can be planned without opening original bytes, subject to R1 scope. Never equate this local fix with full R1-010 acceptance.
- PR #95 supplier ingestion and #96 staff workspace open at last check; refresh state before touching overlap. Main FULL CI run 52270059316 was in progress at last inspection.

## NEXT_ACTION

Re-fetch origin/main and m4/autonomous; inspect checkpoint commit, satisfy the LOW test cleanup note (bounded awaited events, client destroy in finally), rerun focused checks and independent review as needed, then publish the single M4.1 PR for the completed cancellation slice and verify exact-HEAD CI. Continue the large M4 milestones only after integration; no new parallel branches or drafts.

## DO_NOT_REPEAT

Do not re-create M4 branch, redo baseline reconnaissance or reimplement the reproduced cancellation fix. Use the actual graph only as navigation, verify current source. No unrelated edits or production operations.
