import { describe, expect, it } from 'vitest';
import { isolatedPdfTechnical } from '../src/specification-admission/profile.js';

describe('isolated retained PDF technical route installation, not authority', () => {
  const valid = {
    APP_ENV: 'development',
    NODE_ENV: 'test',
    M46_ISOLATED_SCAN: 'v1',
    M46_PDF_POSITIVE: 'sealed-synthetic-v1',
    M46_PDF_EXTRACTION: 'sealed-synthetic-v1',
    M46_PDF_TECHNICAL: 'sealed-synthetic-v1',
  };
  it('requires all exact explicit flags and rejects mutually exclusive/control/ambient roles', () => {
    expect(isolatedPdfTechnical(valid)).toBe(true);
    for (const key of Object.keys(valid)) {
      const wrong = { ...valid };
      delete wrong[key as keyof typeof valid];
      expect(isolatedPdfTechnical(wrong)).toBe(false);
      expect(isolatedPdfTechnical({ ...valid, [key]: 'other' })).toBe(false);
    }
    for (const key of [
      'M46_PDF_POSITIVE_CONTRACT_TEST',
      'M46_PDF_TECHNICAL_WORKFLOW_CONTROL',
      'M46_PDF_TECHNICAL_PROOF_OWNER_URL',
      'M46_PDF_DB_DRY',
      'M46_PDF_DB_CONTRACT_TEST',
      'M46_HANDOFF_ISOLATED',
      'M46_FINAL_ISOLATED',
      'SEC_API_02_SYNTHETIC_SCAN_ENABLED',
      'PGHOST',
      'PGOPTIONS',
    ]) {
      expect(isolatedPdfTechnical({ ...valid, [key]: 'active' })).toBe(false);
    }
  });
});
