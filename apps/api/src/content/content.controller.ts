import {
  applyDecorators,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Req,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { StaffOperation } from '../identity/authorization.js';
import {
  CsrfGuard,
  PermissionGuard,
  StaffSessionGuard,
} from '../identity/guards.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import {
  operations,
  AUDIT,
  READ,
  queryOf,
  type Op,
  type OpSpec,
} from './route-spec.js';
import { ContentReads, staffOf } from './read.service.js';
import { ContentWrites } from './write.service.js';
export const CONTENT_OP = 'stdu:content-operation';
function ContentOperation(id: Op) {
  const o: OpSpec = operations[id];
  return applyDecorators(
    SetMetadata(CONTENT_OP, id),
    ApiOperation({ operationId: id }),
    HttpCode(o.success),
    ...(o.permissions.length
      ? [
          StaffOperation({
            permission: READ,
            csrf: o.body ? 'STAFF_BOUND' : 'NONE',
            audit: o.audit,
          }),
        ]
      : []),
  );
}
@Injectable()
export class ContentPermissionGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext) {
    const op = this.reflector.get<Op>(CONTENT_OP, context.getHandler());
    if (!op || !Object.hasOwn(operations, op))
      throw new StaffError('FORBIDDEN');
    const policy: OpSpec = operations[op],
      req = context.switchToHttp().getRequest<StaffRequest>(),
      actor = staffOf(req);
    if (
      !policy.permissions.every((code) =>
        actor.permissionCodes.includes(code),
      ) ||
      (policy.auditHistory &&
        queryOf(req.originalUrl).getAll('history').includes('AUDIT') &&
        !actor.permissionCodes.includes(AUDIT))
    )
      throw new StaffError('FORBIDDEN');
    return true;
  }
}
@ApiTags('content-public')
@Controller('v1/public/content')
export class ContentPublicController {
  constructor(@Inject(ContentReads) private readonly reads: ContentReads) {}
  @Get() @ContentOperation('listPublicContent') list(@Req() r: StaffRequest) {
    return this.reads.publicList(r);
  }
  @Get(':slug') @ContentOperation('getPublicContent') detail(
    @Req() r: StaffRequest,
    @Param('slug') slug: string,
  ) {
    return this.reads.publicDetail(r, slug);
  }
}
@ApiTags('content-staff')
@UseGuards(
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
  ContentPermissionGuard,
)
@Controller('v1/staff/content/pages')
export class ContentStaffController {
  constructor(
    @Inject(ContentReads) private readonly reads: ContentReads,
    @Inject(ContentWrites) private readonly writes: ContentWrites,
  ) {}
  @Get() @ContentOperation('listContentPages') list(@Req() r: StaffRequest) {
    return this.reads.list(r);
  }
  @Post() @ContentOperation('createContentPage') create(
    @Req() r: StaffRequest,
  ) {
    return this.writes.command('createContentPage', r);
  }
  @Get(':pageId') @ContentOperation('getContentPage') detail(
    @Req() r: StaffRequest,
    @Param('pageId') id: string,
  ) {
    return this.reads.detail(r, id);
  }
  @Put(':pageId/draft') @ContentOperation('saveContentDraft') save(
    @Req() r: StaffRequest,
    @Param('pageId') id: string,
  ) {
    return this.writes.command('saveContentDraft', r, id);
  }
  @Get(':pageId/preview') @ContentOperation('previewContentDraft') preview(
    @Req() r: StaffRequest,
    @Param('pageId') id: string,
  ) {
    return this.reads.preview(r, id);
  }
  @Post(':pageId/publish') @ContentOperation('publishContentPage') publish(
    @Req() r: StaffRequest,
    @Param('pageId') id: string,
  ) {
    return this.writes.command('publishContentPage', r, id);
  }
  @Post(':pageId/withdraw') @ContentOperation('withdrawContentPage') withdraw(
    @Req() r: StaffRequest,
    @Param('pageId') id: string,
  ) {
    return this.writes.command('withdrawContentPage', r, id);
  }
}
