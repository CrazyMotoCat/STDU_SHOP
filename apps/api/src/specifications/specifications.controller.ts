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
import { SpecificationsService } from './specifications.service.js';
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

@ApiTags('staff-specifications-isolated')
@Controller('v1/staff/specifications/inquiries/:inquiryId')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class StaffSpecificationsController {
  constructor(private readonly specs: SpecificationsService) {}
  @Post('documents/:documentId/extractions')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.process',
    csrf: 'STAFF_BOUND',
    audit: 'specification.extraction.started',
  })
  @ApiOperation({ operationId: 'startSpecificationExtraction' })
  @ApiHeader(KEY)
  @ApiHeader(MATCH)
  @ApiBody({ schema: SPEC_EMPTY })
  @ApiOkResponse({ schema: specEnvelope('SpecRun') })
  async extract(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('documentId') doc: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
  ) {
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
  @Get('extractions')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'listSpecificationExtractions' })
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
  @ApiOkResponse({ schema: specEnvelope('SpecRun', 'uuid') })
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
  @Get('extractions/:runId')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'getSpecificationExtraction' })
  @ApiOkResponse({ schema: specEnvelope('SpecRun') })
  async detail(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
  ) {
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
  @Get('extractions/:runId/candidates')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.extraction.read',
  })
  @ApiOperation({ operationId: 'listSpecificationCandidates' })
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
  @ApiOkResponse({ schema: specEnvelope('SpecCandidate', 'ordinal') })
  async candidates(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() query: Record<string, unknown>,
  ) {
    onlyQuery(query, ['limit', 'afterOrdinal']);
    const reply = await this.specs.read(
      iqId(iq),
      runId(run),
      actor(req),
      'ROWS',
      null,
      specificationPage(query.afterOrdinal, 0, 2048),
      specificationLimit(query.limit),
    );
    return envelope(req, reply.data, reply.nextCursor ?? null);
  }
  @Post('extractions/:runId/cancel')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.process',
    csrf: 'STAFF_BOUND',
    audit: 'specification.extraction.cancelled',
  })
  @ApiOperation({ operationId: 'cancelSpecificationExtraction' })
  @ApiHeader(KEY)
  @ApiBody({ schema: SPEC_EMPTY })
  @ApiOkResponse({ schema: specEnvelope('SpecRun') })
  async cancel(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    emptyCommand(body);
    return envelope(
      req,
      await this.specs.cancel(iqId(iq), runId(run), actor(req), keyId(key)),
    );
  }
  @Post('extractions/:runId/match-plans')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.match.proposed',
  })
  @ApiOperation({ operationId: 'refreshSpecificationMatchPlan' })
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
  ) {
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
  @Get('extractions/:runId/match-plans/current')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'getCurrentSpecificationMatchPlan' })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async current(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
  ) {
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
  @Get('extractions/:runId/match-plans/:planId')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'getSpecificationMatchPlan' })
  @ApiOkResponse({ schema: specEnvelope('SpecPlan') })
  async historical(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('planId') pid: string,
  ) {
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
  @Get('extractions/:runId/match-plans/:planId/rows')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'listSpecificationMatchRows' })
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
  @ApiOkResponse({ schema: specEnvelope('SpecMatchRow', 'ordinal') })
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
    'extractions/:runId/match-plans/:planId/rows/:ordinal/catalog-candidates',
  )
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.match.read',
  })
  @ApiOperation({ operationId: 'listSpecificationExactSkuCandidates' })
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
  @Post('extractions/:runId/match-plans/:planId/decisions')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.match.decided',
  })
  @ApiOperation({ operationId: 'decideSpecificationMatch' })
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
  ) {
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
  @Get('extractions/:runId/match-plans/:planId/groups')
  @StaffOperation({
    permission: 'specifications.read',
    csrf: 'NONE',
    audit: 'specification.group.read',
  })
  @ApiOperation({ operationId: 'listSpecificationDuplicateGroups' })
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
  @Post('extractions/:runId/match-plans/:planId/groups/:groupId/selection')
  @HttpCode(200)
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'STAFF_BOUND',
    audit: 'specification.group.selected',
  })
  @ApiOperation({ operationId: 'selectSpecificationDuplicateGroup' })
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
  ) {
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
