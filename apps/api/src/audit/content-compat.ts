/**
 * R1-018 FROZEN 1.0.0 reader-only compatibility floor.
 * Exclude exactly the new page/initializer actions from the legacy global
 * staff audit projection. No legacy action or ordinary role/revoke audit is
 * hidden, no content writes or permission rows are introduced here.
 */
export const CONTENT_AUDIT_ACTIONS = [
  'content.page.created',
  'content.draft.saved',
  'content.page.published',
  'content.page.withdrawn',
  'content.permissions.initialized',
] as const;
