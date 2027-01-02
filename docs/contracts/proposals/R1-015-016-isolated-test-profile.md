# R1-015/016: isolated quotation lab

Status: ISOLATED_SYNTHETIC_ONLY. Owner delegated technical decisions and the
test-only profile on 2027-01-02. This is not a FROZEN production data, HTTP,
permission, tax or delivery contract. No production module imports the lab,
no production migration, grants, real supplier data, customer publication or
real notification is authorized. The M4 handoff is not a quote input: its
eligibleForQuote flag is false. Use explicitly synthetic M5 fixtures only.

## Test decisions

- One versioned package covers one synthetic calculation, one seller and one
  currency. Parts partition its sections exactly once. Never add amounts from
  different calculations. Line/summary/mixed are different views of the same
  sales lines, not extra charges. Currency DST and all seller data are fictional.
- An engineer explicitly approves the fixture technical revision; a distinct
  manager explicitly approves a precise draft version. Editing creates a new
  version, never mutates an approved snapshot. Each seller requires its own
  explicit fictional procurement selection; changing the seller never selects
  an offer or applies someone else's choice. No implicit role, tax or price.
- Approval is not provision. A separate manager action issues a random
  version-bound access token after checking the complete set of parts. Only
  its SHA-256 hash is stored. The old revision stays active until its own
  expiry/revocation or explicit replacement after the whole successor is
  approved and issued. Partial issue cannot replace it.
- Expiry is an explicit timezone-aware instant; at or after it, new public
  actions are denied. Exact replay of an already recorded feedback event is
  idempotent and does not create an order. Reusing an event ID for different
  content is a conflict. An expired/revoked/replaced link does not reveal the
  quote. Staff can inspect immutable history.
- The public JSON, HTML and PDF use the same explicit allowlist projection.
  Internal cost, supplier, margin, audit, credentials and source references
  never appear in recipient output. All text is escaped for HTML/PDF.
- Test server binds loopback only, is opt-in and separate from the production
  app. It uses two independently generated test bearer keys, bounded inputs,
  same-origin browser requests, no CORS, no third-party network. Test persistence
  is an isolated local SQLite file, not a production schema or migration.
  Generated credentials and links are never committed. No real outbound delivery.

## HTTP contract

The isolated server serves the staff lab at /, the recipient page at
/quote/:token and PDF at /quote/:token/pdf. All /api/staff endpoints require
Authorization: Bearer <test key>; the server derives the actor and role.

- GET /api/staff/basis (ENGINEER or MANAGER): technical approval status only.
- POST /api/staff/basis/approve (ENGINEER): approve the exact fixture revision.
- GET /api/staff/state (MANAGER): fixture, staff state, fictional offer menu
  and latest selection per seller. Equipment money is null and calculation
  not ready until that seller has a current explicit selection. The history
  stays visible privately if a selection expires. No stored token hash is returned.
- POST /api/staff/procurement/select (MANAGER): exactly
  `{ sellerId, expectedVersion, offerRevisionId, reason }`. Start at
  `expectedVersion: 0` for each seller. Returns a new immutable local receipt
  with its ID/version (201); conflicts do not change the previous choice.
- POST /api/staff/drafts (MANAGER): LabDraftInput plus the explicit
  `procurementSelectionId` for this seller.
- PUT /api/staff/drafts/:id (MANAGER): expectedVersion plus input as above;
  this creates a new draft version and pins its own procurement receipt.
- POST /api/staff/drafts/:id/approve (MANAGER): { expectedVersion }.
- POST /api/staff/revisions/:id/issue (MANAGER): { partIds: string[] };
  returns { accessId, token, path } once. Only an exact complete set is valid.
- POST /api/staff/revisions/:id/replace (MANAGER): { previousRevisionId }.
- POST /api/staff/revisions/:id/revoke (MANAGER): {}.
- GET /api/public/quotes/:token: PublicQuote, only while access is valid.
- POST /api/public/quotes/:token/feedback: LabFeedbackInput; returns a minimal
  receipt, never internal state. PDF and page use the same PublicQuote.
- Errors: 400 invalid input, 401 missing/invalid test key, 403 wrong role,
  404 unknown/inactive public access, 409 version/state/idempotency conflict.
  Error bodies contain only a stable code, not secrets or internal values.

Types in apps/api/src/quote-lab/types.ts are the single test contract.
The lab demonstrates the approved R1 intent, not live financial authority,
real M4 handoff, production access, real notification delivery or complete R1 RC.

## CALC-01: manually applied fictional procurement

