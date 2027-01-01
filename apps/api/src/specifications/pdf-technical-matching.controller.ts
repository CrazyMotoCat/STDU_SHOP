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
import { PdfTechnicalMatchingService } from './pdf-technical-matching.service.js';
import {
  decisionCommand,
  emptyCommand,
  selectionCommand,
  specificationGroupId,
  specificationLimit,
  specificationPage,
  specificationUuid,
  specificationVersion,
} from './specifications.dto.js';
import {
  SPEC_DECISION,
  SPEC_EMPTY,
  SPEC_SELECTION,
  specEnvelope,
} from './specifications.openapi.js';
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
function etag(response: Response, data: unknown) {
  const version = (data as { version?: number } | null)?.version;
  if (version !== undefined && Number.isSafeInteger(version))
    response.setHeader('ETag', `"${version}"`);
}
function onlyQuery(query: Record<string, unknown>, keys: string[]) {
  if (Object.keys(query).some((k) => !keys.includes(k)))
    throw new StaffError('VALIDATION_ERROR', [
      { field: 'query', code: 'INVALID' },
    ]);
}
const iqId = (v: string) => specificationUuid(v, 'inquiryId');
const runId = (v: string) => specificationUuid(v, 'runId');
const planId = (v: string) => specificationUuid(v, 'planId');
const keyId = (v: unknown) => specificationUuid(v, 'Idempotency-Key');

@ApiTags('staff-pdf-extractions-isolated')
@Controller('v1/staff/specifications/inquiries/:inquiryId')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class StaffPdfTechnicalMatchingController {
  constructor(private readonly specs: PdfTechnicalMatchingService) {}
  @Post('pdf-extractions/:runId/match-plans')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.match.proposed',
  })
  @ApiOperation({ operationId: 'refreshPdfSpecificationMatchPlan' })
  @ApiHeader(KEY)
  @ApiHeader(MATCH)
  @ApiBody({ schema: SPEC_EMPTY })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async refresh(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    emptyCommand(body);
    const expectedVersion = specificationVersion(version),
      i = iqId(iq),
      r = runId(run),
      a = actor(req);
    // Refresh command identity is the caller's expected VERSION, not a
    // mutable lookup of the latest ID; exact replay keeps the same digest.
    const expectedPlanId = null;
    const data = await this.specs.match(i, r, a, keyId(key), {
      kind: 'REFRESH',
      expectedVersion,
      expectedPlanId,
      body: {},
    });
    etag(res, data);
    return envelope(req, data);
  }
  @Get('pdf-extractions/:runId/match-plans/current')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'getCurrentPdfSpecificationMatchPlan' })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async current(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    const reply = await this.specs.readPlan(
      iqId(iq),
      runId(run),
      null,
      actor(req),
      'HEAD',
      null,
      null,
      1,
    );
    etag(res, reply.data);
    return envelope(req, reply.data);
  }
  @Get('pdf-extractions/:runId/match-plans/:planId')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'getPdfSpecificationMatchPlan' })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async historical(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    const reply = await this.specs.readPlan(
      iqId(iq),
      runId(run),
      planId(pid),
      actor(req),
      'HEAD',
      null,
      null,
      1,
    );
    etag(res, reply.data);
    return envelope(req, reply.data);
  }
  @Get('pdf-extractions/:runId/match-plans/:planId/rows')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'listPdfSpecificationMatchRows' })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 50 },
  })
  @ApiQuery({
    name: 'afterOrdinal',
    required: false,
    schema: { type: 'integer', minimum: 0, maximum: 2048 },
  })
  @ApiOkResponse({ schema: specEnvelope('SpecPdfMatchRow', 'ordinal') })
  async rows(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'afterOrdinal']);
    const reply = await this.specs.readPlan(
      iqId(iq),
      runId(run),
      planId(pid),
      actor(req),
      'ROWS',
      specificationPage(query.afterOrdinal, 0, 2048),
      null,
      specificationLimit(query.limit),
    );
    return envelope(req, reply.data, reply.nextCursor ?? null);
  }
  @Get(
    'pdf-extractions/:runId/match-plans/:planId/rows/:ordinal/catalog-candidates',
  )
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'listPdfSpecificationExactSkuCandidates' })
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
  @ApiOkResponse({ schema: specEnvelope('SpecCatalogMatch', 'uuid') })
  async catalogCandidates(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Param('ordinal') ordinal: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'after']);
    const n = specificationPage(ordinal, 0, 2048);
    if (n < 1) throw new StaffError('VALIDATION_ERROR');
    const reply = await this.specs.readCatalogCandidates(
      iqId(iq),
      runId(run),
      planId(pid),
      n,
      query.after === undefined
        ? null
        : specificationUuid(query.after, 'after'),
      specificationLimit(query.limit),
      actor(req),
    );
    return envelope(req, reply.data, reply.nextCursor ?? null);
  }
  @Post('pdf-extractions/:runId/match-plans/:planId/decisions')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.match.decided',
  })
  @ApiOperation({ operationId: 'decidePdfSpecificationMatch' })
  @ApiHeader(KEY)
  @ApiHeader(MATCH)
  @ApiBody({ schema: SPEC_DECISION })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async decide(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    const input = decisionCommand(body);
    const data = await this.specs.match(
      iqId(iq),
      runId(run),
      actor(req),
      keyId(key),
      {
        kind: input.kind,
        expectedVersion: specificationVersion(version),
        expectedPlanId: planId(pid),
        body: { ...input },
      },
    );
    etag(res, data);
    return envelope(req, data);
  }
  @Get('pdf-extractions/:runId/match-plans/:planId/groups')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.group.read',
  })
  @ApiOperation({ operationId: 'listPdfSpecificationDuplicateGroups' })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 50 },
  })
  @ApiQuery({
    name: 'after',
    required: false,
    schema: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  })
  @ApiOkResponse({ schema: specEnvelope('SpecGroup', 'hash') })
  async groups(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'after']);
    const reply = await this.specs.readPlan(
      iqId(iq),
      runId(run),
      planId(pid),
      actor(req),
      'GROUPS',
      null,
      query.after === undefined ? null : specificationGroupId(query.after),
      specificationLimit(query.limit),
    );
    return envelope(req, reply.data, reply.nextCursor ?? null);
  }
  @Post('pdf-extractions/:runId/match-plans/:planId/groups/:groupId/selection')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.group.selected',
  })
  @ApiOperation({ operationId: 'selectPdfSpecificationDuplicateGroup' })
  @ApiHeader(KEY)
  @ApiHeader(MATCH)
  @ApiBody({ schema: SPEC_SELECTION })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async select(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
    @Param('groupId') group: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, []);
    const selected = selectionCommand(body);
    const data = await this.specs.match(
      iqId(iq),
      runId(run),
      actor(req),
      keyId(key),
      {
        kind: selected ? 'GROUP' : 'UNGROUP',
        expectedVersion: specificationVersion(version),
        expectedPlanId: planId(pid),
        body: { groupId: specificationGroupId(group) },
      },
    );
    etag(res, data);
    return envelope(req, data);
  }
}
