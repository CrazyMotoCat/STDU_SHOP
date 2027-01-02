import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { strictJson } from '../../../src/content/json.js';
import { StaffError } from '../../../src/identity/errors.js';

const Q_PATH = /^\/v1\/staff\/quotes(?:\/|$)/i;
const raw = express.raw({ type: () => true, limit: 65536, inflate: false });
const singleHeaders = new Set([
  'cookie',
  'origin',
  'x-csrf-token',
  'if-match',
  'idempotency-key',
  'content-type',
  'content-encoding',
  'content-length',
  'transfer-encoding',
]);
export function qIngress(req: Request, res: Response, next: NextFunction) {
  if (!Q_PATH.test(req.path)) return next();
  const seen = new Set<string>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const header = req.rawHeaders[i]!.toLowerCase();
    if (singleHeaders.has(header)) {
      if (seen.has(header)) return next(new StaffError('VALIDATION_ERROR'));
      seen.add(header);
    }
  }
  if (req.method !== 'POST') return next();
  if (
    req.headers['content-encoding'] &&
    req.headers['content-encoding'] !== 'identity'
  )
    return next(new StaffError('UNSUPPORTED_MEDIA_TYPE'));
  if (
    typeof req.headers['content-type'] !== 'string' ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
      req.headers['content-type'],
    )
  )
    return next(new StaffError('UNSUPPORTED_MEDIA_TYPE'));
  return raw(req, res, (error?: { status?: number; type?: string }) => {
    if (error)
      return next(
        new StaffError(
          error.status === 413
            ? 'FILE_TOO_LARGE'
            : error.status === 415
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
