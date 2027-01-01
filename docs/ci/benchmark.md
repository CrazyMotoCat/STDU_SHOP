# CI benchmark — measured data versus unverified targets

## Historical measured baseline

The following job execution durations were fetched from the public GitHub Actions jobs API during this task. They are job `completed_at - started_at`, excluding workflow queue/setup outside the job, and can differ by a few seconds from the supplied UI workflow durations. No calculated speedup is reported as a measurement.

| Run / exact SHA                                                                                                                       | Job seconds | Supplied workflow UI duration | Outcome |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------- | ------- |
| [PR39 run41613551956](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41613551956), `41954899155c6d9a360ef20e3e4b65cc2bf52b82` | 679         | 11:23                         | SUCCESS |
| [PR38 run41609982663](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41609982663), `6ecfc530e608b917c85b6dfebc1b0b9867351202` | 643         | 10:47                         | SUCCESS |
| [Main run41470056146](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41470056146), `a2a19c9fe07b7afac6dfc46996c1294ea3111b6a` | 682         | 11:31                         | SUCCESS |
| [PR28 run41466242945](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41466242945), `5c4b6f4ac3514b4155b4e8ec3e2cce2be9f9a0db` | 1164        | 19:29                         | SUCCESS |

All are the historical complete `quality-and-integration` suite. Raw API job/step timing metadata is retained in ignored `.local/evidence/baseline-runs.json`. These are historical measurements, not new-workflow results.

## New workflow measurement matrix

| Scenario                          | Route policy                                                    | Hosted evidence / duration  |
| --------------------------------- | --------------------------------------------------------------- | --------------------------- |
| Docs-only                         | FAST; Draft FULL skipped and merge gate intentionally not green | NOT MEASURED                |
| CSS-only allowlisted page/catalog | FAST frontend; no Docker in FAST                                | NOT MEASURED                |
| Catalog frontend                  | FAST units/contracts                                            | NOT MEASURED                |
| Parser implementation             | FAST plus FULL (file-ingestion security boundary)               | NOT MEASURED                |
| Security/backend                  | FAST plus FULL even in Draft                                    | NOT MEASURED                |
| Final Ready HEAD                  | FAST plus FULL and exact-revision merge gate                    | NOT MEASURED                |
| CI-OPT-01 source HEAD `5cb16a0`   | FAST + FULL + legacy (CI policy changes force FULL)             | All SUCCESS; measured below |

## Measured CI-OPT-01 source run

