import assert from 'node:assert/strict';
import test from 'node:test';
import {
  r1002bCases,
  r1002bCaseDigest,
  verifyR1002bCases,
} from '../../apps/api/scripts/r1-002b-case-proof.mjs';

const fixture = () => ({
  success: true,
  numTotalTests: 34,
  numPassedTests: 34,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: [
    {
      name: '/repo/apps/api/test/r1-002b.runtime.test.ts',
      status: 'passed',
      assertionResults: r1002bCases.map((title) => ({
        title,
        status: 'passed',
      })),
    },
  ],
});

test('accepts only the complete exact named R1-002B inventory', () => {
  assert.equal(
    verifyR1002bCases(fixture()),
    `R1_002B_CASES_VERIFIED 34/34 sha256=${r1002bCaseDigest}`,
  );
  const mutations = [
    (f) => {
      f.success = false;
    },
    (f) => {
      f.numPendingTests = 1;
    },
    (f) => {
      f.testResults[0].status = 'failed';
    },
    (f) => f.testResults.pop(),
    (f) => f.testResults[0].assertionResults.pop(),
    (f) => {
      f.testResults[0].assertionResults[0].status = 'skipped';
    },
    (f) => {
      f.testResults[0].assertionResults[0].title =
        f.testResults[0].assertionResults[1].title;
    },
    (f) => {
      f.testResults[0].assertionResults[0].title = 'unrelated passing case';
    },
    (f) => {
      f.testResults[0].name = '/repo/other.test.ts';
    },
  ];
  for (const mutate of mutations) {
    const report = fixture();
    mutate(report);
    assert.throws(() => verifyR1002bCases(report));
  }
});
