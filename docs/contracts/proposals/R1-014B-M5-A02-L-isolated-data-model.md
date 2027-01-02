# R1-014B — isolated A02-L sales arithmetic (development witness)

**Scope:** the accepted A/C synthetic development contract only. This profile
extends the exact A02-P/C native PostgreSQL/NestJS contour with typed seller
arithmetic. It is not a product-release or production contract. No real tax
jurisdiction, prices, price provider, customer data or seller finance settings
are admitted. B (actual M3), D (whole-inquiry M4), E (operational/production)
remain separately blocked. A03 actual margin threshold/exception, quote
approval/issue, and readiness are not implemented. The full-domain state is
always `INCOMPLETE`, even when every synthetic sales line is calculated.

Authority: [owner development approval](../R1-014B-015-016-AC-development-approval.md)
and [exact original approved draft](R1-014B-015-016-working-data-api-rbac-draft1.md.gz).
Previous immutable draft/result semantics are preserved: A01, A02-P,
A02-C1/C2; the exact pure A02-L rational arithmetic is reused, not replaced by
floating-point prices or a fabricated margin policy.

## Installation and permissions

Only a newly owned, loopback, disposable test database / Redis fixture and
restricted runtime role can enter the new profile `a02-l-v1`. Installation 05
uses the exact current 04 catalog preimage and prior owned marker, quiescent
writers and atomic DDL; it never runs the owner-only structural probe,
normal Prisma migrations are unchanged and production AppModule never
imports this app. A01/P/C markers are fenced against both fresh and existing
old runtime use. The installer cannot retarget another database or schema.
No production registry, identity, security, permission or FROZEN patch.
The runtime's DB transaction checks the actual 05 marker and role, including
denied-audit transactions; native R1-002 session/CSRF/origin/permission
guards and actual assignment scope are unchanged.

The four existing isolated permissions stay unchanged. Costing reads require
native inquiry read scope, actual assigned-manager writes; calculate also
requires the calculate permission and all source read permissions. Every
procurement choice still requires procurement.select. Composition and seller
pricing choices require all sources, plus normal pricing.costings.write and
read. Source-gated exact old replay rechecks current actor/session/inquiry
rights but returns the original acknowledgement and ETag, not new authority.
A reduced projection does not fetch private plan/source/input/digest/result
money or inferential status. The constant full-domain state remains INCOMPLETE.

## Sealed records and transaction

Fixture owner seals new immutable synthetic seller arithmetic profile
(scale 0–64 and HALF_UP/HALF_EVEN), treatment and price rule versions with
explicit DST scope, catalog membership and canonical digest (one independently sealed current
effective catalog per profile; staged standalone rules are not effective until
explicit catalog replacement; retirement of a sealed 05 version is one-way
and the old catalog fails currentness), a discount plan
with explicit ordered stages and exact per-line allocations, and pricing
plan pinned to exact C composition plan and line quantity/unit context.
All native intervals are finite, UTC microseconds, [from, until). A rule
member may be outside of its validity interval but all members must still
be current; applicable candidates are precisely the valid compatible
unrestricted set. Segment/category/brand applicability is explicitly
NOT_APPLICABLE with evidence; unsupported rule predicates are never inferred.
Selected treatment and price rule evidence pin exact versions. Fixed line or
per-unit rules require matching selling unit and treatment authority (BASE,
TOTAL or BASE_AND_TOTAL); markup and target-margin price formula are price
methods only, not A03 margin approval. Explicit confirmed empty discounts
and UNKNOWN discounts are different. No default treatment, discount,
rounding mode, price rule, currency, rate or catalog. Fixed multi-line
discounts must have exact sealed allocations and consistent known authority;
an unknown target remains incomplete, not redistributed.

