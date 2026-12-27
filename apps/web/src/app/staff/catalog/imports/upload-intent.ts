// R1-006 upload identity is per actor, exact file bytes/name/MIME and CSV options.
// This client-side identity lives only in the open form; the server remains
// authoritative for normalized request hashes, permissions and replay.
const uploadLimit = 10 * 1024 * 1024;

async function sha256(bytes: BufferSource) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function uploadIdentity(
  file: File,
  csvEncoding: string,
  csvDelimiter: string,
) {
  if (!file.size || file.size > uploadLimit)
    throw new Error('Выберите непустой файл размером не более 10 МиБ.');
  const csv = file.name.toLowerCase().endsWith('.csv');
  const contentSha256 = await sha256(await file.arrayBuffer());
  // Deliberately omit lastModified: reselecting identical bytes with the same
  // submitted metadata/options is still the same unresolved intent.
  const identity = JSON.stringify([
    file.name,
    file.type,
    file.size,
    contentSha256,
    csv ? csvEncoding : null,
    csv ? csvDelimiter || null : null,
  ]);
  // The server sanitizes the leaf filename before deriving its format.
  // Match only the format, not filename spelling (which can be normalized).
  // CSV options below describe exactly what the current form submits.
  const sourceLeaf = Array.from(
    file.name.replace(/^.*[\\/]/, '').normalize('NFC'),
  )
    .filter((character) => {
      const codePoint = character.codePointAt(0)!;
      return codePoint > 0x1f && codePoint !== 0x7f;
    })
    .join('')
    .trim();
  const extension = sourceLeaf.split('.').at(-1)?.toLowerCase();
  const sourceFormat =
    extension === 'csv' ? 'CSV' : extension === 'xlsx' ? 'XLSX' : null;
  return {
    contentSha256,
    fingerprint: await sha256(new TextEncoder().encode(identity)),
    sourceFormat,
    sourceEncoding:
      sourceFormat === 'CSV' ? (csv ? csvEncoding : 'UTF-8') : null,
    explicitDelimiter:
      sourceFormat === 'CSV' && csv ? csvDelimiter || null : null,
  };
}

export async function uploadSessionTag(csrf: unknown) {
  // Canonical unpadded base64url for 32 bytes: the last two pad bits are 0.
  if (
    typeof csrf !== 'string' ||
    !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(csrf)
  )
    throw new Error('Не удалось подтвердить сессию загрузки.');
  // The existing staff CSRF token is bound to the exact staff session. Retain
  // only its digest in memory; the raw token is used only for the current POST.
  return sha256(new TextEncoder().encode(csrf));
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function activeUploadActor(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const profile = value as Record<string, unknown>;
  return typeof profile.id === 'string' &&
    uuid.test(profile.id) &&
    profile.state === 'ACTIVE' &&
    profile.passwordChangeRequired === false
    ? profile.id
    : null;
}

export type UploadScope = { actorId: string; sessionTag: string };
export type UploadIntent = UploadScope & {
  fingerprint: string;
  key: string;
  unresolved: boolean;
  blocked: boolean;
};

export function sameUploadScope(left: UploadScope, right: UploadScope) {
  return left.actorId === right.actorId && left.sessionTag === right.sessionTag;
}

export function sameUploadIntent(
  intent: UploadIntent,
  scope: UploadScope,
  fingerprint: string,
) {
  return sameUploadScope(intent, scope) && intent.fingerprint === fingerprint;
}

export function newUploadIntent(
  scope: UploadScope,
  fingerprint: string,
): UploadIntent {
  return {
    ...scope,
    fingerprint,
    key: crypto.randomUUID(),
    unresolved: false,
    blocked: false,
  };
}

const runStates = [
  'SOURCE_READY',
  'SOURCE_PARTIAL',
  'MAPPED',
  'PREVIEWING',
  'PREVIEW_READY',
  'PREVIEW_PARTIAL',
  'COMPLETED',
  'COMPLETED_WITH_ISSUES',
];
const countFields = [
  'total',
  'sourceInvalid',
  'header',
  'ignored',
  'invalid',
  'ready',
  'applied',
  'held',
  'rejected',
];

function exactRecord(
  value: unknown,
  required: string[],
  optional: string[] = [],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every(
      (key) => required.includes(key) || optional.includes(key),
    )
  );
}

