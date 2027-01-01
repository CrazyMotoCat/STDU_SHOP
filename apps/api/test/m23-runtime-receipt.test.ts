import { describe, expect, it } from 'vitest';
import { requireM23RuntimeReceipt } from '../scripts/m23-runtime-receipt.mjs';

// Exact full receipt emitted by the successful #138 push FULL job
// (53097714950 / 164423485956). The values identify one disposable test run.
const historical = {
  checkoutSha: '96a5c1dd87dffe3ebe26e706b06c1684e73261fb',
  node: 'v24.19.0',
  browser: '156.0.8078.4',
  productId: '553a873f-069f-4ba0-943b-d98d1bd2ebe5',
  slug: 'm23-c5f0a3b7',
  sku: 'TEST-CTRL-001',
  published: '7a844789-bbd5-4b09-a25c-6276f725dd91',
  finalPublished: '2916ef5d-487e-4992-b2ce-c78d7a40ce1d',
  sourceId: 'bef4ae79-1507-4c6f-8c94-d3e203f7ad18',
  runId: 'b012ad9a-17e8-4b46-85c1-3eba192b42a1',
  sourceHash:
    '5cb5b697bb60d2df8b65b5e9aa4443480213af0e35e2e63baf9fe1c684a1a016',
  acceptedRow:
    '1883f1dcb0d44176063df8e9d5b10373945dacab21294d592baba8a198704ec3',
  rejectedRow:
    'fd092a7bd69d4c7f72173baefb25d09b3984e9ace0afd47f2f53f47807339425',
  pendingRow:
    'a8d0f2d1752dbd1137342434629683afd92b35c150aacfc4f8eac3d238194f84',
  sourceCorpus: 'ISOLATED_THREE_ROW_INPUT',
  offerId: 'baa947aa-01de-4ee7-b312-edcf6f7fb534',
  oldRevision: '048ee980-9061-4212-a6ac-ce2423964775',
  revisionId: 'f9addb9b-3b7c-4f03-aa61-4c3cc33744f3',
  purchaseCostBefore: '9731.49',
  purchaseCostAfterExpiry: '1250',
  currency: 'RUB',
  sourceObservedUtc: '2026-11-07T00:00:00.000000Z',
  proposalId: 'c8ebd60e-50d0-4b52-b6d5-227f2b7e9d87',
  catalogCsv: '9d7db5f9-6bfe-471e-8626-efd0f8b0b1ce',
  catalogXlsx: '34a19bd5-e161-4420-9532-2d219c28a5c1',
  catalogPendingRow: 'e9007e3b-692d-4f39-bdf9-f6b16c31262a',
  expiresAt: '2027-01-01T06:08:51.399Z',
  staffFreshness: ['CURRENT', 'STALE'],
  publicPriceBeforeAndAfter: 'ON_REQUEST',
  publicNumericTransition: 'BLOCKED_OD-004A-08',
  publicRfq: 'PUBLIC_HINT_OPENED_NO_SUBMISSION',
  standOwnership: 'OWNER+RUNTIME_DB_AND_SINGLE_USE_REDIS',
  publicDocuments: 'NO_PUBLISHED_PASSPORT',
  browserActions: [
    'preview',
    'accept',
    'apply',
    'reject',
    'guest-list',
    'guest-detail',
  ],
  sourceRunCount: 1,
};
const sha = historical.checkoutSha;
const foreign = 'b'.repeat(40);
const line = (value: unknown) =>
  'M23_CROSS_RUNTIME_PASS ' + JSON.stringify(value);
const plain = line(historical);
const open = '\u001b[22m\u001b[39m';
const end = '\u001b[0m';
const colored = open + plain + end;
const check = (output: string) => requireM23RuntimeReceipt(output, sha);

const requiredFields = [
  'runId',
  'sourceHash',
  'sourceCorpus',
  'acceptedRow',
  'rejectedRow',
  'pendingRow',
  'sourceRunCount',
  'staffFreshness',
  'publicPriceBeforeAndAfter',
  'publicNumericTransition',
  'publicRfq',
  'standOwnership',
  'publicDocuments',
  'browserActions',
] as const;

