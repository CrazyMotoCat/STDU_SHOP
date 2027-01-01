import { stripVTControlCharacters } from 'node:util';

const prefix = 'M23_CROSS_RUNTIME_PASS ';
const requiredBrowserActions = [
  'preview',
  'accept',
  'apply',
  'reject',
  'guest-list',
  'guest-detail',
];
const sha256 = (value) =>
  typeof value === 'string' &&
  value.length === 64 &&
  /^[a-f0-9]{64}$/.test(value);
const uuid = (value) =>
  typeof value === 'string' &&
  value.length === 36 &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

function hasRequiredEvidence(receipt) {
  const rows = [receipt.acceptedRow, receipt.rejectedRow, receipt.pendingRow];
  const states = receipt.staffFreshness;
  const actions = receipt.browserActions;
  return (
    uuid(receipt.runId) &&
    sha256(receipt.sourceHash) &&
    receipt.sourceCorpus === 'ISOLATED_THREE_ROW_INPUT' &&
    rows.every(sha256) &&
    new Set(rows).size === rows.length &&
    receipt.sourceRunCount === 1 &&
    Array.isArray(states) &&
    states.length === 2 &&
    states[0] === 'CURRENT' &&
    states[1] === 'STALE' &&
    receipt.publicPriceBeforeAndAfter === 'ON_REQUEST' &&
    receipt.publicNumericTransition === 'BLOCKED_OD-004A-08' &&
    receipt.publicRfq === 'PUBLIC_HINT_OPENED_NO_SUBMISSION' &&
    receipt.standOwnership === 'OWNER+RUNTIME_DB_AND_SINGLE_USE_REDIS' &&
    receipt.publicDocuments === 'NO_PUBLISHED_PASSPORT' &&
    Array.isArray(actions) &&
    actions.every((action) => typeof action === 'string' && action !== '') &&
    new Set(actions).size === actions.length &&
    requiredBrowserActions.every((action) => actions.includes(action))
  );
}

// Vitest may surround console.log's lines with terminal formatting even when
// the parent captures stdout (e.g. GitHub Actions). Strip at the line boundary
// before matching, never accept an arbitrary substring or multiple receipts.
export function requireM23RuntimeReceipt(output, checkoutSha) {
  const receipts = output
    .split(/\r?\n/)
    .map((line) => stripVTControlCharacters(line))
    .filter((line) => line.startsWith(prefix));
  if (receipts.length !== 1)
    throw new Error(
      `Missing unique M23 runtime receipt for this checkout; a skipped suite is not evidence (receipt lines: ${receipts.length}).`,
    );

  let receipt;
  try {
    receipt = JSON.parse(receipts[0].slice(prefix.length));
  } catch {
    // Do not dump captured stdout or an unexpected receipt's content.
    throw new Error('Malformed M23 runtime receipt.');
  }
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    typeof checkoutSha !== 'string' ||
    checkoutSha.length !== 40 ||
    !/^[a-f0-9]{40}$/.test(checkoutSha) ||
    receipt.checkoutSha !== checkoutSha
  )
    throw new Error('M23 runtime receipt does not identify this checkout.');

  // The child has already checked the actual database, identity and amounts.
  // Require its core evidence, not just an anchored current-SHA line; keep
  // variable ID values, monetary values and extra diagnostics out of the gate.
  if (!hasRequiredEvidence(receipt))
    throw new Error(
      'M23 runtime receipt has incomplete or inconsistent evidence.',
    );
}
