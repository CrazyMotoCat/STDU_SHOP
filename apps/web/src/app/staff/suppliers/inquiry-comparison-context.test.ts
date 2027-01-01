import { describe, expect, it } from 'vitest';
import {
  readEquipmentLines,
  sameSubmittedLine,
} from './inquiry-comparison-context';

const inquiry = {
  id: '13f3c647-cebc-46b8-85f6-c9e2d0b72f97',
  publicReference: 'TEST-4071',
};
const baseLine = {
  rawTitle: 'Испытательный выключатель',
  quantity: '2,50',
  unit: 'шт',
};
function read(...rows: (typeof baseLine & Record<string, unknown>)[]) {
  return readEquipmentLines(
    {
      data: { ...inquiry, kind: 'EQUIPMENT', equipmentLines: rows },
    },
    inquiry,
  ).lines;
}

describe('frozen submitted equipment line decoding', () => {
  it('counts Unicode characters instead of UTF-16 units at frozen bounds', () => {
    const title = 'Я'.repeat(499) + '🧰';
    const sku = 'A'.repeat(159) + '🔩';
    expect(read({ ...baseLine, rawTitle: title, originalSku: sku })).toEqual([
      {
        title,
        sku,
        manufacturer: null,
        modification: null,
        quantity: '2,50',
        unit: 'шт',
      },
    ]);
    expect(() => read({ ...baseLine, originalSku: sku + 'A' })).toThrow();
    expect(() => read({ ...baseLine, rawTitle: title + 'Я' })).toThrow();
  });

  it('preserves valid blank, empty, absent and padded source strings', () => {
    const [blank, empty, absent, padded] = read(
      { ...baseLine, originalSku: '   ', modification: '\t' },
      { ...baseLine, originalSku: '', modification: '' },
      baseLine,
      { ...baseLine, originalSku: '  LAB-32B  ' },
    );
    expect(blank?.sku).toBe('   ');
    expect(blank?.modification).toBe('\t');
    expect(empty?.sku).toBe('');
    expect(empty?.modification).toBe('');
    expect(absent?.sku).toBeNull();
    expect(padded?.sku).toBe('  LAB-32B  ');
    expect(sameSubmittedLine(blank!, empty)).toBe(false);
    expect(sameSubmittedLine(empty!, absent)).toBe(false);
  });

  it('does not drop the surrounding lines when an optional field is blank', () => {
    const [first, second] = read(
      { ...baseLine, originalSku: 'TEST-A', quantity: '1' },
      { ...baseLine, originalSku: '  ', manufacturerName: '' },
    );
    expect(first?.sku).toBe('TEST-A');
    expect(second?.quantity).toBe('2,50');
    expect(second?.manufacturer).toBe('');
    expect(sameSubmittedLine(first!, second)).toBe(false);
  });
});
