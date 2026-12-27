/** Exact frozen CAT-03 registration rows; old V1 initializer may ignore only
 * this complete, immutable approved additive partition (or none at A). */
export const CATALOG_DOCUMENT_PERMISSION_ROWS = [
  {
    id: 'ca730003-0000-4000-8000-000000000001',
    code: 'catalog.products.documents.v2.read',
    description:
      'Read scoped typed catalog document metadata and eligible bytes',
  },
  {
    id: 'ca730003-0000-4000-8000-000000000002',
    code: 'catalog.products.documents.v2.write',
    description: 'Upload and replace typed draft documents',
  },
  {
    id: 'ca730003-0000-4000-8000-000000000003',
    code: 'catalog.products.documents.v2.approve',
    description: 'Explicitly attest exact rights in V2 publication',
  },
  {
    id: 'ca730003-0000-4000-8000-000000000004',
    code: 'catalog.products.documents.v2.revoke',
    description: 'Terminally revoke typed catalog document',
  },
] as const;
export type RegisteredPermissionRow = {
  id: string;
  code: string;
  description: string;
};
export function exactDocumentRegistration(
  rows: readonly RegisteredPermissionRow[],
) {
  return (
    rows.length === CATALOG_DOCUMENT_PERMISSION_ROWS.length &&
    CATALOG_DOCUMENT_PERMISSION_ROWS.every((expected) =>
      rows.some(
        (row) =>
          row.id === expected.id &&
          row.code === expected.code &&
          row.description === expected.description,
      ),
    )
  );
}
