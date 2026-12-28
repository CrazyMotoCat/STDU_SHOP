# M3 · R1-008B · SRC-03, SRC-06, SRC-08

STATUS AUTO_MERGE · PHASE I · CHECKPOINT_STATUS local verification complete
BRANCH m3/autonomous · LAST_SAFE_COMMIT 1d415540b278456601f09220ff205f6528b0c0d0

Continue with [the autonomous M3 assignment](../../../docs/plans/M3_AUTONOMOUS.md).
The earlier R1-008A journal change is tracked by PR #95. Verify its actual status on GitHub.

COMPLETED The HTTP adapter now returns ROW_INVALID for timestamps outside the shared date profile. Other rows and original bytes survive. The local CLI, supplier identity, decisions, publication, database and permissions are unchanged.
DECISIONS Preserve accepted timestamp strings exactly. Require a calendar date, T/t or space, hours and minutes, optional seconds and dot fraction, and Z or ±HH:MM. Never infer a timezone. Rollback restores the prior adapter with no data migration.

Graph inspection used graph.html RAW_NODES and RAW_EDGES (4877 nodes, 14649 edges). supplier_backend.py connects to main.py, supplier_models.py and supplier_ingestion.py. The separate supplier-extraction.client.ts connects to supplier-ingestion.worker.ts and supplier-ingestion.module.ts. Confirmed their HTTP boundary in source. The UI, supplier-create and reconciliation paths remain for milestone II.

VERIFIED Linux, Python 3.14.3, uv sync --locked in isolated ingestion source copy.

- .venv/bin/pytest -q tests/test_supplier_backend.py -k incompatible_timestamp before change — 6 failed, one existing rejection passed
- .venv/bin/pytest -q -rs tests/test_supplier*.py — 110 passed, 4 Windows-only skipped
- .venv/bin/ruff check src/ingestion/supplier_backend.py tests/test_supplier_backend.py — passed
- .venv/bin/ruff format --check src/ingestion/supplier_backend.py tests/test_supplier_backend.py — passed
- .venv/bin/mypy src/ingestion/supplier_backend.py tests/test_supplier_backend.py — passed
- Node 24 isolated validateExtraction from the base SHA against FastAPI TestClient JSON — 3 row errors, 4 candidates. This does not exercise a live Nest worker.

UNCOMMITTED No additional paths planned for this change.
BLOCKERS Live database and worker recovery still require integration evidence. DOCKER_RESOURCES: NOT_USED
NEXT_ACTION Check the active PR and integration jobs, then continue milestone I with the R1-008B worker recovery matrix.
