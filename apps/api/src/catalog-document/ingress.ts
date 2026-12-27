import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { StaffError } from '../identity/errors.js';
import { strictJson } from './strict-json.js';
export const MAX_JSON = 131072;
export const isCat03Path = (p: string) =>
  /^\/v2\/(?:staff|public)\/catalog\/products(?:\/|$)/i.test(p);
export const isCat03Upload = (p: string) =>
  /^\/v2\/staff\/catalog\/products\/[^/]+\/document-files\/?$/i.test(p);
const raw = express.raw({ type: () => true, limit: MAX_JSON, inflate: true });
export function cat03Ingress(req: Request, res: Response, next: NextFunction) {
  if (!isCat03Path(req.path)) return next();
  if (
    req.method === 'HEAD' &&
    /^\/v2\/staff\/catalog\/products\/[^/]+\/document-files\/[^/]+\/content\/?$/i.test(
      req.path,
    )
  ) {
    res.setHeader('Allow', 'GET');
    return res.status(405).end();
  }
  if (!['POST', 'PUT'].includes(req.method)) return next();
  if (req.method === 'POST' && isCat03Upload(req.path)) return next();
  const ct = (req.headers['content-type'] ?? '').split(';');
  if (
    ct.shift()?.trim().toLowerCase() !== 'application/json' ||
    ct.length > 1 ||
    ct.some((c) => !/^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/i.test(c))
  )
    return next(new StaffError('UNSUPPORTED_MEDIA_TYPE'));
  return raw(req, res, (err?: { status?: number }) => {
    if (err)
      return next(
        new StaffError(
          err.status === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'VALIDATION_ERROR',
        ),
      );
    try {
      if (!Buffer.isBuffer(req.body)) throw Error();
      req.body = strictJson(req.body);
    } catch {
      return next(new StaffError('VALIDATION_ERROR'));
    }
    return next();
  });
}