describe('M23 captured runtime receipt', () => {
  it.each([
    plain,
    'stdout | suite\n' + plain + '\n Test Files 1 passed (1)',
    'stdout | suite\r\n' + colored + '\r\n Test Files 1 passed (1)',
    '\u001b[90mstdout | suite\n' + colored + '\n Test Files 1 passed (1)',
  ])('accepts a single standalone current-checkout receipt', (output) => {
    expect(() => check(output)).not.toThrow();
  });

  it('allows different run and row identities and extra browser evidence', () => {
    expect(() =>
      check(
        line({
          ...historical,
          runId: '61141f47-34cc-44de-8221-0268417c60eb',
          sourceHash: '7'.repeat(64),
          acceptedRow: 'a'.repeat(64),
          rejectedRow: 'b'.repeat(64),
          pendingRow: 'c'.repeat(64),
          purchaseCostBefore: '800',
          purchaseCostAfterExpiry: '900',
          browserActions: [...historical.browserActions, 'guest-rfq'],
        }),
      ),
    ).not.toThrow();
  });

  it.each([
    '',
    ' Test Files 1 skipped (1)',
    'not a receipt: ' + colored,
    ' ' + colored,
    plain + '\n' + colored,
    colored + '\n' + open + 'M23_CROSS_RUNTIME_PASS {invalid' + end,
    plain + '\n' + line({ ...historical, checkoutSha: foreign }),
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
    line({ ...historical, checkoutSha: foreign }),
    open + line({ ...historical, checkoutSha: foreign }) + end,
  ])('rejects a receipt not identifying the exact local checkout', (output) => {
    expect(() => check(output)).toThrow(
      'M23 runtime receipt does not identify this checkout.',
    );
  });

  it.each(['not-a-sha', sha + '\n'])(
    'rejects an invalid checkout identity even if both strings agree',
    (badSha) => {
      expect(() =>
        requireM23RuntimeReceipt(
          line({ ...historical, checkoutSha: badSha }),
          badSha,
        ),
      ).toThrow('M23 runtime receipt does not identify this checkout.');
    },
  );

  it('rejects a receipt with only the exact checkout identity', () => {
    expect(() => check(line({ checkoutSha: sha }))).toThrow(
      'M23 runtime receipt has incomplete or inconsistent evidence.',
    );
  });

  it.each(requiredFields)('rejects missing evidence field %s', (field) => {
    const incomplete = { ...historical } as Record<string, unknown>;
    delete incomplete[field];
    expect(() => check(line(incomplete))).toThrow(
      'M23 runtime receipt has incomplete or inconsistent evidence.',
    );
  });

  it.each([
    ['run id', { runId: 'unknown-run' }],
    ['run id newline', { runId: historical.runId + '\n' }],
    ['source hash', { sourceHash: 'not-a-sha' }],
    ['source hash newline', { sourceHash: historical.sourceHash + '\n' }],
    ['nonisolated input', { sourceCorpus: 'LIVE' }],
    ['malformed accepted row', { acceptedRow: 'x'.repeat(64) }],
    ['newline accepted row', { acceptedRow: historical.acceptedRow + '\n' }],
    ['nonstring rejected row', { rejectedRow: 25 }],
    ['duplicate accepted/rejected', { rejectedRow: historical.acceptedRow }],
    ['duplicate pending/rejected', { pendingRow: historical.rejectedRow }],
    ['duplicate accepted/pending', { pendingRow: historical.acceptedRow }],
    ['zero runs', { sourceRunCount: 0 }],
    ['multiple runs', { sourceRunCount: 2 }],
    ['string count', { sourceRunCount: '1' }],
    ['missing stale state', { staffFreshness: ['CURRENT'] }],
    ['wrong state order', { staffFreshness: ['STALE', 'CURRENT'] }],
    ['additional state', { staffFreshness: ['CURRENT', 'STALE', 'CURRENT'] }],
    ['numeric public price', { publicPriceBeforeAndAfter: '1250' }],
    ['numeric transition allowed', { publicNumericTransition: 'ALLOWED' }],
    ['submitted RFQ', { publicRfq: 'SUBMITTED' }],
    ['unverified ownership', { standOwnership: 'NONE' }],
    ['published passport', { publicDocuments: 'PUBLISHED' }],
    [
      'string browser actions',
      { browserActions: 'preview,accept,apply,reject,guest-list,guest-detail' },
    ],
    [
      'missing independent apply',
      {
        browserActions: historical.browserActions.filter((a) => a !== 'apply'),
      },
    ],
    [
      'duplicate browser action',
      { browserActions: [...historical.browserActions, 'accept'] },
    ],
    [
      'nonstrings in browser actions',
      { browserActions: [...historical.browserActions, null] },
    ],
  ])('rejects inconsistent evidence: %s', (_label, fields) => {
    expect(() => check(line({ ...historical, ...fields }))).toThrow(
      'M23 runtime receipt has incomplete or inconsistent evidence.',
    );
  });
});
