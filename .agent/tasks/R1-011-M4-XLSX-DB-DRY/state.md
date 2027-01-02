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

STATUS: implementation candidate ready for protected hosted verification.
No production deployment or positive admission.

LOCAL_VERIFICATION: strict TypeScript and ESLint PASS; TS 8/8; pinned
CPython 3.12.16/Expat 2.9.0 verifier 8/8; host ledger 9/9, host runner 8/8,
CI policy/classifier 139/139; Ruff, Prettier and diff checks PASS.
Independent native PostgreSQL 18.6 controlled trials verified three complete
negative receipts, 20 members/96 occurrences, separate actual logins and
ACL, rollback, revocation and deadline fences. The actual initializer was
retested with distinct SCRAM logins: all three were checked before the six
new corpus rows were enabled. The prebootstrap equivalent was used for this
native test; no actual scanner or HTTP result is claimed.

INDEPENDENT_REVIEW: GO to protected hosted execution. Genuine scanner,
committed readback before the original deadline, resource cleanup and the
separate controlled job still require exact-candidate hosted evidence.
Record the final PR/merge and post-main FULL results in the PR audit trail.
DOCKER_RESOURCES: NOT_USED locally; hosted cleanup must be independently
confirmed from each exact owned ledger.

FIRST_HOSTED_ATTEMPT: [genuine job](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53254457919/job/164919103593) stopped before resource creation: the strict proof JSON decoder rejected the Compose CPU quantity 0.5. Cleanup CONFIRMED, no DB or scanner evidence. A separate bounded Compose-only Decimal decoder fixes this without relaxing evidence validation. Actual Compose v2.40.3 renders for genuine and controlled both pass the complete configuration preflight without a Docker daemon. Fresh exact-candidate hosted runs remain mandatory.

SECOND_HOSTED_ATTEMPT: [controlled](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53255135257/job/164921398340) passed all 38 DB checks with cleanup confirmed. [Genuine](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53255135257/job/164921398178) stopped before scanner start because pre-start Docker endpoint allocation was incorrectly required to be active; cleanup confirmed. The corrected attestation distinguishes created from running and requires the actual network endpoint before starting scanner consumers. No genuine observation is claimed for that attempt.

THIRD_HOSTED_ATTEMPT: [genuine](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53255931188/job/164923918642) verified the first timely committed store receipt and real role/network boundaries, then stopped at the HTTP denial check; cleanup CONFIRMED. The helper incorrectly rejected the frozen safe 404 FILE_NOT_ACCESSIBLE response. The corrected test requires exact staff 404, guest 401 and extraction 404 with their fixed safe messages, a closed error envelope and no attachment. [Controlled](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53255931188/job/164923918493) passed all 38 DB checks and cleanup; this is not aggregate genuine evidence. Fresh exact-candidate hosted runs remain mandatory.
