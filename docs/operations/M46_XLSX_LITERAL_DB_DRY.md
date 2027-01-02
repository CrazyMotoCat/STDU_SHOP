# M4.6 XLSX-TEXT-1-LITERAL-1: isolated DB-bound dry

The [approved contract](../contracts/R1-011-XLSX-LITERAL-DB-DRY.md) binds three
sealed, generated workbooks to historical negative-only observations in a
disposable PostgreSQL 18.6 database. It does **not** make a workbook safe or
eligible for processing. There is no CLEAN, release, extraction, grant,
matching, production route, or M5 handoff. E2E-07 remains blocked.

## Evidence and separation

- The genuine job starts an isolated PostgreSQL, private source store/API,
  ClamAV and resource monitor. The raw worker reads the actual quarantined
  original; the separate verifier regenerates the same sealed source and checks
  both independent parser models, every physical member and all 96 literal
  occurrences. The AV control requires the mapped E20 detection and a separate
  bare calibration, not just an original-file detection.
- The controlled job uses a **different fresh database** and tests the SQL
  contract and refusal paths. Its receipts are explicitly CONTROLLED and cannot
  stand in for genuine scanner observations.
- Three separate SQL logins only execute their own fixed wrappers. The legacy
  scan-worker membership for the raw login is MEMBER only, with INHERIT and SET
  disabled. No login owns tables or receives processing or download permission.
- Close uses the unchanged fixed-negative finalizer. STOPPED/SCAN_ERROR is not
  the AV verdict; actual replies are retained separately in the dry receipt.
  The host must independently observe committed state before the original
  deadline and confirm exact resource cleanup. A delayed or ambiguous commit
  is not qualifying evidence.

## Running and reviewing

The mandatory hosted FULL jobs are `m46-xlsx-db-dry` and
`m46-xlsx-db-controlled`; the exact-revision merge gate requires both.
The runner accepts only a GitHub-hosted runner or an explicitly selected
disposable synthetic VM. It requires a clean committed checkout and its own
Docker resources. Do not point it at a production environment, an existing
database, a customer document, or a shared Docker project.

On an authorized disposable VM, run each mode separately from a clean commit:

```sh
export M46_DISPOSABLE_VM=isolated-synthetic-only
task_temp="$(mktemp -d)"
RUNNER_TEMP="$task_temp" python3 -B scripts/m46-xlsx-db-owned-run.py --genuine
python3 -I -B scripts/m46-xlsx-db-ledger-check.py "$task_temp" genuine "$(git rev-parse HEAD)"
```

For the separate controlled run use a **new** temporary directory and
`--controlled` / `controlled`. Never reuse a ledger. The checker validates
the bounded host-produced ledger, exact commit and mode, resource identities,
receipt digests and cleanup. The runner does not adopt or delete unrelated
resources. A failure or missing independent readback is NOT_QUALIFIED; inspect
the bounded CI logs and exact ownership records before any manual cleanup.

The standalone XLSX literal, PDF, CSV and existing merge gates remain required.
A networkless unit test, controlled SQL result or green refusal alone is not
genuine scanner evidence. Positive scan-only admission, extraction, business
acceptance, RC and production each require separate decisions and proof.
