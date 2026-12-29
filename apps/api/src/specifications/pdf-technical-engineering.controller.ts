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
  applyDecorators,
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
import type { StaffRequest } from '../identity/request.js';
import {
  specificationLimit,
  specificationPage,
  specificationUuid,
  specificationVersion,
} from './specifications.dto.js';
import {
  specEnvelope,
  ENG_COMMAND,
  ENG_APPROVAL,
} from './specifications.openapi.js';
import { PdfTechnicalEngineeringService } from './pdf-technical-engineering.service.js';
import { engineeringCommand } from './engineering.dto.js';
function actor(r: StaffRequest) {
  if (!r.staff) throw new StaffError('AUTH_REQUIRED');
  return r.staff;
}
function ids(iq: string, run: string): [string, string] {
  return [specificationUuid(iq, 'inquiryId'), specificationUuid(run, 'runId')];
}
function query(q: Record<string, unknown>, keys: string[]) {
  if (Object.keys(q).some((k) => !keys.includes(k)))
    throw new StaffError('VALIDATION_ERROR', [
      { field: 'query', code: 'INVALID' },
    ]);
}
type ReadResult = { data?: unknown; nextCursor?: number | null };
const envelope = (req: StaffRequest, data: unknown, next?: number | null) => ({
  data,
  meta: {
    requestId: req.requestId,
    ...(next === undefined ? {} : { nextCursor: next }),
  },
});
const response = (req: StaffRequest, res: Response, data: unknown) => {
  const v = (data as { version?: number } | null)?.version;
  if (Number.isInteger(v)) res.setHeader('ETag', `"${v}"`);
  return envelope(req, data);
};
const Read = (
  id: string,
  name: string,
  page?: 'afterSeq' | 'afterNumber' | 'afterOrdinal',
) =>
  applyDecorators(
    StaffOperation({
      permission: 'specifications.read',
      csrf: 'NONE',
      audit: 'specification.engineering.read',
    }),
    ApiOperation({ operationId: id }),
    ApiOkResponse({ schema: specEnvelope(name, page ? 'ordinal' : undefined) }),
    ...(page
      ? [
          ApiQuery({
            name: page,
            required: false,
            schema: { type: 'integer', minimum: 0, maximum: 2048 },
          }),
          ApiQuery({
            name: 'limit',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 50 },
          }),
        ]
      : []),
  );
const Command = (approval: boolean) =>
  applyDecorators(
    StaffOperation({
      permission: approval ? 'specifications.approve' : 'specifications.review',
      csrf: 'STAFF_BOUND',
      audit: approval
        ? 'specification.engineering.approved'
        : 'specification.engineering.command',
    }),
    ApiOperation({
      operationId: approval
        ? 'approvePdfSpecificationEngineering'
        : 'commandPdfSpecificationEngineering',
    }),
    ApiHeader({
      name: 'Idempotency-Key',
      required: true,
      schema: { type: 'string', format: 'uuid' },
    }),
    ApiHeader({
      name: 'If-Match',
      required: true,
      schema: { type: 'string', pattern: '^"(0|[1-9][0-9]{0,2})"$' },
    }),
    ApiBody({ schema: approval ? ENG_APPROVAL : ENG_COMMAND }),
    ApiOkResponse({ schema: specEnvelope('SpecEngineeringHead') }),
  );
function page(
  q: Record<string, unknown>,
  cursor: string,
  extra: string[] = [],
) {
  query(q, [cursor, 'limit', ...extra]);
  return {
    after: specificationPage(q[cursor], 0, 2048),
    take: specificationLimit(q.limit),
  };
}
const paged = (req: StaffRequest, r: ReadResult) =>
  envelope(req, r.data, r.nextCursor ?? null);

