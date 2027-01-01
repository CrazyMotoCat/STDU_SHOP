import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEmptyState } from '../src/quote-lab/domain.js';
import { QuoteLabStore } from '../src/quote-lab/store.js';

describe('isolated quotation lab storage', () => {
  it('persists transactions and immutable PDF bytes across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-quote-lab-test-'));
    const path = join(dir, 'lab.sqlite');
    try {
      let store = new QuoteLabStore(path, createEmptyState);
      try {
        expect(() =>
          store.change((state) => {
            state.audit.push({
              action: 'MUST_ROLL_BACK',
              subjectId: 'x',
              actorId: 'x',
              at: 'x',
            });
            throw new Error('test failure');
          }),
        ).toThrow('test failure');
        expect(store.read().audit).toEqual([]);
        store.change((state) => {
          state.audit.push({
            action: 'TEST',
            subjectId: 'x',
            actorId: 'x',
            at: 'x',
          });
          store.putPdfOnce('revision-1', Buffer.from('%PDF-first'));
          store.putPdfOnce('revision-1', Buffer.from('%PDF-second'));
        });
      } finally {
        store.close();
      }
      store = new QuoteLabStore(path, createEmptyState);
      try {
        expect(store.read().audit.map((entry) => entry.action)).toEqual([
          'TEST',
        ]);
        expect(store.getPdf('revision-1')?.toString()).toBe('%PDF-first');
        expect(store.getPdf('missing')).toBeNull();
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not initialize or overwrite an unrelated file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-quote-lab-foreign-'));
    const path = join(dir, 'foreign.sqlite');
    try {
      writeFileSync(path, 'not a quote-lab database');
      expect(() => new QuoteLabStore(path, createEmptyState)).toThrow();
      expect(readFileSync(path, 'utf8')).toBe('not a quote-lab database');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
