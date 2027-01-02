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
  quoteRead,
  quoteHistory,
  quoteWrite,
  quoteApprove,
  requireHeaders,
  listQuery,
  emptyQuery,
  uuid,
  parseCreate,
  parseSuccessor,
  parseNewRevision,
  parseApproval,
} from './dto.js';
import { A04QuoteService, type QuoteAck } from './service.js';

@Controller('v1/staff/quotes')
@UseGuards(StaffSessionGuard, CsrfGuard, PermissionGuard)
export class A04QuoteController {
  constructor(
    @Inject(A04QuoteService) private readonly service: A04QuoteService,
  ) {}
  private respond(request: StaffRequest, response: Response, data: QuoteAck) {
    response.setHeader('ETag', '"' + data.version + '"');
    return { data, meta: { requestId: request.requestId } };
  }
  @Get()
  @StaffOperation({ permission: quoteRead, csrf: 'NONE', audit: 'NONE' })
  async list(@Req() request: StaffRequest, @Query() query: unknown) {
    const found = await this.service.list(request, listQuery(query));
    return {
      data: found.data,
      meta: { requestId: request.requestId, nextCursor: found.nextCursor },
    };
  }
  @Get(':id')
  @StaffOperation({ permission: quoteRead, csrf: 'NONE', audit: 'NONE' })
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
  @Get(':id/revisions/:revisionId')
  @StaffOperation({ permission: quoteHistory, csrf: 'NONE', audit: 'NONE' })
  async revision(
    @Req() request: StaffRequest,
    @Param('id') id: string,
    @Param('revisionId') revisionId: string,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    return {
      data: await this.service.revision(request, uuid(id), uuid(revisionId)),
      meta: { requestId: request.requestId },
    };
  }
  @Post()
  @HttpCode(201)
  @StaffOperation({
    permission: quoteWrite,
    csrf: 'STAFF_BOUND',
    audit: 'm5.quote.created',
  })
  async create(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const h = requireHeaders(request);
    return this.respond(
      request,
      response,
      await this.service.create(request, parseCreate(body), h.version, h.key),
    );
  }
  @Post(':id/draft-versions')
  @HttpCode(201)
  @StaffOperation({
    permission: quoteWrite,
    csrf: 'STAFF_BOUND',
    audit: 'm5.quote.draft.saved',
  })
  async successor(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const h = requireHeaders(request);
    return this.respond(
      request,
      response,
      await this.service.successor(
        request,
        uuid(id),
        parseSuccessor(body),
        h.version,
        h.key,
      ),
    );
  }
  @Post(':id/new-revision')
  @HttpCode(201)
  @StaffOperation({
    permission: quoteWrite,
    csrf: 'STAFF_BOUND',
    audit: 'm5.quote.revision.draft.created',
  })
  async newRevision(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const h = requireHeaders(request);
    return this.respond(
      request,
      response,
      await this.service.newRevision(
        request,
        uuid(id),
        parseNewRevision(body),
        h.version,
        h.key,
      ),
    );
  }
  @Post(':id/approve')
  @HttpCode(200)
  @StaffOperation({
    permission: quoteApprove,
    csrf: 'STAFF_BOUND',
    audit: 'm5.quote.approved',
  })
  async approve(
    @Req() request: StaffRequest,
    @Res({ passthrough: true }) response: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
  ) {
    emptyQuery(query);
    const h = requireHeaders(request);
    return this.respond(
      request,
      response,
      await this.service.approve(
        request,
        uuid(id),
        parseApproval(body),
        h.version,
        h.key,
      ),
    );
  }
}
