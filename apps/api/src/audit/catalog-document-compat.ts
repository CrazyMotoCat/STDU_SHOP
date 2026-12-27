/** Exact frozen CAT-03 V2 actions; never exclude other legacy events. */
export const CATALOG_DOCUMENT_AUDIT_ACTIONS = [
  'catalog.document.uploaded',
  'catalog.document.eligibility_finalized',
  'catalog.document.draft_bound',
  'catalog.document.publication_attested',
  'catalog.document.revoked',
  'catalog.document.permissions_initialized',
] as const;
