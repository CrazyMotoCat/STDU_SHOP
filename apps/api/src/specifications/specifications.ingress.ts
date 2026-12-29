import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { strictJson } from '../content/json.js';
import { StaffError } from '../identity/errors.js';
import { isolatedM46 } from '../specification-admission/profile.js';

const raw = express.raw({ type: () => true, limit: 8192, inflate: false });
/** Only the opt-in isolated specification command surface. No global
 * parser/security contract changes; duplicate keys cannot erase decisions. */
export function specificationIngress(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!isolatedM46() || !/^\/v1\/staff\/specifications(?:\/|$)/i.test(req.path))
    return next();
  if (req.method !== 'POST') return next();
  const contentType = req.headers['content-type'];
  if (
    typeof contentType !== 'string' ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
      contentType,
    ) ||
    (req.headers['content-encoding'] !== undefined &&
      req.headers['content-encoding'] !== 'identity')
  )
    return next(new StaffError('UNSUPPORTED_MEDIA_TYPE'));
  const timer = setTimeout(() => req.destroy(), 8000);
  timer.unref();
  const cleanup = () => clearTimeout(timer);
  req.once('close', cleanup);
  return raw(req, res, (error?: { status?: number }) => {
    cleanup();
    req.removeListener('close', cleanup);
    if (error)
      return next(
        new StaffError(
          error.status === 413 ? 'FILE_TOO_LARGE' : 'VALIDATION_ERROR',
        ),
      );
    try {
      if (!Buffer.isBuffer(req.body))
        throw new Error('Invalid specification JSON');
      req.body = strictJson(req.body);
    } catch {
      return next(new StaffError('VALIDATION_ERROR'));
    }
    return next();
  });
}
