import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { StaffOperation } from '../identity/authorization.js';
import { StaffError } from '../identity/errors.js';
import {
  CsrfGuard,
  PermissionGuard,
  StaffSessionGuard,
} from '../identity/guards.js';
import type { StaffRequest, StaffPrincipal } from '../identity/request.js';
import { PdfExtractionsService } from './pdf-extractions.service.js';
import {
  emptyCommand,
  specificationLimit,
  specificationPage,
  specificationUuid,
  specificationVersion,
} from './specifications.dto.js';
import { SPEC_EMPTY, specEnvelope } from './specifications.openapi.js';
const KEY = {
  name: 'Idempotency-Key',
  required: true,
  schema: { type: 'string', format: 'uuid' },
} as const;
const MATCH = {
  name: 'If-Match',
  required: true,
  schema: { type: 'string', pattern: '^"(0|[1-9][0-9]{0,8})"$' },
} as const;
function actor(req: StaffRequest): StaffPrincipal {
  if (!req.staff) throw new StaffError('AUTH_REQUIRED');
  return req.staff;
}
function envelope(req: StaffRequest, data: unknown, next?: unknown) {
  return {
    data,
    meta: {
      requestId: req.requestId,
      ...(next === undefined ? {} : { nextCursor: next }),
    },
  };
}
function onlyQuery(query: Record<string, unknown>, keys: string[]) {
  if (Object.keys(query).some((k) => !keys.includes(k)))
    throw new StaffError('VALIDATION_ERROR', [
      { field: 'query', code: 'INVALID' },
    ]);
}
const iqId = (v: string) => specificationUuid(v, 'inquiryId');
const runId = (v: string) => specificationUuid(v, 'runId');
const keyId = (v: unknown) => specificationUuid(v, 'Idempotency-Key');

@ApiTags('staff-pdf-extractions-isolated')
@Controller('v1/staff/specifications/inquiries/:inquiryId')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class StaffPdfExtractionsController {
  constructor(private readonly specs: PdfExtractionsService) {}
  @Post('documents/:documentId/pdf-extractions')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.process',
    csrf: 'STAFF_BOUND',
    audit: 'specification.extraction.started',
  })
  @ApiOperation({ operationId: 'startPdfSpecificationExtraction' })
  @ApiHeader(KEY)
  @ApiHeader(MATCH)
  @ApiBody({ schema: SPEC_EMPTY })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfRun') })
  async extract(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('documentId') doc: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    emptyCommand(body);
    const control = new AbortController();
    const close = () => {
      if (!res.writableFinished) control.abort();
    };
    const aborted = () => control.abort();
    req.once('aborted', aborted);
    res.once('close', close);
    if (req.aborted || res.destroyed) control.abort();
    try {
      return envelope(
        req,
        await this.specs.extract(
          iqId(iq),
          specificationUuid(doc, 'documentId'),
          actor(req),
          keyId(key),
          specificationVersion(version),
          control.signal,
        ),
      );
    } finally {
      req.removeListener('aborted', aborted);
      res.removeListener('close', close);
    }
  }
  @Get('pdf-extractions')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'listPdfSpecificationExtractions' })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 50 },
  })
  @ApiQuery({
    name: 'after',
    required: false,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfRun', 'uuid') })
  async list(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'after']);
    const result = await this.specs.read(
      iqId(iq),
      null,
      actor(req),
      'LIST',
      query.after === undefined
        ? null
        : specificationUuid(query.after, 'after'),
      null,
      specificationLimit(query.limit),
    );
    return envelope(req, result.data, result.nextCursor ?? null);
  }
  @Get('pdf-extractions/:runId')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'getPdfSpecificationExtraction' })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfRun') })
  async detail(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    return envelope(
      req,
      (
        await this.specs.read(
          iqId(iq),
          runId(run),
          actor(req),
          'DETAIL',
          null,
          null,
          50,
        )
      ).data,
    );
  }
  @Get('pdf-extractions/:runId/candidates')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'listPdfSpecificationCandidates' })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 50 },
  })
  @ApiQuery({
    name: 'after',
    required: false,
    schema: { type: 'integer', minimum: 0, maximum: 64 },
  })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfCandidate', 'ordinal') })
  async candidates(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'after']);
    const reply = await this.specs.read(
      iqId(iq),
      runId(run),
      actor(req),
      'ROWS',
      null,
      specificationPage(query.after, 0, 64),
      specificationLimit(query.limit),
    );
    return envelope(req, reply.data, reply.nextCursor ?? null);
  }
  @Post('pdf-extractions/:runId/cancel')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.process',
    csrf: 'STAFF_BOUND',
    audit: 'specification.extraction.cancelled',
  })
  @ApiOperation({ operationId: 'cancelPdfSpecificationExtraction' })
  @ApiHeader(KEY)
  @ApiBody({ schema: SPEC_EMPTY })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfRun') })
  async cancel(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    emptyCommand(body);
    return envelope(
      req,
      await this.specs.cancel(iqId(iq), runId(run), actor(req), keyId(key)),
    );
  }
}