Draft [PR #40](https://github.com/CrazyMotoCat/STDU_SHOP/pull/40), exact source HEAD `5cb16a064228dca4a4d08df332ed56d9a2bf9447`, base `59655a74ff4c815855eb416683c3c2db793c9af4`, tested merge candidate `01136dcbf844da568efb2167130fd1fc3c881a05`. Retrieved from authenticated Actions run/jobs APIs on 2026-11-04. Times below use run creation through final job completion; job allocation delay is included even when Actions reports run-start equal to creation.

| Workflow / run                                                                           | Actual executed checks                                                                                         | Job execution                                        | Creation to final job                                           | Result  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- | ------- |
| [FAST 41624061165](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41624061165)   | JS lint/format/types/units/policy/hygiene; Python Ruff/mypy/parser units; all frozen contracts; aggregate gate | Parallel JS 47s, Python 38s, contracts 66s; gate 12s | **84s (1:24)**                                                  | SUCCESS |
| [FULL 41624061174](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41624061174)   | Classifier; complete legacy suite plus CI policy/hygiene; live exact-revision merge gate                       | Plan 12s, full 574s (9:34), gate 10s                 | **1137s (18:57)**, including 535s before plan runner allocation | SUCCESS |
| [Legacy 41624061151](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/41624061151) | Original complete quality-and-integration suite                                                                | **687s (11:27)**                                     | **708s (11:48)**                                                | SUCCESS |

All three ran against the same source HEAD. Every new FULL job, including `FULL merge gate`, succeeded; none was skipped. FULL job execution was shorter than legacy in this one sample, but total FULL elapsed time was longer because of runner allocation. This is not a repeatable speedup claim. Cache state was not separately controlled, so no cold/warm comparison is claimed. FAST met the 180-second target in this sample. Six representative PR benchmarks and Ready/new-head lifecycle proof remain unexecuted; this critical CI-policy Draft is not a substitute for them.

The preceding source `cb3defe` FAST run41623576968 failed its historical contract-lock lookup because of shallow checkout. The aggregator correctly failed. Commit `5cb16a0` added full history to the contracts checkout and a regression test; the successful runs above validate that fix. Documentation-only follow-up commits still require fresh exact-head runs; the evidence above applies only to `5cb16a0`.

Classifier and gate unit scenarios cover these routes and adverse lifecycle cases locally; they are **not** real Actions benchmarks or proof that GitHub branch protection rejects a merge. This CI-policy PR always routes FULL, including docs-only follow-up commits, because classification covers the whole PR diff from merge-base. Do not label a small follow-up commit in this PR a docs-only benchmark.

New workflow dispatch requires presence on default branch. Meaningful six-scenario hosted measurements need owner-approved representative branches/PRs after rollout or an approved benchmark harness; this task creates only one CI-OPT Draft PR and does not mutate PR #39 or other agents' branches to manufacture data.

## Acceptance targets and reporting method

FAST target is 60–180 seconds including job setup, subject to cold caches/runner availability. FAST static jobs run in parallel; no Docker/E2E/build. FULL retains the original sequential workload; it has a small planning/gate/policy-test overhead. It is not asserted to be faster until measured.

For every real run record exact source HEAD, tested merge SHA, base SHA, run URL, job start/completion, workflow queue time separately, result, executed and skipped suites. A new commit invalidates old FULL evidence. Record cold versus warm caches and repeated measurements before comparing.

The ≥50% waiting-time reduction across intermediate commits remains **UNVERIFIED**. During migration legacy FULL remains active on every PR and aggregate wait is not reduced. After separately approved protection activation and legacy retirement, compare actual repeated Draft FAST runs plus one final FULL against the same number of legacy runs. Report arithmetic estimates as estimates only; do not claim success from classifier timings.

## Foundation acceptance: #125 and #137 (2027-01-01)

GitHub's [`main` branch status](https://api.github.com/repos/CrazyMotoCat/STDU_SHOP/branches/main) reported two required contexts: `FAST CI` and `FULL merge gate`, both from GitHub Actions (app 15368). Those are **not** two jobs in total. Both PR candidates below passed 4 FAST and 17 FULL jobs; each post-merge `push` ran 17 FULL jobs. The aggregate gate recorded the exact revision:

| PR                                                         | Source head | Base       | Tested merge candidate                                                                            | Integrated `main`                                                                                 |
| ---------------------------------------------------------- | ----------- | ---------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [#125](https://github.com/CrazyMotoCat/STDU_SHOP/pull/125) | `2a5d462e`  | `8a7613a7` | [`c987f502`](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53090129495/job/164405278903) | [`c881c835`](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092070051/job/164410366309) |
| [#137](https://github.com/CrazyMotoCat/STDU_SHOP/pull/137) | `63c3f274`  | `c881c835` | [`2b12640f`](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092347828/job/164411262125) | [`78ef914e`](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53093934920/job/164417797095) |

Timing in seconds comes from run `created_at` and job/step `started_at` and `completed_at` (attempt 1). **Initial wait** ends when the first job starts, **wall** ends when the last job finishes. These exclude any time a developer waited before GitHub created the run. Job durations are not summed: FAST jobs overlap, as do the separate M3/M4 profiles in FULL.

| PR FAST                                                                    | Initial wait | Wall | JS job | Python job | Contracts job | Gate job |
| -------------------------------------------------------------------------- | -----------: | ---: | -----: | ---------: | ------------: | -------: |
| [#125](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53090129511) |           30 |  168 |    120 |         84 |            77 |       14 |
| [#137](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092347726) |            4 |  126 |    110 |         77 |            80 |        9 |

| FULL run                                                                        | Initial wait | Wall | Full job starts after creation | Full job | Locked installs step | Root build step |
| ------------------------------------------------------------------------------- | -----------: | ---: | -----------------------------: | -------: | -------------------: | --------------: |
| [#125 PR](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53090129495)   |           16 | 1122 |                             27 |     1079 |                    2 |              21 |
| [#137 PR](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092347828)   |            3 |  889 |                             16 |      851 |                    2 |              14 |
| [#125 main](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53092070051) |            3 |  885 |                             20 |      844 |                    1 |              12 |
| [#137 main](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53093934920) |            4 | 1189 |                            133 |     1043 |                    2 |              21 |

All rows used hosted `ubuntu-24.04`, the same named jobs within each profile, and the same locked uv dependency cache hit in the FULL and FAST JS jobs. The FULL web builds each reported no Next.js build cache. Other cache state and runner load were not controlled. The two FULL PR samples and the two FULL push samples change in opposite directions; they do not establish an optimization or regression. In particular, do not use these numbers to infer a speedup from earlier local `pnpm deploy --prod` samples on different trees.

On all four FULL runs the sequential `FULL CI` job finished last before the gate. The R1-005 catalog browser step alone took 134–149 s; the ordinary locked install step took 1–2 s. The three substantive FAST jobs each initialize a separate locked environment; the Python job also runs Docker-backed WB checks, unlike the historical no-Docker target above. FULL builds the application and exercises it in disposable containers and host mode. These cover different failure boundaries; removing a runtime profile to eliminate repeated setup is not an equivalent check. No CI policy, check or cache was changed based on these timings.

The [actual #137 main FULL](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53093934920/job/164411651824) reports 165 Node CI-policy tests, 1002 Vitest passes and 206 skips, 383 pytest passes and 4 skips. Of the 206, 205 belong to 12 gated suites and one to a Windows-only process-lifecycle case. The four pytest skips are Windows-only cases (three parameterized junction cases and one file-attribute case). Separate runtime steps ran real PostgreSQL/Redis, including R1-002B 32/32; the R1-010B profile still had one conditional skip (43/44). A passing job does not turn a skipped case into a pass. These are hosted Linux results, not native Windows or WSL reruns.
