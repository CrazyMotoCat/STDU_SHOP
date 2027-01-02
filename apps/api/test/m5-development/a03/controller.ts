import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { StaffOperation } from '../../../src/identity/authorization.js';
import {
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
} from '../../../src/identity/guards.js';
import type { StaffRequest } from '../../../src/identity/request.js';
import {
  readPermission,
  calculatePermission,
  parseCalculate,
  writePermission,
  parseCreate,
  parseSuccessor,
  requireHeaders,
  listQuery,
  candidateQuery,
  compositionQuery,
  pricingQuery,
  marginQuery,
  parseMarginException,
  marginDecidePermission,
  emptyQuery,
  uuid,
} from './dto.js';
import { A03CostingService } from './service.js';

@Controller('v1/staff/costings')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class A03CostingController {
  constructor(
    @Inject(A03CostingService) private readonly service: A03CostingService,
  ) {}
  @Get()
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async list(@Req() request: StaffRequest, @Query() query: unknown) {
    const found = await this.service.list(request, listQuery(query));
    return {
      data: found.data,
      meta: { requestId: request.requestId, nextCursor: found.nextCursor },
    };
  }
  @Post()
  @HttpCode(201)
  @StaffOperation({
    permission: writePermission,
    csrf: 'STAFF_BOUND',
    audit: 'm5.costing.created',
  })
  async create(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const headers = requireHeaders(request);
    const data = await this.service.create(
      request,
      parseCreate(body),
      headers.version,
      headers.key,
    );
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Get(':id')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async detail(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const data = await this.service.detail(request, uuid(id));
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Post(':id/draft-versions')
  @HttpCode(201)
  @StaffOperation({
    permission: writePermission,
    csrf: 'STAFF_BOUND',
    audit: 'm5.costing.draft.saved',
  })
  async successor(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const headers = requireHeaders(request);
    const data = await this.service.successor(
      request,
      uuid(id),
      parseSuccessor(body),
      headers.version,
      headers.key,
    );
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Get(':id/versions/:versionId/breakdown')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async breakdown(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    return {
      data: await this.service.breakdown(request, uuid(id), uuid(versionId)),
      meta: { requestId: request.requestId },
    };
  }
  @Get(':id/procurement-candidates')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async candidates(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return {
      data: await this.service.candidates(
        request,
        uuid(id),
        candidateQuery(query),
      ),
      meta: { requestId: request.requestId },
    };
  }
  @Get(':id/composition-candidates')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async compositionCandidates(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return {
      data: await this.service.compositionCandidates(
        request,
        uuid(id),
        compositionQuery(query),
      ),
      meta: { requestId: request.requestId },
    };
  }
  @Get(':id/pricing-candidates')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async pricingCandidates(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return {
      data: await this.service.pricingCandidates(
        request,
        uuid(id),
        pricingQuery(query),
      ),
      meta: { requestId: request.requestId },
    };
  }
  @Get(':id/margin-candidates')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async marginCandidates(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return {
      data: await this.service.marginCandidates(
        request,
        uuid(id),
        marginQuery(query),
      ),
      meta: { requestId: request.requestId },
    };
  }
  @Post(':id/margin-checks/:checkId/decision')
  @HttpCode(200)
  @StaffOperation({
    permission: marginDecidePermission,
    csrf: 'STAFF_BOUND',
    audit: 'm5.costing.margin.decided',
  })
  async decideMargin(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Param('checkId') checkId: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const headers = requireHeaders(request),
      data = await this.service.decideMargin(
        request,
        uuid(id),
        parseMarginException(body, uuid(checkId)),
        headers.version,
        headers.key,
      );
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Get(':id/calculations/:calculationId/margin-assessments')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async marginAssessments(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Param('calculationId') calculationId: string,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    return {
      data: await this.service.marginAssessments(
        request,
        uuid(id),
        uuid(calculationId),
      ),
      meta: { requestId: request.requestId },
    };
  }
  @Post(':id/calculate')
  @HttpCode(200)
  @StaffOperation({
    permission: calculatePermission,
    csrf: 'STAFF_BOUND',
    audit: 'm5.costing.margin.calculated',
  })
  async calculate(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const headers = requireHeaders(request);
    const data = await this.service.calculate(
      request,
      uuid(id),
      parseCalculate(body),
      headers.version,
      headers.key,
    );
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Get(':id/calculations/:calculationId')
  @StaffOperation({ permission: readPermission, csrf: 'NONE', audit: 'NONE' })
  async calculation(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Param('calculationId') calculationId: string,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    return {
      data: await this.service.calculation(
        request,
        uuid(id),
        uuid(calculationId),
      ),
      meta: { requestId: request.requestId },
    };
  }
}
