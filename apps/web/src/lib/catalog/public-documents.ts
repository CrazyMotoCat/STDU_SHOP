import type { components } from '@stdu/catalog-client/document-schema';
import { isIP } from 'node:net';
import { catalogTestSiteEnabled } from './test-site-config';

type PublicDocument = components['schemas']['PublicDocument'];
type PublicPassport = Pick<PublicDocument, 'id' | 'displayName'> & {
  href: string;
};
export type PublicPassportState =
  | { kind: 'available'; passports: PublicPassport[] }
  | { kind: 'empty' | 'demo' | 'unconfigured' | 'not-found' | 'unavailable' };

type Env = Readonly<Record<string, string | undefined>>;
const MAX_JSON_BYTES = 256 * 1024;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const allowedKinds = new Set(['PASSPORT', 'SCHEME', 'CERTIFICATE']);
const prefixPattern = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/;
const dnsLabelPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const invalidBaseCharacters = /[\s\p{Cc}\\%?#@]/u;

function validSlug(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug.length <= 160 &&
    slug === slug.trim() &&
    slugPattern.test(slug)
  );
}
function validUuid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length === 36 && uuidPattern.test(value)
  );
}
function plainName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    !/^[\p{White_Space}\uFEFF]|[\p{White_Space}\uFEFF]$/u.test(value) &&
    /[^\p{White_Space}\uFEFF]/u.test(value) &&
    [...value].length <= 240 &&
    !/[\uD800-\uDFFF<>]/u.test(value) &&
    !/\p{Cc}/u.test(value) &&
    !/(?:https?|ftp|file|javascript|data|mailto|tel):|\/\/|!\[|\]\(/i.test(
      value,
    )
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
function fields(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

/** A browser-visible prefix, not the server's private API_INTERNAL_URL. The
 * deployment must explicitly configure a public route. An omitted or malformed
 * value never falls back to localhost, the internal service or a guessed proxy. */
export function publicDocumentBase(
  raw: string | undefined,
  env: Env,
): string | null {
  if (!raw || raw.length > 2048 || invalidBaseCharacters.test(raw)) return null;
  if (raw.startsWith('/')) {
    return prefixPattern.test(raw) ? raw.replace(/\/$/, '') : null;
  }
  // Match the literal authority/path first, before URL normalisation could
  // remove dot segments, change a numeric host or turn backslashes into slashes.
  const match =
    /^(https?):\/\/([A-Za-z0-9.-]+)(?::([1-9]\d{0,4}))?(\/.*)?$/.exec(raw);
  if (!match) return null;
  const [, protocol, hostname, port, path = '/'] = match;
  if (!hostname) return null;
  if (!prefixPattern.test(path) || (port && Number(port) > 65535)) return null;
  const localTest =
    env.APP_ENV !== 'production' &&
    (env.APP_ENV === 'test' ||
      env.APP_ENV === 'development' ||
      env.NODE_ENV === 'development');
  if (protocol === 'http') {
    if (!localTest || hostname !== '127.0.0.1' || !port || Number(port) <= 1024)
      return null;
  } else {
    // Require a public DNS name (not a container service, local DNS or IP
    // literal). A configured HTTPS origin is the only external destination.
    const host = hostname.toLowerCase();
    if (
      host.length > 253 ||
      isIP(host) !== 0 ||
      !host.includes('.') ||
      host.split('.').some((label) => !dnsLabelPattern.test(label)) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/i.test(host)
    )
      return null;
  }
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return null;
    if (
      url.hostname.toLowerCase() !== hostname.toLowerCase() ||
      url.pathname !== path
    )
      return null;
    return url.origin + path.replace(/\/$/, '');
  } catch {
    return null;
  }
}
function listPath(slug: string) {
  return `/v2/public/catalog/products/${slug}/documents`;
}

/** Validate every member of the closed public envelope, including currently
 * unsupported kinds, before constructing any links from the canonical scope. */
export function parsePublicDocuments(
  value: unknown,
  slug: string,
): PublicDocument[] | null {
  if (
    !validSlug(slug) ||
    !fields(value, ['data', 'meta']) ||
    !Array.isArray(value.data) ||
    value.data.length > 100 ||
    !fields(value.meta, ['requestId']) ||
    !validUuid(value.meta.requestId)
  )
    return null;
  const ids = new Set<string>();
  const result: PublicDocument[] = [];
  for (const item of value.data) {
    if (
      !fields(item, ['id', 'kind', 'displayName', 'downloadPath']) ||
      !validUuid(item.id) ||
      ids.has(item.id) ||
      typeof item.kind !== 'string' ||
      !allowedKinds.has(item.kind) ||
      !plainName(item.displayName)
    )
      return null;
    const canonical = `${listPath(slug)}/${item.id}/content`;
    if (item.downloadPath !== canonical) return null;
    ids.add(item.id);
    result.push({
      id: item.id,
      kind: item.kind as PublicDocument['kind'],
      displayName: item.displayName,
      downloadPath: canonical,
    });
  }
  return result;
}
async function boundedJson(response: Response): Promise<unknown> {
  const type = response.headers
    .get('content-type')
    ?.split(';')[0]
    ?.trim()
    .toLowerCase();
  const length = response.headers.get('content-length');
  if (
    type !== 'application/json' ||
    !response.body ||
    (length !== null &&
      (!/^\d+$/.test(length) || Number(length) > MAX_JSON_BYTES))
  ) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) return null;
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Called only after loading a real current V1 product detail; no browser
 * credentials, no persistent cache, no direct byte download on render. */
export async function getPublicPassports(
  slug: string,
  env: Env = process.env,
  fetcher: typeof fetch = fetch,
): Promise<PublicPassportState> {
  if (catalogTestSiteEnabled(env)) return { kind: 'demo' };
  if (!validSlug(slug)) return { kind: 'unavailable' };
  const base = publicDocumentBase(env.NEXT_PUBLIC_API_BASE_URL, env);
  if (base === null) return { kind: 'unconfigured' };
  try {
    const internal = (env.API_INTERNAL_URL || 'http://127.0.0.1:3001').replace(
      /\/$/,
      '',
    );
    const response = await fetcher(new URL(internal + listPath(slug)), {
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return { kind: response.status === 404 ? 'not-found' : 'unavailable' };
    }
    const rows = parsePublicDocuments(await boundedJson(response), slug);
    if (!rows) return { kind: 'unavailable' };
    const passports = rows
      .filter((item) => item.kind === 'PASSPORT')
      .map((item) => ({
        id: item.id,
        displayName: item.displayName,
        href: base + item.downloadPath,
      }));
    return passports.length
      ? { kind: 'available', passports }
      : { kind: 'empty' };
  } catch {
    return { kind: 'unavailable' };
  }
}
