import { fits, invalid, wire } from './shapes.js';
export const READ = 'content.pages.read',
  WRITE = 'content.pages.write',
  PUBLISH = 'content.pages.publish',
  AUDIT = 'audit.read';
const guest = [400, 500, 503],
  read = [400, 401, 403, 404, 500, 503],
  write = [400, 401, 403, 404, 409, 413, 415, 500, 503];
export type OpSpec = {
  params: readonly string[];
  permissions: readonly string[];
  audit: string;
  body?: string;
  success: number;
  response: string;
  errors: readonly number[];
  auditHistory?: boolean;
};
const staffMutation = (
  body: string,
  permission: string,
  audit: string,
  create = false,
): OpSpec => ({
  params: [...(create ? [] : ['PageId']), 'Origin', 'Csrf'],
  permissions: [READ, permission],
  audit,
  body,
  success: create ? 201 : 200,
  response: 'PageReceiptResponse',
  errors: write,
});
export const operations = {
  listPublicContent: {
    params: ['PublicKind', 'PageSize', 'Cursor'],
    permissions: [],
    audit: 'none',
    success: 200,
    response: 'PublicContentListResponse',
    errors: guest,
  },
  getPublicContent: {
    params: ['Slug'],
    permissions: [],
    audit: 'none',
    success: 200,
    response: 'PublicContentDetailResponse',
    errors: [400, 404, 500, 503],
  },
  listContentPages: {
    params: ['StaffKind', 'StaffPageSize', 'Cursor'],
    permissions: [READ],
    audit: 'none',
    success: 200,
    response: 'StaffPageListResponse',
    errors: read,
  },
  createContentPage: staffMutation(
    'CreateContentPage',
    WRITE,
    'content.page.created',
    true,
  ),
  getContentPage: {
    params: ['PageId', 'HistoryMode', 'HistoryPageSize', 'Cursor'],
    permissions: [READ],
    audit: 'none',
    success: 200,
    response: 'PageDetailResponse',
    errors: read,
    auditHistory: true,
  },
  saveContentDraft: staffMutation(
    'SaveContentDraft',
    WRITE,
    'content.draft.saved',
  ),
  previewContentDraft: {
    params: ['PageId', 'DraftRevisionId'],
    permissions: [READ],
    audit: 'none',
    success: 200,
    response: 'DraftPreviewResponse',
    errors: [...read, 409],
  },
  publishContentPage: staffMutation(
    'PublishContentPage',
    PUBLISH,
    'content.page.published',
  ),
  withdrawContentPage: staffMutation(
    'WithdrawContentPage',
    PUBLISH,
    'content.page.withdrawn',
  ),
} as const satisfies Record<string, OpSpec>;
export type Op = keyof typeof operations;
export function queryOf(url: string) {
  const i = url.indexOf('?');
  return new URLSearchParams(i < 0 ? '' : url.slice(i + 1));
}
export function parseQuery(op: Op, url: string) {
  const allowed = operations[op].params
    .map((x) => wire.parameters[x]!)
    .filter((x) => x.in === 'query');
  const result = Object.create(null) as Record<
    string,
    string | number | undefined
  >;
  for (const [k, v] of queryOf(url)) {
    const def = allowed.find((x) => x.name === k);
    if (!def || Object.hasOwn(result, k)) invalid();
    const value =
      def.schema.type === 'integer'
        ? /^[1-9][0-9]*$/.test(v) && v.length < 10
          ? Number(v)
          : NaN
        : v;
    if (!fits(def.schema, value)) invalid();
    result[k] = value;
  }
  for (const def of allowed) {
    if (result[def.name] === undefined) {
      if (def.required) invalid();
      result[def.name] = def.schema.default as string | number | undefined;
    }
  }
  return result;
}
