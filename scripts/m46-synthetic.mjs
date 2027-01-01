// Generated public-domain test data, never read a user-supplied path.
export const csv = Buffer.from(
  'sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n',
  'ascii',
);
export const engineerEmail = 'm46-engineer@example.invalid';
export const engineerId = '46000000-0000-4000-8000-000000000022';
export const documentIdPattern =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const otherEmail = 'm46-other@example.invalid';
export const unsupportedCsv = Buffer.from(
  'sku,quantity,unit\n"MX18",1.25,pcs\n',
  'ascii',
);

export const warningCsv = Buffer.from(
  'sku,quantity,unit\nMX19,not-a-number,pcs\n',
  'ascii',
);
export const readDeniedEmail = 'm46-no-spec-read@example.invalid';
export const catalogAdminEmail = 'm46-catalog-admin@example.invalid';
export const specReaderEmail = 'm46-spec-reader@example.invalid';
export const assignedReaderEmail = 'm46-assigned-reader@example.invalid';
export const noApproveEmail = 'm46-review-only@example.invalid';
