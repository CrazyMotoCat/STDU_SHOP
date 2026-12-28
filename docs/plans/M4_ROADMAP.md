# M4 — Inquiry, Specification & Engineering flow

Status: IN PROGRESS (initial baseline; no new functionality or acceptance claim). This plan is constrained by R1-010–013 in [09_ROADMAP_BACKLOG](../spec/09_ROADMAP_BACKLOG.md), [R1 release scope](../spec/02_RELEASE_SCOPE.md), decisions #1–108 and [acceptance](../spec/08_TESTS_AND_ACCEPTANCE.md). Do not implement M5, R2 or R3 here.

## Baseline and integration boundary

- Baseline main: `1d415540b278456601f09220ff205f6528b0c0d0`. Re-fetch main and current PR state before implementing or integrating each milestone. Main is protected; do not push directly or bypass checks.
- R1-010A–C and R1-010D L0 have historical implementation/evidence; this is not a new verification of their complete current behavior. R1-010D amendment SEC-API-02 is synthetic-only; its mock negative result cannot establish CLEAN or independently authorized eligibility. Do not equate CLEAN with eligibility.
- R1-011 requires a security boundary for extractor access to an exact immutable original (identity, hash, byte size, policy and current authorization). No extraction of uploaded real data before this is implemented and independently verified; never weaken L0 or the staff download boundary as a shortcut. Synthetic fixtures may be used for parser development without broadening access.
- PR #96 overlaps staff inquiry workspace; coordinate integration and preserve its changes. PR #95 touches supplier ingestion and tests; do not edit that path as part of the new specification extractor. Reassess both PRs on each baseline refresh.
- Existing frozen inquiry, staff, catalog, and supplier contracts remain intact unless changed by a separately versioned, reviewed, narrowly scoped amendment. No real production migrations, grants, deployment, external scan, public collection or documents in this milestone.

## Plan: large acceptance milestones

| Milestone | Scope | Acceptance and first-class negative cases |
|---|---|---|
| M4.1 — Inquiry readiness and safe extraction boundary | R1-010, REQ-01…04. Review current public/guest submission and staff list/detail, assignment, comments, attachment state and anti-spam; close verified gaps only. Specify and implement an additive, default-deny extraction admission policy distinct from staff download. | Frozen API/permissions preserved; exact source identity, state and authorization are checked before opening bytes; unauthorized, changed, revoked or uncertain sources fail closed. Synthetic runtime tests of access, replay, quarantine and audit; no enablement of real collection, scanner or downloads. |
| M4.2 — Specification extraction | R1-011, SPEC-01…02, REQ-04. Isolated Python CSV/XLSX/text PDF candidate extractor; typed and versioned result with preserved filename-independent document reference, source coordinates, original text/fields, hierarchy and explicit warnings; NestJS persists only staged candidate outputs. | Generated multi-sheet XLSX, CSV quoting/encoding and text PDF fixtures; invalid, encrypted, scan-only, resource-limit, unsupported and partial input lead to explicit warnings/manual review, never fabricated rows. Original bytes unchanged; limits, timeout, isolation and no cross-tenant exposure. |
| M4.3 — Exact identity and review | R1-012, SPEC-03…04, decisions 27, 61, 62. Match exact confirmed SKU + identity context; show unrecognized/ambiguous rows for staff review. Reversible duplicate proposals with lineage and exact quantities/units. | Confusable part numbers/modifications and missing identity do not auto-link; original row links and section quantities survive grouping/ungrouping. Manual engineer substitutions only, with reason and history. No auto-functional analogue. |
| M4.4 — Engineering revision lifecycle | R1-013, SPEC-05…06, decisions 36, 37, 97. Revisioned specification, questions/comments, assigned engineer, manual technical approval and traceability. | Unauthorized approval rejected. Approval records exact revision, actor/time; technical edits create a new revision and require review; old revision and provenance remain unchanged. No approval inferred from tests, import, or matching. |
| M4.5 — Integrated acceptance / M5 handoff | Guest-to-engineer path on generated fixtures, staff workspace and versioned contract handoff to costing. No costing or quote implementation. | E2E-01,07,08,09,17,19; applicable earlier regression cases. Verify exact PR HEAD and merged main CI, review, migration preservation, privacy/ACL and recoverability. Document limitations and remaining external activation gates. |

## File boundaries

- Web: `apps/web/src/app/request-quote/`, `apps/web/src/app/staff/inquiries/` (existing workflows, avoid duplication).
- NestJS: `apps/api/src/inquiries/`, `apps/api/src/storage/`, existing identity, permissions and audit. New extraction capability must not bypass these ownership boundaries.
- Ingestion: add an isolated specification extraction module and tests under `services/ingestion/`; do not reinterpret supplier/catalog import semantics for client specifications.
- Shared foundations: Prisma migrations/schema, generated OpenAPI/DTO/RBAC contracts are single-writer surfaces. Freeze changes and verify migration/order and backward compatibility before implementation.
- Existing runtime and browser checks: R1-010B, R1-010C, R1-010D/SEC-API, inquiry schema/contract and upload/private storage tests. Add focused extraction, matching and engineering tests alongside the new implementation.

## Delivery policy and completion

One active delivery branch and one substantive vertical slice at a time. No empty branches or accumulation of draft PRs. Before the next slice, finish the current PR, verify current exact-HEAD and merged-main checks (and independent read-only review for high-risk changes), merge only through normal protected GitHub flow, and clean up only task-owned merged artifacts and branches where supported. If an external gate blocks delivery, record the exact blocker and retain one recoverable branch; never force a merge, bypass security, or delete foreign resources.

For each slice record baseline SHA, requirement IDs, frozen contracts, changed paths, actual checks/results, review findings, PR/merge SHA, cleanup and exactly one next action. No unexecuted tests or historical evidence labeled as current PASS. Source of truth is the versioned repo and exact CI evidence. Use dependency graphs as navigation aids and confirm links against code and contracts.

## Initial checkpoint

- Task: M4.1 / baseline reconnaissance
- Delivery: AUTO_MERGE only within approved scope, REVIEW_REQUIRED for unapproved contracts, risky operations or scope changes under AGENTS.md.
- Verified at baseline: GitHub default branch, SHA, tree, open PR overlap and relevant committed documentation inspected. At inspection the baseline FULL CI was still running. No fresh runtime/independent acceptance performed.
- Next: refresh main and open PR state, audit current inquiry exact-original access/eligibility and write a versioned extraction-admission contract plus focused synthetic denial tests before any positive extraction path.
