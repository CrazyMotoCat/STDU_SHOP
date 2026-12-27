import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { strictJson } from './json.js';
import { StaffError } from '../identity/errors.js';
export const CONTENT_BODY_LIMIT = 131072;
export const CONTENT_ROBOTS = 'noindex, nofollow';
export function isContentPath(path: string) {
  return /^\/v1\/(?:public|staff)\/content(?:\/|$)/i.test(path);
}
const raw = express.raw({
  type: () => true,
  limit: CONTENT_BODY_LIMIT,
  inflate: true,
});
/** Installed after request id/boundary headers and BEFORE the global express.json parser. */
export function contentIngress(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!isContentPath(req.path)) return next();
  res.setHeader('X-Robots-Tag', CONTENT_ROBOTS);
  if (/^\/v1\/public\/content\/[^/]*%/i.test(req.path))
    return next(new StaffError('NOT_FOUND'));
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return next();
  const contentType = (req.headers['content-type'] ?? '').split(';');
  const media = contentType.shift()?.trim().toLowerCase();
  const badCharset = contentType.some(
    (v) =>
      /^\s*charset\s*=/i.test(v) &&
      !/^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/i.test(v),
  );
  if (media !== 'application/json' || badCharset)
    return next(new StaffError('UNSUPPORTED_MEDIA_TYPE'));
  return raw(req, res, (error?: { status?: number; type?: string }) => {
    if (error)
      return next(
        new StaffError(
          error.status === 413 || error.type === 'entity.too.large'
            ? 'FILE_TOO_LARGE'
            : error.status === 415 || error.type === 'encoding.unsupported'
              ? 'UNSUPPORTED_MEDIA_TYPE'
              : 'VALIDATION_ERROR',
        ),
      );
    try {
      if (!Buffer.isBuffer(req.body)) throw new Error('Missing JSON body');
      req.body = strictJson(req.body);
    } catch {
      return next(new StaffError('VALIDATION_ERROR'));
    }
    return next();
  });
}
