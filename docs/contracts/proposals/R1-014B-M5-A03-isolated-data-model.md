# R1-014B — isolated A03 margin control (development witness)

**Scope:** accepted A/C synthetic development contract only. This profile
extends exact A01/P/C/L native history with immutable margin checks and one
financial decision per below-threshold check. It is not commercial readiness,
quote approval/issue, real thresholds, production or release authority.
B (actual M3), D (whole-inquiry M4), E (real settings/data/operations) and
A04 remain separately blocked. Full-domain state remains `INCOMPLETE` even
when synthetic margin control is satisfied.

Authority: [owner development approval](../R1-014B-015-016-AC-development-approval.md)
and [exact original approved draft](R1-014B-015-016-working-data-api-rbac-draft1.md.gz).
Reuse the exact reviewed A03 rational witness, not a second application
arithmetic engine. Earlier immutable rows, receipts, and snapshots are never
backfilled with a synthetic threshold or approval.

## Ownership and duty

Installation 06 accepts only a verified owned loopback PostgreSQL/Redis
fixture, exact 05 schema preimage and prior marker, quiescent old writers,
and atomic isolated schema/profile fencing. Ordinary Prisma migrations,
production AppModule, permissions registry, M4 and FROZEN contracts stay
unchanged. Both fresh and previously connected older runtime profiles fail
against the upgraded marker. Runtime is least-privilege; fixture authority
cannot rewrite sealed facts or financial history. The actual transaction,
including denied audit, verifies the DB role and new marker.

Existing native R1-002 session/CSRF/origin/permission checks and inquiry
assignment remain authoritative, rechecked inside each operation. Create,
successor and calculate retain assigned-manager write scope. The additional
isolated `pricing.margin.decide` is separate from costing.write/calculate:
a financial actor must have this specific grant, pricing.costings.read,
all five source read rights and native current inquiry read scope
(read_all, or read_assigned and current assigned engineer/manager).
An assigned manager without the explicit independent financial grant
cannot decide. A granted financial reader need not be the assigned manager.
Exact historical replay rechecks current actor/session/action and object
scope before returning the original acknowledgement. It never renews authority.

## Independent sealed facts and exact immutable model

Fixture owner seals one current required scope-set version for the exact
technical basis, seller/profile, cost basis, C composition plan, and L pricing
plan. It contains ordered nonempty LINE/SECTION/WHOLE scopes (maximum 65)
with exact sales-line membership, source evidence, original confirmation
and finite native UTC-microsecond validity. LINE is one line, SECTION has
exact sealed section membership, WHOLE equals all sealed sales lines.
Overlapping/non-additive views are never invented or aggregated into
economic scope. There is one current independently sealed policy per
required scope. It has an exact reduced nonnegative minimum margin fraction
less than one, evidence, original actor/time and finite validity. A partial
or alternate manager-chosen subset cannot dilute the required set.
Retirement is one-way; future or expired confirmations and stale policies
cannot authorize new work.

Every new draft has margin profile `A03_MARGIN_V1` and one immutable
m_draft_input. Create starts explicit UNKNOWN. Successor supplies complete
P/C/L decisions and either UNKNOWN or SELECT_POLICY_SET. Selection requires
explicit C/L plan, exact scope and policy refs for every required scope,
evidence and reason, server-generated receipt IDs and actual manager/time;
no client threshold, economics, actor, timestamps or check IDs.
The materialized snapshot retains original sealed source separately from
new adoption, exact parent/current draft and a canonical digest.
No silent transfer of old receipt, rejection, or exception to new version.
Native child bindings retain the full exact scope identities.

The actual calculation uses the unchanged P/C/L subproofs plus M result,
one immutable new calculation ID and initial assessment. Exact costs are
rational sums of distinct allocated sales-line components. Net is the sum
of authoritative **rounded BASE minor units** after discount divided by
the confirmed money-scale factor, not gross or customer tax. Profit =
net minus cost, margin = profit/net, markup = profit/cost (undefined
denominator remains null). Signed exact fractions are reduced; equality
with threshold passes. Incomplete sales or UNKNOWN selection never
manufactures a check; zero revenue produces UNDEFINED, not approval.
No actual thresholds, treatment, pricing or financial defaults are inferred.
Each check binds exact calc identity, algorithm, native calculation time,
sales input digest, policy-selection digest, policy and binding receipt,
scope membership, price/currency/basis and exact rational terms. The check
digest covers the entire immutable record except itself. The native
database independently verifies exact input, arithmetic and child rows.

An initial assessment and all later compact assessments are append-only.
Every decision has exactly one historical BELOW_THRESHOLD check,
same current draft/calc/policy/checkDigest and prior assessment/version,
actual actor/time/reason and APPROVE or REJECT. PASS and UNDEFINED cannot
receive an exception. Exactly one final decision per check; concurrent
new keys with same expected generation admit one operation. Rejection
remains history and blocks that check; intentional new calculation under
a new key makes a fresh independent check, even for equal economics.
A decision does not rerun or overwrite persisted P/C/L/calculation rows.
The service recomputes the original pinned input only to verify immutable
checks and derive the next compact assessment. It advances the root
command generation and assessment pointer (not the draft ordinal or
calculation ID), inserts one command receipt and one closed audit. A new
draft clears both current calculation and assessment pointers. A new
calculation replaces the current pointer with a new immutable result.
All historical pre-06 rows retain original generations and acknowledgements.

## Transaction, read projection and evidence

Use advisory idempotency lock, existing native actor/role/session locks,
inquiry/root, then P sources in exact order, C economic/sellable/plan,
L profile/catalog/rules/discount/plan, M scope set and sorted policies.
One final native UTC-microsecond decision instant after all source locks,
plus conservative native final seal. Every current source is verified
against the exact immutable input; amounts cannot silently refresh.
All child rows, root CAS, command receipt and finite audit success are
atomic. Failure at the result, assessment, decision or audit boundary
rolls back completely. Audit carries only closed reference/count/outcome
metadata, no money or raw reason.

The full source-gated candidate GET has at most one exact current complete
scope set and 65 policies (aggregate 8 MiB bounded). Full draft/calc reads
expose immutable exact snapshots and previous algorithm/input-digest
proof refs only to all source rights; reduced projection physically omits
private fields, counts and inferential status. The new assessment history
GET is full-source-only: at most 66 immutable assessment rows and 65
decision rows; aggregate bounded (no partial response). Currentness is
an ephemeral read-only overlay. SUPERSEDED or RECALCULATE_REQUIRED
means marginControlSatisfied false and no applicable decision references,
while historical state remains byte/semantic invariant. No old profiles
gain an assessment history. Native session/CSRF/origin, strict duplicate-key
JSON, closed small request shapes, exact ETag and UUID idempotency are
preserved. New writes need the explicit A03 grammar; historical A01/P/C/L
requests are only exact current-authorized replay.

Acceptance requires actual owned native PostgreSQL/Redis/Nest history and
old-profile refusal, independent rational oracle, separate finance role,
exact scope/cost/net/margin/threshold checks, UNKNOWN/partial and undefined,
rejection/recalculation, stale-currentness, concurrent OCC and idempotency,
native expiry crossing, late decision/assessment/audit rollback/retry,
restart and strict source projection. Distinct local source/native/pure,
hosted CI and exact post-main gates are required. No test result authorizes
real M3/M4, real policy configuration, readiness or quote issuance.
