# R1-015/016: isolated quotation lab

Status: ISOLATED_SYNTHETIC_ONLY. Owner delegated technical decisions and the
test-only profile on 2027-01-02. This is not a FROZEN production data, HTTP,
permission, tax or delivery contract. No production module imports the lab,
no production migration, grants, real supplier data, customer publication or
notification is authorized. The M4 handoff is not a quote input: its
eligibleForQuote flag is false. Use explicitly synthetic M5 fixtures only.

## Test decisions

- One versioned package covers one synthetic calculation, one seller and one
  currency. Parts partition its sections exactly once. Never add amounts from
  different calculations. Line/summary/mixed are different views of the same
  sales lines, not extra charges. Currency DST and all seller data are fictional.
- An engineer explicitly approves the fixture technical revision; a distinct
  manager explicitly approves a precise draft version. Editing creates a new
  version, never mutates an approved snapshot. Changing seller selects that
  seller's distinct fixture calculation. No implicit role, tax or price.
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
- GET /api/staff/state (MANAGER): fixture and staff state; token hashes omitted.
- POST /api/staff/drafts (MANAGER): LabDraftInput.
- PUT /api/staff/drafts/:id (MANAGER): { expectedVersion, input: LabDraftInput }.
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
real M4 handoff, production access, notification delivery or complete R1 RC.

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

For the real HTTP/browser/PDF/restart check, install the locked Python project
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