The engineer signs the technical fixture only. A different manager chooses a
specific current fictional offer revision and records a reason. The server,
not the browser, supplies the observed amount, exact unit, eligibility, seller
profile, technical occurrence and unit/basis/FX evidence. Current revisions
are DST 50 or DST 60 per unit for two units; the previous DST 40 revision of
the first offer is retained but ineligible. Sources are valid only in the
fixture interval [2020-01-01, 2100-01-01) UTC. These are not M3 live freshness
rules and no real M4 artifact is accepted. Service (40) and delivery (20)
remain independent fictional section costs. With seller A the complete quote
is DST 240 or 270; with seller B it is DST 264 or 297.

Selecting a source is neither draft creation, commercial approval, issue nor
replacement. Saving a draft explicitly binds the current selection and exact
calculation; first approval revalidates the current source, exact technical
evidence and seller profile in the same SQLite transaction. Changing the
choice does not reprice a draft silently. Saving a new version is mandatory
before its first approval. An approved revision with a genuine receipt can
still be separately issued at its original economics after a new offer was
chosen. It is not replaced until a complete successor is approved, issued
and explicitly substituted. Only the sale projection reaches the recipient;
procurement sources, extended costs, reasons and private receipts do not.

**Existing SQLite labs:** the same application ID, no backfill or schema-table
migration. Opening an existing v1 lab or rejecting a choice does not
rewrite its state or archived PDF. An old issued link remains valid subject
to its original scope/expiry/revocation; historical JSON, hashes and PDF bytes
retain their original meaning. An old draft cannot be newly approved, and an
old receiptless revision cannot receive a new access grant. To proceed, select
a source and save a new explicitly bound version. Only the first successful
choice atomically upgrades both the SQLite user version and the JSON envelope
from 1 to 2 with the new receipt. The old binary refuses the v2 file on open;
even an already-open old process refuses its new envelope on every state read.
Stop the old lab before starting the new one; mixed-version writers are not supported.
No existing draft/revision is backfilled. Roll back using an independent
pre-upgrade copy (new v2 activity stays in its own file), not by changing
the version markers or overwriting the user's existing lab.

## M5-17: isolated historical notification outbox

An actual successful issue in this lab records **two test-only internal facts**,
one for `TEST_EMAIL` and one for `TEST_TELEGRAM`. These labels exercise two
independent simulated channels, not a customer's selected delivery channels.
The opaque event identifies only the issued revision, its original issue
instant, channel, constant kind and deterministic event ID. No access
capability/hash, client address, recipient contact, text, amount, file or
supplier/source is sent or stored in the mock receiver.

The issue transaction commits the access, immutable PDF and both intents
together. Approval, failed issue, duplicate issue, feedback and delivery
attempts cannot create new intents. The receiver is never called by issue.
Unavailability or lost acknowledgement during separate dispatch does not
change any grant, commercial approval, replacement, revision or PDF. An
unavailable database transaction itself must roll back rather than silently
drop intents.

No UI change or real scheduler/transport is introduced:

- GET /api/staff/notifications (MANAGER) returns current staff-only test
  event/attempt views; no public notification endpoint.
- POST /api/staff/notifications/:eventId/attempt (MANAGER), exactly `{}`,
  claims one durable attempt and executes the explicitly injected local mock.
  The normal CLI has no receiver; the attempt returns 503
  NOTIFICATION_RECEIVER_DISABLED without a claim. Runtime tests explicitly
  inject the separate `LabNotificationReceiver` SQLite file; neither a URL
  nor a real channel setting can be supplied by HTTP.
- The mock has fixed simulated outcomes: temporary outage, acceptance with
  lost acknowledgement and acceptance. The receiver commits an idempotency
  key/digest before acknowledgement; a restart preserves its deduplication
  record. The sender retains started/completed/expired attempts with stable
  results. Retries reuse one event identity and exact payload. A delivered
  replay returns its original result without another attempt. Known failures
  yield 503 NOTIFICATION_UNAVAILABLE or NOTIFICATION_ACK_UNKNOWN only after
  recording the attempt; other state/lease conflicts yield 409.
- A claim has a 30-second test lease, a one-second delay after known failure
  or unknown acknowledgement, and at most five attempts. An interrupted
  lease is recovered only at/after expiry and its old completion is fenced.
  At an expired fifth unfinished lease the view is exhausted; an explicit
  attempt records its final lease expiry without another receiver call.
  Exhaustion remains inspectable; there is no silent reset, automatic
  delivery, live SLA or escalation policy. The lab bounds the outbox
  (4096 events and the existing 8 MiB state cap) and the separate receiver
  store (16384 unique receipts);
  a local persistence/capacity/integrity failure is not provider outage.
  Late recovery delivers only a **historical internal fact**; revocation/expiry/replacement never gives
  the receiver or recipient new access.