function boundedString(value: unknown, maximum: number) {
  return typeof value === 'string' && Array.from(value).length <= maximum;
}

function integer(
  value: unknown,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function timestamp(value: unknown) {
  if (typeof value !== 'string') return false;
  // The actual server returns Date.toISOString(). Also accept RFC3339
  // offsets/fractional precision, but not calendar rollover or date-only text.
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!;
}

function validIssue(value: unknown) {
  return (
    exactRecord(value, ['field', 'code'], ['message']) &&
    boundedString(value.field, 120) &&
    boundedString(value.code, 64) &&
    (!Object.hasOwn(value, 'message') || boundedString(value.message, 240))
  );
}

function validMeta(value: unknown) {
  return (
    exactRecord(value, ['requestId'], ['pageSize', 'nextCursor']) &&
    typeof value.requestId === 'string' &&
    uuid.test(value.requestId) &&
    (!Object.hasOwn(value, 'pageSize') || integer(value.pageSize, 1, 100)) &&
    (!Object.hasOwn(value, 'nextCursor') ||
      value.nextCursor === null ||
      typeof value.nextCursor === 'string')
  );
}

// R1-006 FROZEN 1.0.0 ImportRunResponse. The same key may return an
// already-progressed run, so permit all frozen states, not just SOURCE_READY.
// A partial/malformed 2xx is NOT a definitive receipt and must retain the key.
type ReceiptExpectation = {
  contentSha256: string;
  sourceFormat: string | null;
  sourceEncoding: string | null;
  explicitDelimiter: string | null;
};
export function validUploadReceipt(
  value: unknown,
  expected: ReceiptExpectation,
) {
  if (
    !exactRecord(value, ['data', 'meta']) ||
    !validMeta(value.meta) ||
    !exactRecord(value.data, [
      'id',
      'state',
      'sourceFormat',
      'sourceEncoding',
      'sourceDelimiter',
      'sourceSha256',
      'originalFilename',
      'parserVersion',
      'uploadedAt',
      'version',
      'mappingVersion',
      'rowCounts',
      'sourceParseIssues',
    ])
  )
    return false;
  const result = value.data;
  const validSource =
    result.sourceFormat === 'CSV'
      ? typeof result.sourceEncoding === 'string' &&
        ['UTF-8', 'WINDOWS-1251'].includes(result.sourceEncoding) &&
        typeof result.sourceDelimiter === 'string' &&
        [',', ';', '\t'].includes(result.sourceDelimiter)
      : result.sourceFormat === 'XLSX' &&
        result.sourceEncoding === null &&
        result.sourceDelimiter === null;
  const counts = result.rowCounts;
  return (
    typeof result.id === 'string' &&
    uuid.test(result.id) &&
    typeof result.state === 'string' &&
    runStates.includes(result.state) &&
    validSource &&
    typeof result.sourceSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(result.sourceSha256) &&
    result.sourceSha256 === expected.contentSha256 &&
    result.sourceFormat === expected.sourceFormat &&
    result.sourceEncoding === expected.sourceEncoding &&
    (expected.explicitDelimiter === null ||
      result.sourceDelimiter === expected.explicitDelimiter) &&
    boundedString(result.originalFilename, 255) &&
    boundedString(result.parserVersion, 32) &&
    timestamp(result.uploadedAt) &&
    integer(result.version, 1) &&
    integer(result.mappingVersion, 0) &&
    exactRecord(counts, countFields) &&
    countFields.every((key) => integer(counts[key], 0)) &&
    Array.isArray(result.sourceParseIssues) &&
    result.sourceParseIssues.length <= 256 &&
    result.sourceParseIssues.every(validIssue)
  );
}
