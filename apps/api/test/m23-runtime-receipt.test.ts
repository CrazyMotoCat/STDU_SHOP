import { describe, expect, it } from 'vitest';
import { requireM23RuntimeReceipt } from '../scripts/m23-runtime-receipt.mjs';

const sha = 'a'.repeat(40);
const foreign = 'b'.repeat(40);
const line = (value: unknown) =>
  'M23_CROSS_RUNTIME_PASS ' + JSON.stringify(value);
const plain = line({ checkoutSha: sha });
const open = '\u001b[22m\u001b[39m';
const end = '\u001b[0m';
const colored = open + plain + end;
const check = (output: string) => requireM23RuntimeReceipt(output, sha);

describe('M23 captured runtime receipt', () => {
  it.each([
    plain,
    'stdout | suite\n' + plain + '\n Test Files 1 passed (1)',
    'stdout | suite\r\n' + colored + '\r\n Test Files 1 passed (1)',
    '\u001b[90mstdout | suite\n' + colored + '\n Test Files 1 passed (1)',
  ])('accepts a single standalone current-checkout receipt', (output) => {
    expect(() => check(output)).not.toThrow();
  });

  it.each([
    '',
    ' Test Files 1 skipped (1)',
    'not a receipt: ' + colored,
    ' ' + colored,
    plain + '\n' + colored,
    colored + '\n' + open + 'M23_CROSS_RUNTIME_PASS {invalid' + end,
    plain + '\n' + line({ checkoutSha: foreign }),
  ])('rejects absent, unanchored, or ambiguous receipts', (output) => {
    expect(() => check(output)).toThrow('Missing unique M23 runtime receipt');
  });

  it.each([
    'M23_CROSS_RUNTIME_PASS {invalid',
    colored + ' unexpected trailing text',
  ])(
    'rejects malformed receipt JSON without exposing its contents',
    (output) => {
      expect(() => check(output)).toThrow('Malformed M23 runtime receipt.');
    },
  );

  it.each([
    line(null),
    line([]),
    line({}),
    line({ checkoutSha: foreign }),
    open + line({ checkoutSha: foreign }) + end,
  ])('rejects a receipt not identifying the exact local checkout', (output) => {
    expect(() => check(output)).toThrow(
      'M23 runtime receipt does not identify this checkout.',
    );
  });
});
