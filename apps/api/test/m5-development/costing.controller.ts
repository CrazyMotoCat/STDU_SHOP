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
import { StaffOperation } from '../../src/identity/authorization.js';
import {
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
} from '../../src/identity/guards.js';
import type { StaffRequest } from '../../src/identity/request.js';
import {
  readPermission,
  writePermission,
  parseCreate,
  parseSuccessor,
  requireHeaders,
  listQuery,
  candidateQuery,
  emptyQuery,
  uuid,
} from './costing.dto.js';
import { CostingService } from './costing.service.js';

@Controller('v1/staff/costings')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class CostingController {
  constructor(
    @Inject(CostingService) private readonly service: CostingService,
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
}