New draft versions tagged `A02_C_V1` and `A02_L_V1` preserve the procurement
ordinal/generation rules and atomically add one immutable `l_draft_input`.
Create starts UNKNOWN; successive commands enumerate the complete current
procurement decisions, C adoption, and seller pricing decision. SELECT_PRICING
requires SELECT_PLAN and EXPLICIT sellable coverage. The client supplies only
sealed references, exact acknowledged candidate IDs, reasons, and requested
choices. It never supplies amounts, tax rules, monetary outputs, actors,
clocks, IDs of newly created receipts or a ready flag. The server records
actual manager/time and generates adoption, treatment, rule and discount
receipt IDs bound to the exact new draft. All line decisions are sorted by
canonical UUID; each line occurs exactly once. Unknown statement evidence
identifiers are generated separately from confirmed receipts. The canonical
snapshot stores owner source facts separately from actual adoption facts.
An UNKNOWN C composition has no numerical L input. UNKNOWN pricing with
existing adopted C composition preserves an explicit incomplete L input.
No historical A01/P/C draft magically gains an L policy; new mutations must
carry the full explicit A02-L successor, while exact prior commands/history
remain replayable/readable with present authorization.

The command locks native actor/session/inquiry/root, then P sources in exact
order, C economic/sellable/plan, then L seller profile/catalog/sorted
treatment and price rules/discount/pricing plan. All source validity and
candidate membership are revalidated after locks at one native UTCµs decision
instant, plus native final seal. No new calculation from a stale or changed
selected source. Supplier prices cannot silently refresh old choices. Old
calculation records remain immutable/readable; commands cannot reset a later
generation. Exact request digest/idempotency and OCC preserve one result per
operation and allow intentional recalculation under a new key without changing
the draft ordinal. Late result/projection/command/audit failure rolls back the
entire mutation. One actual common root CAS, one command receipt, and one
closed audit action per calculation; no private money/reason in audit.

Calculate recomputes P and C proof then exact L input through existing pure
rational kernels. The L result must have the identical C subproof, input digest
and immutable version. The native database independently checks typed plan
inputs, exact arithmetic and normalized child projection rows. The
`l_calculation_result` is one-to-one with the common calculation id and exact
P/C results. The historical FULL view shows exact L input/result plus P/C
algorithm/digest references; older FULL outputs remain unchanged. All new
numerical results are synthetic DST. Price method, treatment, running
discounts, authoritative side first and exact line rounding produce
canonical integer minor strings and decimal display strings. Section and
quote-group totals are additive over unique lines, projections non-additive
and overlapping; treatment breakdown preserves exact rule/evidence identity.
Incomplete lines have no price; incomplete complete-scope money is null even
if exact cost is known. Unsupported arithmetic overflow is a closed conflict,
not an approximate amount or persisted fake partial value.

## API boundary and verification

The versioned test-only API keeps all previous narrow costing paths and adds
`GET /v1/staff/costings/:id/pricing-candidates` with exact
costBasisPolicyVersionRef and compositionPlanVersionRef. All candidate
materialization requires full source rights, exact C plan and current scope,
maximum 50 candidates and aggregate 8 MiB including metadata. Preflight
reads only identifiers and conservative byte estimates before materializing
private facts; no partial response on budget denial. Single inputs/results
are also bounded, including native persisted JSONB bounds. Write replies
remain minimal acknowledgements only, no source payload. All unsafe staff
commands use existing session-bound CSRF/origin, strict duplicate-key JSON,
small ingress bound, idempotency UUID, exact If-Match/ETag, and safe stable
HTTP errors. OpenAPI describes the exact initial/unknown/confirmed shapes,
including closed distinct historical projections, no caller-computed money
and incomplete-state coupling; native transaction enforces cross-record
identity and arithmetic beyond JSON Schema.

Acceptance must verify on independently owned actual PostgreSQL/Redis/Nest:
auth/revocation/reassignment, sealed fixture and validity boundary, canonical
old A01/P/C history and acknowledgement replay, exact rational sales and
authority-first rounding variants, ordered/allocated discounts, UNKNOWN and
partial projections, concurrent OCC and idempotency, actual late rollback,
restart durability, existing runtime/fixture least privilege, exact preimage
and old-profile denial. Independent pure arithmetic oracle, native schema proof,
previous profile regressions, exact required hosted CI/post-main and source
review remain separate gates. No local or hosted result alone authorizes live
financial settings, actual M3/M4, commercial use or release.
