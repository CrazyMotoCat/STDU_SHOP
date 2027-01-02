# M6 / RC-09: synthetic encrypted recovery

- Baseline: main 7222cc93a6da3d2d7a6cda1a6d84f73e00f224fa. Delivery: AUTO_MERGE only after independent read-only review and exact protected checks. Owner approved the synthetic stand only.
- Scope: two disposable native PostgreSQL systems; current Prisma migrations; two synthetic recovery points; one independently selected in-memory receipt; encrypted local test store; private file versions, versioned nonsecret config, real runtime read and denied delete, application storage opens. No migrations, application API, production grants/config or M4/M5 edits.
- Audit: guarded filesystem primitives and a closed WebCrypto bundle; negative before-write witnesses on actual DB + files; a post-admission transaction refusal, fresh replacement target and unconditional cleanup. Machine-readable evidence is generated each run and verified against the checkout SHA and tree.
- Acceptance: see [operator runbook](../../../docs/operations/RC09_SYNTHETIC_RECOVERY.md). Unit checks alone do not prove the real-PG result. No production/offsite acceptance or RPO/RTO inference.
