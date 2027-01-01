import { stripVTControlCharacters } from 'node:util';

const prefix = 'M23_CROSS_RUNTIME_PASS ';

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
    receipt.checkoutSha !== checkoutSha
  )
    throw new Error('M23 runtime receipt does not identify this checkout.');
}
