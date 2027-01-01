# R1 task state — M2/M3 final acceptance

TASK: R1-003…009 / public R1-018
STATUS: IN_PROGRESS
CHECKPOINT_STATUS: UNSAFE
PHASE: protected PR #138, strict CI receipt correction
UPDATED_AT: 2027-01-01T05:36:00Z
BRANCH: codex/m2-m3-final-acceptance
LAST_SAFE_COMMIT: 300d1ea5c29e79c98a8ae89300330ece837453da

## COMPLETED

- Fresh main and existing work verified. Initial base `8a7613a76d14f701d0ef3e4113972171f0518b40`. Parallel M0/M1 #125 subsequently merged `c881c8352c02fcfe12a159328d1e6e2cb27dcac5`; normal local merge with exact native merge-tree, no overlapping changed paths. Root dependencies, DB module, Docker and roadmap preserve foreign changes. Current frozen pnpm install on new base PASS. Ordinary protected [PR #138](https://github.com/CrazyMotoCat/STDU_SHOP/pull/138) opened from one owned branch; first CI was not accepted.
- Six independent workstreams, one integration owner. All reviewed product/test contributions integrated in the local tracked source candidate. See [final report](../../../docs/plans/M2_M3_FINAL_ACCEPTANCE_REPORT.md) for precise evidence and limits.
- Native pinned Node 24.19.0, pnpm 11.25.0, Python 3.14.3, uv 0.13.3 and Redis 8.10.1; PostgreSQL 18.6, actual checksummed Chromium 156.0.8078.79, distinct G02 CPython 3.12 and signed ClamD. No registered Windows checkout or Docker daemon; no production resources accessed.

## VERIFIED

- Initial base FULL [52993085590](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52993085590) 17/17 and exact gate PASS. #125 candidate FULL [53090129495](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53090129495) PASS; post-main FULL [53092070051](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092070051) 17/17 exact gate PASS on c881.
- Original base local locked install/toolchain/db:validate/Prisma generate, lint/format/typecheck/build, 998 Vitest PASS + 205 SKIP, 383 Python PASS + 4 SKIP, ui:smoke and catalog:ui:smoke PASS. Next telemetry configured to local writable dir; no product change. Baseline fixture browser evidence distinct from new genuine journeys.
- Independent reviewed native slices (source SHAs, not final combined SHA): M2 A/B/C 18/18 on `c250e592`, six fresh labs, exact 475B original in all C; G02 withdrawals on `dee66455`, two assets with independent revoke/archives, wrong role 403 and old URLs 404; catalog 19/19, R1-006B 16/16 in UTC and Berlin, extras 7/7, R1-018 11/11+1/1 on `32daa75`; independent comparison layout reserve on `c2effd6` 27/27 visits and 6/6 slow-/no-JS. M2 current scope 32 VERIFIED + 1 previously ACCEPTED design + 5 REVIEW_REQUIRED = 38.
- M3 B04/A10 eight actual RED → GREEN; `1b6fba4` R1-007B 31/31 twice Warsaw/UTC independent, R1-008B 13/13, R1-009B 16/16 + populated restore; supplier audit projection parity, frozen checker22/22. `11e98c04` SRC-07 stale header four RED → GREEN, 17/17 targeted, standalone 23/23 live direct EQUIPMENT+compare. `e0a6ebc` cross 009A18/18+cross1/1 Berlin and B05 1/1 UTC, exact one product/offer/run/decision/source, no public price or auto publish. Independent CODE/DOC/TEST GO each.
- Fresh exact combined source `99de071a76f450019687cad6ec331898787a0846` tree `4d884684ac5a4fb0f2d7d86cbc7d09b5f76857e5`: independent 18/18 with six labs cleaned; G02 withdrawals PASS, real catalogue/import/018 53/53 plus 2 browser. After exact test-only pagination fix `fdc36d0` (local `ce4289d`) stock 009A18/18 + cross1/1 actual second page [20,13], independent GO. All on locked #125 dependencies and fresh own labs. No production or real source.
- Locally verified exact be62b7f full lint/format/typecheck/build, 1014 Vitest PASS / 217 SKIP, 383 Python PASS / 4 SKIP, ui:smoke and catalog:ui:smoke PASS; subsequent test-only pagination fix has its actual cross proof. Hosted initial FAST 4/4 and both actual SRC-07 CSV/PDF exact markers PASS; FULL failed at receipt parser. Strict colored output fix 5480ddc (local 300d1ea) 18/18 unit and true forced-color 009A18/18 + cross1/1, raw marker count0, stripped1 exact; independent GO. New exact FULL and post-main pending.

## UNCOMMITTED

- Only final reports and this checkpoint, not unexpected source. Agent source commits integrated locally. Own ignored test config and outputs not staged; no secrets or real customer material.

## DECISIONS

- AUTO_MERGE only for approved scoped tests and reproduced defect fixes; FROZEN contracts, decisions #1–108, M4/M5, shared root dependencies/workflows/Docker/README and general roadmap untouched by this task.
- OD-004A-08 public price ON_REQUEST only. The numeric-public-price-to-fallback criterion is REVIEW_REQUIRED. Actual internal numerical CURRENT→STALE unchanged stored amount and guest ON_REQUEST before/after proved; no public numeric price introduced.
- Shipped TEST source profiles remain fixed. Separate genuine extractor test uses three controlled synthetic input rows; no new production profile or mock successful response.

## BLOCKERS

- No local Windows Graphify/desktop or Docker daemon. Native actual service tests available; protected hosted CI is required. Do not equate older test SHA or local SKIP with new main.
- Real public price, actual commercial assortment/media/credentials, potential other document types and external supplier permission are separate owner decisions. M2 05.02/10.01/10.03/11.02/13.04 remain listed.

## NEXT_ACTION

Verify latest main, publish only reviewed final scoped tree to one normal protected PR, verify exact candidate checks/current reviews, merge and verify FULL push on actual main SHA. No bypass or foreign PR edits.

## DO_NOT_REPEAT

Do not reimplement M4 or previously accepted M3 functionality. Keep historical and fresh source proof separate. Do not repeat independent work already proven on unchanged source.
