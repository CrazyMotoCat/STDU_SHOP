# R1-011 / M4.6 — sealed XLSX DB-bound dry

UPDATED_AT: 2027-01-02. BASE_MAIN: `b1618ac987d7c338556c6624a51a7c6b283de301`.
DELIVERY_MODE: AUTO_MERGE only after independent security/DB review, exact
FAST/FULL merge gates and post-main FULL. No direct main, production migration,
positive admission or processing permission.

OWNER_DECISION: 2027-01-02 05:09 UTC, “Утвердить только DB-bound dry” for
the exact [draft.1](../../../docs/contracts/proposals/R1-011-XLSX-LITERAL-DB-DRY-draft.1.md),
source commit `d8f1b484d2769e94cd8a54a5d530e218903d8804`, blob
`a1d7800470e4619f5733d5abb598cb48e77e07fb`. Only the isolated synthetic
DB-bound dry contract is approved; no positive scan or E2E-07 acceptance.

CONTRACT: [approved boundaries](../../../docs/contracts/R1-011-XLSX-LITERAL-DB-DRY.md).
Three sealed books, distinct raw/verifier/monitor SQL logins, immutable
run/mode and evidence, fixed-negative close, independent committed readback
before deadline. Separate genuine scanner and controlled SQL jobs. The
controlled job cannot qualify as genuine evidence. Keep existing CSV/PDF
gates, M4 business boundaries and all production configuration unchanged.

STATUS: implementation in progress. Native PostgreSQL 18.6 controlled checks
are not genuine scanner evidence. Record exact hosted and post-main results
here only after they have actually completed.
