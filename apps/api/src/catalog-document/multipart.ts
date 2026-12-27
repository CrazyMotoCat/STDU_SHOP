import type { Request } from 'express';
import { StaffError } from '../identity/errors.js';
import { MAX_DOCUMENT } from './storage.js';
import { enumOf, invalid, ref } from './validation.js';
export const MAX_MULTIPART = MAX_DOCUMENT + 16384;
let uploads = 0;
export function reserveUpload() {
  if (uploads >= 4) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  uploads++;
  let live = true;
  return () => {
    if (live) {
      live = false;
      uploads--;
    }
  };
}
const tooBig = (): never => {
  throw new StaffError('FILE_TOO_LARGE');
};
const unsupported = (): never => {
  throw new StaffError('UNSUPPORTED_MEDIA_TYPE');
};
const utf8 = (data: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      data,
    );
  } catch {
    return invalid();
  }
};
export function boundaryOf(contentType: string | undefined) {
  const m =
    /^multipart\/form-data\s*;\s*boundary=(?:"([A-Za-z0-9'()+_,./:=? -]{1,70})"|([A-Za-z0-9'()+_,./:=?-]{1,70}))\s*$/i.exec(
      contentType ?? '',
    );
  if (!m) return unsupported();
  const b = m[1] ?? m[2]!;
  if (b.endsWith(' ')) return invalid();
  return b;
}
export async function collect(req: Request) {
  if (
    req.headers['content-encoding'] &&
    req.headers['content-encoding'] !== 'identity'
  )
    return unsupported();
  const length = req.headers['content-length'];
  if (
    length !== undefined &&
    (!/^\d+$/.test(length) || Number(length) > MAX_MULTIPART)
  ) {
    req.resume();
    return tooBig();
  }
  const out = Buffer.allocUnsafe(MAX_MULTIPART);
  let n = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(chunk)) return invalid();
      if (chunk.length > MAX_MULTIPART - n) {
        req.resume();
        return tooBig();
      }
      chunk.copy(out, n);
      n += chunk.length;
    }
  } catch (e) {
    if (e instanceof StaffError) throw e;
    return invalid();
  }
  if (length !== undefined && Number(length) !== n) invalid();
  return out.subarray(0, n);
}
export function parseMultipart(body: Buffer, boundary: string) {
  if (body.length > MAX_MULTIPART) tooBig();
  const start = Buffer.from('--' + boundary + '\r\n'),
    delimiter = Buffer.from('\r\n--' + boundary),
    headerEnd = Buffer.from('\r\n\r\n');
  if (!body.subarray(0, start.length).equals(start)) invalid();
  let i = start.length;
  const found = new Map<string, Buffer>();
  let file: Buffer | undefined;
  for (;;) {
    if (found.size >= 4) invalid();
    const h = body.indexOf(headerEnd, i);
    if (h < 0 || h - i > 8192) invalid();
    const headers = new Map<string, string>();
    for (const line of utf8(body.subarray(i, h)).split('\r\n')) {
      if ([...line].some((c) => c !== '\t' && /\p{Cc}/u.test(c))) invalid();
      const m = /^([A-Za-z0-9-]+):[ \t]*([^\r\n]+)$/.exec(line);
      if (!m) invalid();
      const k = m![1]!.toLowerCase();
      if (
        headers.has(k) ||
        !['content-type', 'content-disposition'].includes(k)
      )
        invalid();
      headers.set(k, m![2]!.trim());
    }
    const disp =
      /^form-data\s*;\s*name="(file|sourceKind|sourceRef|publicationRightsRef)"(?:\s*;\s*filename="([^"\r\n]*)")?$/i.exec(
        headers.get('content-disposition') ?? '',
      );
    if (!disp) invalid();
    const name = disp![1]!;
    if (
      found.has(name) ||
      !['file', 'sourceKind', 'sourceRef', 'publicationRightsRef'].includes(
        name,
      )
    )
      invalid();
    const begin = h + 4;
    let end = body.indexOf(delimiter, begin);
    while (end >= 0) {
      const tail = body.subarray(
        end + delimiter.length,
        end + delimiter.length + 2,
      );
      if (tail.equals(Buffer.from('--')) || tail.equals(Buffer.from('\r\n')))
        break;
      end = body.indexOf(delimiter, end + delimiter.length);
    }
    if (end < 0) invalid();
    const bytes = body.subarray(begin, end);
    if (name === 'file') {
      if (
        disp![2] === undefined ||
        headers.get('content-type')?.toLowerCase() !== 'application/pdf'
      )
        unsupported();
      if (bytes.length > MAX_DOCUMENT) tooBig();
      if (bytes.length === 0) invalid();
      file = bytes;
    } else {
      if (
        disp![2] !== undefined ||
        bytes.length > 240 ||
        (headers.has('content-type') &&
          !/^text\/plain(?:;\s*charset=(?:"utf-8"|utf-8))?$/i.test(
            headers.get('content-type')!,
          ))
      )
        invalid();
    }
    found.set(name, bytes);
    const marker = end + delimiter.length;
    if (body.subarray(marker, marker + 2).toString('ascii') === '--') {
      const rest = body.subarray(marker + 2);
      if (rest.length !== 0 && !rest.equals(Buffer.from('\r\n'))) invalid();
      break;
    }
    i = marker + 2;
  }
  if (!file || found.size !== 4) invalid();
  if (body.length - file!.length > 16384) tooBig();
  return {
    file: file!,
    sourceKind: enumOf(utf8(found.get('sourceKind')!), [
      'OWNED',
      'AUTHORIZED_THIRD_PARTY',
    ] as const),
    sourceRef: ref(utf8(found.get('sourceRef')!)),
    publicationRightsRef: ref(utf8(found.get('publicationRightsRef')!)),
  };
}
export async function uploadParts(req: Request) {
  const b = boundaryOf(req.headers['content-type']);
  return parseMultipart(await collect(req), b);
}
export type UploadParts = ReturnType<typeof parseMultipart>;
