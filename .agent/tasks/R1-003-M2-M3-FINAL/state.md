# R1 task state — M2/M3 final acceptance

TASK: R1-003…009 / public R1-018
STATUS: IN_PROGRESS
CHECKPOINT_STATUS: UNSAFE
PHASE: #140 merged; exact post-main R1-009B conflict reproduced, corrective candidate reviewed
UPDATED_AT: 2027-01-01T08:20:00Z
BRANCH: codex/m3-postmain-preview-read-retry
LAST_SAFE_COMMIT: 25a465697fb7e65558f73e6ddd0b8d9bf8803c78

`LAST_SAFE_COMMIT` identifies the historically integrated and CI-verified baseline, not a new independent acceptance or GO. `UNSAFE` remains for the open audit follow-up.

## COMPLETED

- Historical integration status: MERGED. Protected [PR #138](https://github.com/CrazyMotoCat/STDU_SHOP/pull/138), head `a07b9465b81ca44d744fa28a4a6a08d9365ebb69`, merge candidate `b3046dd4c7059294473e8ec21e28fd4af82dd0d5`, merged 2027-01-01T06:00:08Z into `main` `96a5c1dd87dffe3ebe26e706b06c1684e73261fb` (tree `a89f99d9a3bf44c7c088656b154c7e02ba1890e8`). Do not repeat this merge.

- Fresh main and existing work verified. Initial base `8a7613a76d14f701d0ef3e4113972171f0518b40`. Parallel M0/M1 #125 subsequently merged `c881c8352c02fcfe12a159328d1e6e2cb27dcac5`; normal local merge with exact native merge-tree, no overlapping changed paths. Root dependencies, DB module, Docker and roadmap preserve foreign changes. Current frozen pnpm install on new base PASS. Ordinary protected [PR #138](https://github.com/CrazyMotoCat/STDU_SHOP/pull/138) opened from one owned branch; first CI was not accepted.
- Six independent workstreams, one integration owner. All reviewed product/test contributions integrated in the local tracked source candidate. See [final report](../../../docs/plans/M2_M3_FINAL_ACCEPTANCE_REPORT.md) for precise evidence and limits.
- Native pinned Node 24.19.0, pnpm 11.25.0, Python 3.14.3, uv 0.13.3 and Redis 8.10.1; PostgreSQL 18.6, actual checksummed Chromium 156.0.8078.79, distinct G02 CPython 3.12 and signed ClamD. No registered Windows checkout or Docker daemon; no production resources accessed.

## VERIFIED

- Initial base FULL [52993085590](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52993085590) 17/17 and exact gate PASS. #125 candidate FULL [53090129495](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53090129495) PASS; post-main FULL [53092070051](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092070051) 17/17 exact gate PASS on c881.
- Original base local locked install/toolchain/db:validate/Prisma generate, lint/format/typecheck/build, 998 Vitest PASS + 205 SKIP, 383 Python PASS + 4 SKIP, ui:smoke and catalog:ui:smoke PASS. Next telemetry configured to local writable dir; no product change. Baseline fixture browser evidence distinct from new genuine journeys.
- Independent reviewed native slices (source SHAs, not final combined SHA): M2 A/B/C 18/18 on `c250e592`, six fresh labs, exact 475B original in all C; G02 withdrawals on `dee66455`, two assets with independent revoke/archives, wrong role 403 and old URLs 404; catalog 19/19, R1-006B 16/16 in UTC and Berlin, extras 7/7, R1-018 11/11+1/1 on `32daa75`; independent comparison layout reserve on `c2effd6` 27/27 visits and 6/6 slow-/no-JS. M2 current scope 32 VERIFIED + 1 previously ACCEPTED design + 5 REVIEW_REQUIRED = 38.
- M3 B04/A10 eight actual RED → GREEN; `1b6fba4` R1-007B 31/31 twice Warsaw/UTC independent, R1-008B 13/13, R1-009B 16/16 + populated restore; supplier audit projection parity, frozen checker22/22. `11e98c04` SRC-07 stale header four RED → GREEN, 17/17 targeted, standalone 23/23 live direct EQUIPMENT+compare. `e0a6ebc` cross 009A18/18+cross1/1 Berlin and B05 1/1 UTC, exact one product/offer/run/decision/source, no public price or auto publish. Independent CODE/DOC/TEST GO each.
- Fresh exact combined source `99de071a76f450019687cad6ec331898787a0846` tree `4d884684ac5a4fb0f2d7d86cbc7d09b5f76857e5`: independent 18/18 with six labs cleaned; G02 withdrawals PASS, real catalogue/import/018 53/53 plus 2 browser. After exact test-only pagination fix `fdc36d0` (local `ce4289d`) stock 009A18/18 + cross1/1 actual second page [20,13], independent GO. All on locked #125 dependencies and fresh own labs. No production or real source.
- Locally verified exact be62b7f full lint/format/typecheck/build, 1014 Vitest PASS / 217 SKIP, 383 Python PASS / 4 SKIP, ui:smoke and catalog:ui:smoke PASS; subsequent test-only pagination fix has its actual cross proof. Hosted initial FAST 4/4 and both actual SRC-07 CSV/PDF exact markers PASS; FULL failed at receipt parser. Strict colored output fix 5480ddc (local 300d1ea) 18/18 unit and true forced-color 009A18/18 + cross1/1, raw marker count0, stripped1 exact; independent GO. At this historical pre-merge checkpoint, exact FULL and post-main were pending.
- Final exact PR [FULL 53095766936](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53095766936) 17/17 and [merge gate](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53095766936/job/164422755927) PASS on `b3046dd4c7059294473e8ec21e28fd4af82dd0d5`; actual post-main [FULL 53097714950](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53097714950) 17/17 and [exact push gate](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53097714950/job/164429472452) PASS on `96a5c1dd87dffe3ebe26e706b06c1684e73261fb`. These are historical outcomes of the merged baseline, not evidence that the open audit findings are resolved.
- 2027-01-01, independent follow-up after the merge: review revealed discrepancies requiring requalification of applicable criteria. Historical evidence and counts are retained; a new GO and updated acceptance status have not been established.

- Follow-up exact source `e0982946784df394936dd72f4a645eef39fa56ad`: separate actual A/B 12/12 + C 6/6 (fresh daily28228 and exact 475B original), cross 1/1 plus 009A 21/21 and strict parser; all independent GO/cleanup, no single 18-row full matrix claim. Owner subsequently approved M3-PRICE-BASIS-1 limited to development/synthetic. Exact product/test tree `a0ace26d107dde5c75f63d503efd28e3eb42dfb2` from final `4ac7b16deb3ab6e67f9cfc1cec0600a5a77bfa80` and local equivalent `01631ef511bdb2569004fc5c80f57bdd5a03bfa6`: independent CODE/SEC GO, 4/4 Warsaw + 4/4 UTC manual freshness, 22/22 frozen; independent product-identical oracle and manual→APPLY actual PASS. Final stock `1494602678d46eb465793621a46dd4f574862894`: 009A22/22, 009B16/16 real Warsaw, one test fixture only, actual cleanup. Owner-approved R1-018 exact docs restore `5c25dd796c9b20a7dc20657e79714221d747e40d`, 175/175 frozen tests, 84/84 protected + 8/8 own, compatible generators; independent CODE/DOC/FROZEN GO and separate 175/175, 0 SKIP. See final report evidence.

- #140 normally MERGED into main `10925a8b5903e4c306c25270fad80d9c3f383702` with exact PR `de4e9faa` FULL19/19 FAST4/4. Exact post-main FULL53109809264 failed 17/19 on R1-009B browser preview timeout; exact gate denied. Two independent actual synthetic PG reproductions confirm real 40001 concurrent guard session-touch vs RepeatableRead preview (historic failing HTTP endpoint not logged). Corrective exact source `61b1ca49a1536a8dd5864c6a4f54ead9d88078b1` tree `b3b74522c841bfe59a3553ceb56f6402591fcbb0`: independent CODE/SEC and TEST/UI GO; unit10/10, actual PG/HTTP races4/4 UTC incl revoked401; stock R1-009B20/20 Warsaw incl original browser, populated restore and cleanup. No mutation retry/permission/contract changes. Proof `68a4526beafea4ca91741ae04f7651ec7bdb2addadfc1b63af51cb79a30facd5`. See dated report.

## UNCOMMITTED

- No uncommitted changes in the historical delivered revision. The independent audit follow-up is separate from the already merged PR #138.

## DECISIONS

- AUTO_MERGE only for approved scoped tests and reproduced defect fixes; FROZEN contracts, decisions #1–108, M4/M5, shared root dependencies/workflows/Docker/README and general roadmap untouched by this task.
- OD-004A-08 public price ON_REQUEST only. The numeric-public-price-to-fallback criterion is REVIEW_REQUIRED. Actual internal numerical CURRENT→STALE unchanged stored amount and guest ON_REQUEST before/after proved; no public numeric price introduced.
- Shipped TEST source profiles remain fixed. Separate genuine extractor test uses three controlled synthetic input rows; no new production profile or mock successful response.

## BLOCKERS

- Independent audit product/harness fixes reviewed, scoped runtime verified. Historical drift R1-018 restored following explicit owner approval, 175/175; final PRICE-BASIS stocked runtime verified. Corrective exact PR/main hosted evidence after #140 post-main RED remains open. No new final GO.
- Historical local limitation: no Windows Graphify/desktop or Docker daemon; native actual service tests and protected hosted CI provided distinct evidence. Do not equate older test SHA or local SKIP with new main.
- Real public price, actual commercial assortment/media/credentials, potential other document types and external supplier permission are separate owner decisions. M2 05.02/10.01/10.03/11.02/13.04 remain listed.

## NEXT_ACTION

Recheck current `main` and publish one non-draft scoped corrective PR for confirmed R1-009B conflict; verify exact candidate and post-main FULL, then report and stop as directed by owner. PRs #138 and #140 already merged. No gate bypass, no other project work or foreign PR edits.

## DO_NOT_REPEAT

Do not reimplement M4 or previously accepted M3 functionality. Keep historical and fresh source proof separate. Do not repeat independent work already proven on unchanged source.
