import { describe, expect, it } from 'vitest';
import {
  isSourceOnlySheet,
  mergeImportRuns,
  readImportRunPage,
} from './run-list-page';

const run = (id: string, version = 1) => ({
  id:
    '00000000-0000-4000-8000-' +
    [...id]
      .map((c) => c.charCodeAt(0).toString(16))
      .join('')
      .padStart(12, '0'),
  state: 'SOURCE_READY',
  version,
  mappingVersion: 0,
});
const page = (data: unknown, nextCursor: unknown) => ({
  data,
  meta: { nextCursor },
});

describe('import journal continuation', () => {
  it('accepts a bounded page and explicit terminal cursor', () => {
    const first = Array.from({ length: 100 }, (_, i) => run(String(i)));
    expect(readImportRunPage(page(first, 'aBc_1-2'), null, new Set())).toEqual({
      data: first,
      nextCursor: 'aBc_1-2',
    });
    expect(readImportRunPage(page([], null), 'aBc_1-2', new Set())).toEqual({
      data: [],
      nextCursor: null,
    });
  });
  it('rejects missing, invalid, repeating and empty nonterminal pages', () => {
    for (const bad of [
      { data: [run('a')], meta: {} },
      page([run('a')], ''),
      page([run('a')], 'invalid&cursor'),
      page([run('a')], 'a'.repeat(257)),
      page([run('a')], 'prior'),
      page([run('a')], 'current'),
      page([], 'another'),
      page(
        Array.from({ length: 101 }, () => run('a')),
        null,
      ),
      page([{ ...run('a'), version: '1' }], null),
      page([{ ...run('a'), id: '../private' }], null),
      page([{ ...run('a'), version: 0 }], null),
      page([{ ...run('a'), mappingVersion: -1 }], null),
    ]) {
      expect(() =>
        readImportRunPage(bad, 'current', new Set(['prior'])),
      ).toThrow();
    }
  });
  it('does not duplicate rows or replace newer versions with stale copies', () => {
    expect(
      mergeImportRuns(
        [run('a', 2), run('b')],
        [run('a'), run('b', 2), run('c')],
      ),
    ).toEqual([run('a', 2), run('b', 2), run('c')]);
  });
});

describe('source-only sheet selection', () => {
  it('derives only actual ignored rows and lets explicit local choice win', () => {
    const rows = [
      { sheetIndex: 0, candidateState: 'NEW' },
      { sheetIndex: 1, candidateState: 'IGNORED' },
      { sheetIndex: 2, candidateState: 'INVALID' },
    ];
    expect(isSourceOnlySheet(0, rows, {})).toBe(false);
    expect(isSourceOnlySheet(1, rows, {})).toBe(true);
    expect(isSourceOnlySheet(2, rows, {})).toBe(false);
    expect(isSourceOnlySheet(1, rows, { 1: false })).toBe(false);
    expect(isSourceOnlySheet(2, rows, { 2: true })).toBe(true);
  });
});
