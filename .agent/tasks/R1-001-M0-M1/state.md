# M1 final technical polish 2027-01-02

- TASK: M1-POLISH-02; safe operator DB/Docker identity, common operational diagnostics, genuine HTTPS staff vertical; M1 only.
- BASE: `cd1072df017ebced6364d289b4ed582b3077469f` after #145; verified source baseline39fe0c0 exact FULL53134668972 20/20.
- STATUS: PENDING_INTEGRATION; independent reviewed local slices DB6572baf, Docker1b7bca7, observabilityba2ee2a, HTTPS c7bdda0. Actual native prior and distinct scope evidence in plan; real Docker hosted required.
- EVIDENCE: [final polish plan](../../../docs/plans/M1_FINAL_POLISH_ACCEPTANCE_20270102.md).
- NEXT_ACTION: verify exact combined source/actual tests and CI policy; normal required FAST/FULL on latest head/candidate, then merge and actual post-main exact gate. No production, RC-09/offsite or non-M1 business work.
- LIMITS: full staged legacy CAT-03 shadow replay fails also direct Prisma; guarded deploy/no-op and separate historical M1 dev-create-only proved. No FROZEN edit or reset.

---

# M1: полировка после RC-аудита

- TASK: M1-POLISH-01, исправление обнаруженных пробелов конфигурации, входа и доказательных проверок.
- BASE: bdeaa1ae7d3d0749106fd4323da76c92e44339a3 (аудит исходно 10925a8); BRANCH: codex/m1-foundation-polish-20270101.
- STATUS: локальные проверки пройдены; визуальная приёмка /staff и точный hosted CI ожидаются. Результат фиксируется в PR.
- SCOPE: M1 только. Права, API, схема, M2–M5, production и реальные данные не меняются.
- EVIDENCE: [отчёт](../../../docs/plans/M1_POLISH_ACCEPTANCE.md); [матрица](../../../docs/plans/M0_M1_ACCEPTANCE_MATRIX.md).

---

# M0/M1 FOUNDATION FINALIZATION

- TASK: финальное техническое ревью M0/M1 после #125/#137.
- BASE: исходно `78ef914ea9e4d000490198da68940627661c85a9` ([FULL](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53093934920)); после #138 `96a5c1dd87dffe3ebe26e706b06c1684e73261fb` ([FULL](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53097714950)).
- STATUS: технические изменения готовы; [FAST](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53102561746) и [FULL 19/19](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53102561745) прошли на head `8cccff92`, merge candidate `53d5c00f`. Новый exact-SHA gate и post-main FULL фиксируются в PR-аудите. Production и бизнес-приёмка не выполнены.
- BRANCH: `codex/m0-m1-final-review-20270101`.
- EVIDENCE: [матрица M0/M1](../../../docs/plans/M0_M1_ACCEPTANCE_MATRIX.md), [отчёт](../../../docs/plans/M0_M1_FINAL_ACCEPTANCE_REPORT.md), [CI benchmark](../../../docs/ci/benchmark.md).
- CONTRACTS: исторические решения и FROZEN API/схема/права не меняются; M2–M5 остаются отдельными.
- NEXT_ACTION: сверить live HEAD/base/merge candidate и новый обязательный gate; после обычного merge проверить FULL точного SHA main, записать итог в PR-аудит. Изменение метаданных PR запускает новый CI.
- DO_NOT_REPEAT: не перезапускать исторические сценарии без изменения условий; новые runtime и безопасная очистка требуют фактических проверок.
- LIMITS: Windows после отключения недоступен; локальное рабочее дерево не использовалось для новых Docker-прогонов. Production, off-site/RPO/RTO и решение владельца отдельно.

## Предыдущая контрольная точка (история)


- TASK: M0/M1 FOUNDATION FINALIZATION, R1-001/002/019/020.
- STATUS: MERGED for #125. Follow-up dependency evidence pending integration.
- PHASE: foundation merged; verify post-main FULL and isolated OpenAPI dependency patch.
- CHECKPOINT_STATUS: SAFE for the tested slice.
- BRANCH: codex/m1-openapi-audit. Foundation merge c881c8352c02fcfe12a159328d1e6e2cb27dcac5.
- BASE: dd1e3b0a8eb653590bfc27e06482238e8d7302f8. Unified candidate based on 8a7613a76d14f701d0ef3e4113972171f0518b40.
- CONTRACTS: no schema, API, auth or approved business-rule changes.
- VERIFIED: local locked install, pinned toolchain check, build, Prisma validate, host and five-service Compose smoke, R1-002B runtime (31/31 before the new Redis case), focused reconnect case, dependency audit with zero production advisories, UI Chromium, Redis process AOF persistence and independent synthetic PostgreSQL dump/restore.
- SCOPE: smoke isolation and safe cleanup, populated migration test portability, traceability, architecture and runbooks.
- EVIDENCE: docs/plans/M0_M1_FINAL_ACCEPTANCE_REPORT.md and ignored local ledgers. Existing M4.6 paired recovery proof belongs to its historical revision.
- BLOCKERS: post-main FULL evidence, development-only minimatch advisories, production/off-site readiness and outstanding R1 work.
- NEXT_ACTION: verify latest candidate on GitHub and reconcile review or check failures.
- DO_NOT_REPEAT: standalone test fixture smoke with same SHA unless the files controlling the check change.