@ApiTags('staff-pdf-extractions-isolated')
@Controller(
  'v1/staff/specifications/inquiries/:inquiryId/pdf-extractions/:runId/engineering',
)
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class StaffPdfTechnicalEngineeringController {
  constructor(private readonly specs: PdfTechnicalEngineeringService) {}
  @Get('current')
  @Read('getPdfSpecificationEngineeringCurrent', 'SpecEngineeringHead')
  async current(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    query(q, []);
    return response(
      req,
      res,
      (await this.specs.read(...ids(iq, run), actor(req), 'CURRENT')).data,
    );
  }
  @Get('revisions')
  @Read(
    'listPdfSpecificationEngineeringRevisions',
    'SpecEngineeringHead',
    'afterNumber',
  )
  async revisions(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    return paged(
      req,
      await this.specs.read(
        ...ids(iq, run),
        actor(req),
        'REVISIONS',
        page(q, 'afterNumber'),
      ),
    );
  }
  @Get('revisions/:revisionId')
  @Read('getPdfSpecificationEngineeringRevision', 'SpecEngineeringHead')
  async revision(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('revisionId') rev: string,
    @Query() q: Record<string, unknown>,
  ) {
    query(q, []);
    return response(
      req,
      res,
      (
        await this.specs.read(...ids(iq, run), actor(req), 'DETAIL', {
          revision: specificationUuid(rev, 'revisionId'),
        })
      ).data,
    );
  }
  @Get('revisions/:revisionId/lines')
  @Read(
    'listPdfSpecificationEngineeringLines',
    'SpecTechnicalLine',
    'afterOrdinal',
  )
  async lines(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('revisionId') rev: string,
    @Query() q: Record<string, unknown>,
  ) {
    return paged(
      req,
      await this.specs.read(...ids(iq, run), actor(req), 'LINES', {
        ...page(q, 'afterOrdinal'),
        revision: specificationUuid(rev, 'revisionId'),
      }),
    );
  }
  @Get('compare')
  @Read(
    'comparePdfSpecificationEngineeringRevisions',
    'SpecEngineeringCompare',
    'afterOrdinal',
  )
  @ApiQuery({
    name: 'fromRevisionId',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiQuery({
    name: 'toRevisionId',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  async compare(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    return paged(
      req,
      await this.specs.read(...ids(iq, run), actor(req), 'COMPARE', {
        ...page(q, 'afterOrdinal', ['fromRevisionId', 'toRevisionId']),
        revision: specificationUuid(q.fromRevisionId, 'fromRevisionId'),
        other: specificationUuid(q.toRevisionId, 'toRevisionId'),
      }),
    );
  }
  @Get('discussions')
  @Read(
    'listPdfSpecificationEngineeringDiscussions',
    'SpecEngineeringDiscussion',
    'afterSeq',
  )
  async discussions(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    return paged(
      req,
      await this.specs.read(
        ...ids(iq, run),
        actor(req),
        'DISCUSSIONS',
        page(q, 'afterSeq'),
      ),
    );
  }
  @Get('events')
  @Read(
    'listPdfSpecificationEngineeringEvents',
    'SpecEngineeringEvent',
    'afterSeq',
  )
  async events(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Query() q: Record<string, unknown>,
  ) {
    return paged(
      req,
      await this.specs.read(
        ...ids(iq, run),
        actor(req),
        'EVENTS',
        page(q, 'afterSeq'),
      ),
    );
  }
  @Get('catalog-targets/:productId')
  @StaffOperation({
    permission: 'specifications.review',
    csrf: 'NONE',
    audit: 'specification.engineering.read',
  })
  @ApiOperation({
    operationId: 'getPdfSpecificationEngineeringCatalogTarget',
  })
  @ApiQuery({
    name: 'revisionId',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({ schema: specEnvelope('SpecCatalogMatch') })
  async target(
    @Req() req: StaffRequest,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Param('productId') product: string,
    @Query() q: Record<string, unknown>,
  ) {
    query(q, ['revisionId']);
    return envelope(
      req,
      (
        await this.specs.read(...ids(iq, run), actor(req), 'TARGET', {
          target: specificationUuid(product, 'productId'),
          targetRevision: specificationUuid(q.revisionId, 'revisionId'),
        })
      ).data,
    );
  }
  @Post('commands')
  @HttpCode(200)
  @Command(false)
  async command(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() q: Record<string, unknown>,
  ) {
    query(q, []);
    return response(
      req,
      res,
      await this.specs.command(
        ...ids(iq, run),
        actor(req),
        specificationUuid(key, 'Idempotency-Key'),
        specificationVersion(version),
        engineeringCommand(body, false),
      ),
    );
  }
  @Post('approve')
  @HttpCode(200)
  @Command(true)
  async approve(
    @Req() req: StaffRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('inquiryId') iq: string,
    @Param('runId') run: string,
    @Headers('idempotency-key') key: unknown,
    @Headers('if-match') version: unknown,
    @Body() body: unknown,
    @Query() q: Record<string, unknown>,
  ) {
    query(q, []);
    return response(
      req,
      res,
      await this.specs.command(
        ...ids(iq, run),
        actor(req),
        specificationUuid(key, 'Idempotency-Key'),
        specificationVersion(version),
        engineeringCommand(body, true),
      ),
    );
  }
}
