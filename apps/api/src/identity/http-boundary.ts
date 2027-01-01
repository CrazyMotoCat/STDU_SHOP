import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { operationalLog, serverRequestId } from '../operational-log.js';
import { StaffError, safeMessage } from './errors.js';
import type { StaffRequest } from './request.js';
import { CONTENT_ROBOTS, isContentPath } from '../content/ingress.js';
import { isCat03Path, isCat03Upload } from '../catalog-document/ingress.js';
import { Cat03Error } from '../catalog-document/errors.js';

@Catch()
export class HttpBoundaryFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<StaffRequest>();
    const response = http.getResponse<Response>();
    const requestId = serverRequestId(request.requestId);
    if (isCat03Path(request.path)) {
      const head = request.method === 'HEAD';
      const known = exception instanceof StaffError ? exception : null;
      const httpError =
        exception instanceof HttpException ? exception.getStatus() : 500;
      const overflow =
        exception &&
        typeof exception === 'object' &&
        'status' in exception &&
        exception.status === 413;
      const error =
        known ??
        new StaffError(
          exception instanceof NotFoundException || httpError === 404
            ? 'NOT_FOUND'
            : overflow && isCat03Upload(request.path)
              ? 'FILE_TOO_LARGE'
              : httpError === 400 || overflow
                ? 'VALIDATION_ERROR'
                : httpError === 415
                  ? 'UNSUPPORTED_MEDIA_TYPE'
                  : 'INTERNAL_ERROR',
        );
      const idem = exception instanceof Cat03Error;
      const code = idem ? 'IDEMPOTENCY_CONFLICT' : error.code;
      const status = idem ? 409 : error.getStatus();
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (status >= 500) operationalLog(code, requestId);
      if (head) {
        response.status(status).end();
        return;
      }
      response.status(status).json({
        code,
        message: idem
          ? 'The idempotency key was used for a different upload.'
          : safeMessage(error.code),
        requestId,
        ...(error.fields?.length ? { fields: error.fields } : {}),
      });
      return;
    }
    const catalogRequest =
      request.path.startsWith('/v1/staff/catalog') ||
      request.path.startsWith('/v1/public/catalog');
    const publicInquiryRequest =
      request.path.startsWith('/v1/public/inquiries') ||
      request.path.startsWith('/v1/public/inquiry-attachments');
    const contentRequest = isContentPath(request.path);
    if (contentRequest) {
      response.setHeader('X-Robots-Tag', CONTENT_ROBOTS);
      if (
        exception instanceof HttpException &&
        !(exception instanceof StaffError) &&
        !(exception instanceof NotFoundException)
      ) {
        const status = exception.getStatus();
        exception = new StaffError(
          status === 400
            ? 'VALIDATION_ERROR'
            : status === 401
              ? 'AUTH_REQUIRED'
              : status === 403
                ? 'FORBIDDEN'
                : status === 404
                  ? 'NOT_FOUND'
                  : status === 409
                    ? 'INVALID_STATE_TRANSITION'
                    : status === 413
                      ? 'FILE_TOO_LARGE'
                      : status === 415
                        ? 'UNSUPPORTED_MEDIA_TYPE'
                        : status === 503
                          ? 'DEPENDENCY_UNAVAILABLE'
                          : 'INTERNAL_ERROR',
        );
      }
    }
    if (
      !request.path.startsWith('/v1/staff') &&
      !catalogRequest &&
      !publicInquiryRequest &&
      !contentRequest
    ) {
      const legacy = exception instanceof HttpException ? exception : null;
      const status = legacy?.getStatus() ?? 500;
      // Readiness polling intentionally reports sanitized dependency failure
      // through its existing 503 body. Do not duplicate every poll in logs.
      if (
        status >= 500 &&
        !(status === 503 && request.path === '/health/ready')
      ) {
        const code =
          status === 503 ? 'DEPENDENCY_UNAVAILABLE' : 'INTERNAL_ERROR';
        operationalLog(code, requestId);
      }
      response.status(status).json(
        legacy?.getResponse() ?? {
          statusCode: 500,
          message: 'Internal server error',
        },
      );
      return;
    }

    const multerCode =
      exception && typeof exception === 'object' && 'code' in exception
        ? (exception as { code?: unknown }).code
        : null;
    const parserType =
      exception && typeof exception === 'object' && 'type' in exception
        ? (exception as { type?: unknown }).type
        : null;
    const parserStatus =
      exception && typeof exception === 'object' && 'status' in exception
        ? (exception as { status?: unknown }).status
        : null;
    const error =
      exception instanceof StaffError
        ? exception
        : exception instanceof NotFoundException
          ? new StaffError('NOT_FOUND')
          : publicInquiryRequest && exception instanceof HttpException
            ? new StaffError(
                exception.getStatus() === 404
                  ? 'NOT_FOUND'
                  : exception.getStatus() === 413
                    ? 'FILE_TOO_LARGE'
                    : exception.getStatus() === 415
                      ? 'UNSUPPORTED_MEDIA_TYPE'
                      : 'VALIDATION_ERROR',
              )
            : multerCode === 'LIMIT_FILE_SIZE' ||
                parserType === 'entity.too.large' ||
                parserStatus === 413
              ? new StaffError('FILE_TOO_LARGE')
              : parserType === 'entity.parse.failed' || parserStatus === 400
                ? new StaffError('VALIDATION_ERROR')
                : null;
    const code = error?.code ?? 'INTERNAL_ERROR';
    const status = error?.getStatus() ?? 500;
    if (error?.retryAfter)
      response.setHeader('Retry-After', String(error.retryAfter));
    if (status >= 500) operationalLog(code, requestId);
    response.status(status).json({
      code,
      message: error ? safeMessage(code) : safeMessage('INTERNAL_ERROR'),
      requestId,
      ...(error?.fields?.length ? { fields: error.fields } : {}),
    });
  }
}

export function installRequestBoundary(
  request: Request,
  response: Response,
  next: () => void,
) {
  const requestId = randomUUID();
  (request as StaffRequest).requestId = requestId;
  response.setHeader('X-Request-Id', requestId);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}
