# R1-008A-JOURNAL · M3

TASK R1-008A / SRC-02, SRC-03, SRC-08
STATUS REVIEW_REQUIRED · PHASE draft · CHECKPOINT_STATUS local checks passed
BRANCH m3/r1-008a-replay-journal
LAST_SAFE_COMMIT bf282c09ed50a30e89447a81331251cd8dbd0181 (base)

COMPLETED Local TEST runner checks event order, outcomes, attempts and time zones on replay and resume. The attempt-limit test interrupts five actual attempts.
DECISIONS No change to HTTP, shared schemas, approvals or catalog. Keep M3 separate.
VERIFIED Linux, Python 3.14.3, services/ingestion, uv sync --locked

- .venv/bin/pytest -q tests/test_supplier_ingestion.py -k inconsistent_journal — 16 failures before fix
- .venv/bin/pytest -q -rs tests/test_supplier_ingestion.py — 85 passed, 4 Windows-only skipped after fix
- .venv/bin/ruff check src/ingestion/supplier_ingestion.py tests/test_supplier_ingestion.py — passed
- .venv/bin/ruff format --check src/ingestion/supplier_ingestion.py tests/test_supplier_ingestion.py — passed
- .venv/bin/mypy src/ingestion/supplier_ingestion.py tests/test_supplier_ingestion.py — passed

UNCOMMITTED No other changes planned for this slice.
BLOCKERS Windows checks require a Windows runner. DOCKER_RESOURCES: NOT_USED
NEXT_ACTION Check the draft PR workflows for this branch before integration.