Existing v1/v2 lab databases open without changing their bytes or backfilling
events. The first new successful issue records the prior issuance boundary
and both event intents, atomically raises the database and JSON markers to
v3, and keeps earlier revision/PDF bytes unchanged. The previous binary
cannot read or write v3, including on an already-open connection after
commit. Stop old processes; mixed-version writers are not supported. Use an
independent pre-upgrade copy for rollback, never reset existing data.

The exercise qualifies the synthetic outage/retry/idempotency mechanism
only, not full E2E-18 with a live RFQ, real email/Telegram, users, SLA,
destination policies or production database/RBAC contracts.

## M5-RECOVERY-01: isolated paired restore witness

The acceptance runner also creates a fresh, **disposable synthetic** v3 sender
database and a separate mock receiver database. It renders and issues four
actual quotation revisions, records feedback, replacement, revocation and
expiry, and creates a delivered event, an exhausted channel, a pending event,
a genuinely committed but unacknowledged receiver receipt and an interrupted
lease. It closes both files before sealing their exact bytes together.

The test-only pair helper under `apps/api/test/` verifies both file roles,
SQLite integrity and schema/version markers, immutable source revision/PDF
hashes, exact sender event and receiver receipt relationships and the trusted
pair's two SHA-256 digests and sizes. It requires a populated pair with at
least one acknowledged delivery that matches a receiver receipt. Empty or
unanchored pairs are outside this witness: the lab has no common instance
identity for authenticating independently created empty databases.

The runner creates a sealed backup pair and restores **from that backup** into
new, separately owned, exclusively created files. Missing, swapped, corrupted,
mixed or occupied destinations are rejected before creating either target;
negative checks never operate on an existing user or production database.
A post-preflight I/O interruption is not an atomic two-file restore guarantee;
any incomplete test-owned target stays unused, and no existing file is
overwritten or removed by the helper.
After restoring, the actual lab and local mock open the new files, not the
originals. Active JSON/PDF and archived staff PDFs are byte-identical; old
replaced, revoked and expired access remains inactive. Feedback is
idempotent. A lost acknowledgement and abandoned lease resume using their
original event IDs and receiver digests without another receipt or quotation;
the original interrupted claim cannot complete after the restored retry.
a pending independent event can complete once. Delivery replay cannot create
a new revision, grant, PDF or recipient capability. Original and sealed backup
hashes remain unchanged as the restored independent target advances.

The SHA-256 seal and closure of both test-owned files are fixture conditions,
not a signature, live snapshot protocol, operator backup utility or protection
against a database administrator. No CLI, HTTP route, UI, production backup/
restore policy or shared M6 tooling is introduced. Only the ephemeral
test-owned copies are disposed after verification. This demonstrates narrow
M5 recovery evidence, not RC-09, an M6 restoration exercise, a real customer
database or production release qualification.

## Run the lab

From the repository root, install the locked Node dependencies and Chromium:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm quote:lab
```

Open the loopback URL printed in the terminal. The process prints two random,
short-lived test keys when no keys were supplied in the environment. Connect
the engineer and manager separately. The default database is
`.local/quote-lab/state.sqlite`; `QUOTE_LAB_DB` may select another absolute
lab database path. Existing unmarked files are rejected. Set
`QUOTE_LAB_PORT` to change the loopback port (default 3107). Optional
`QUOTE_LAB_ENGINEER_KEY` and `QUOTE_LAB_MANAGER_KEY` must be distinct
32–128 character base64url strings. Do not put keys or issued links in git.
`QUOTE_LAB_CHROMIUM_PATH` may select a local Chromium executable.

For the real HTTP/browser/PDF/restart, notification mock and paired recovery check, install the locked Python project
and run:

```sh
uv run --project services/ingestion --locked pnpm quote:lab:acceptance
```

The check extracts PDF text with the project's pinned pypdf. It runs only
against a fresh, test-owned temporary database; the normal unit suite does
not require a browser. The dedicated GitHub workflow executes this check on
PRs and main. `GET /api/staff/revisions/:id/pdf` provides the archived
immutable PDF to the test manager after issue. The production API build
explicitly excludes the lab, and the production application never imports it.

The lab is a technical demonstration, not commercial acceptance. Production
data/API/RBAC, actual seller and tax settings, real technical handoff and
client delivery remain separate owner decisions. No M4 files are modified.
