import {
  applyDecorators,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Head,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Req,
  Res,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { CatalogProductService } from '../catalog/catalog.product.service.js';
import { StaffOperation } from '../identity/authorization.js';
import {
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
} from '../identity/guards.js';
import { StaffError } from '../identity/errors.js';
import type { StaffRequest } from '../identity/request.js';
import {
  staff,
  STAFF,
  READ,
  DOC_WRITE,
  DOC_APPROVE,
  DOC_REVOKE,
} from './db.js';
import { CatalogDocumentReads } from './read.service.js';
import { CatalogDocumentWrites } from './write.service.js';
import { reserveUpload, uploadParts } from './multipart.js';
import {
  uuid,
  slug,
  idem,
  query,
  draftBody,
  publishBody,
  revokeBody,
} from './validation.js';
import { outgoing } from './wire.js';
const POLICY = 'stdu:cat03-operation';
export type Op = {
  permissions: readonly string[];
  status: number;
  mutating: boolean;
  audit: readonly string[];
};
export const operations = {
  uploadCatalogDocument: {
    permissions: [...STAFF, DOC_WRITE],
    status: 202,
    mutating: true,
    audit: ['catalog.document.uploaded'],
  },
  listCatalogDocumentAssets: {
    permissions: STAFF,
    status: 200,
    mutating: false,
    audit: [],
  },
  downloadStaffCatalogDocument: {
    permissions: STAFF,
    status: 200,
    mutating: false,
    audit: [],
  },
  listCatalogRevisionDocuments: {
    permissions: STAFF,
    status: 200,
    mutating: false,
    audit: [],
  },
  replaceCatalogDraftDocuments: {
    permissions: [...STAFF, DOC_WRITE],
    status: 200,
    mutating: true,
    audit: ['catalog.document.draft_bound'],
  },
  publishCatalogRevisionWithDocuments: {
    permissions: [...STAFF, 'catalog.products.publish', DOC_APPROVE],
    status: 200,
    mutating: true,
    audit: [
      'catalog.product.reviewed',
      'catalog.document.publication_attested',
    ],
  },
  revokeCatalogDocument: {
    permissions: [...STAFF, DOC_REVOKE],
    status: 200,
    mutating: true,
    audit: ['catalog.document.revoked'],
  },
  listCatalogDocumentAudit: {
    permissions: [...STAFF, 'audit.read'],
    status: 200,
    mutating: false,
    audit: [],
  },
  listPublicCatalogDocuments: {
    permissions: [],
    status: 200,
    mutating: false,
    audit: [],
  },
  downloadPublicCatalogDocument: {
    permissions: [],
    status: 200,
    mutating: false,
    audit: [],
  },
  headPublicCatalogDocument: {
    permissions: [],
    status: 200,
    mutating: false,
    audit: [],
  },
} satisfies Record<string, Op>;
type OperationId = keyof typeof operations;
const operation = (id: OperationId) => {
  const o: Op = operations[id];
  return applyDecorators(
    SetMetadata(POLICY, id),
    ApiOperation({ operationId: id }),
    HttpCode(o.status),
    ...(o.permissions.length
      ? [
          StaffOperation({
            permission: READ,
            csrf: o.mutating ? 'STAFF_BOUND' : 'NONE',
            audit: o.audit.join(',') || 'none',
          }),
        ]
      : []),
  );
};
@Injectable()
export class CatalogDocumentPermissionGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext) {
    const id = this.reflector.get<OperationId>(POLICY, context.getHandler());
    if (!id || !Object.hasOwn(operations, id))
      throw new StaffError('FORBIDDEN');
    const a = staff(context.switchToHttp().getRequest<StaffRequest>());
    if (!operations[id].permissions.every((c) => a.permissionCodes.includes(c)))
      throw new StaffError('FORBIDDEN');
    return true;
  }
}
interface ProductV2Commands {
  replaceV2DraftDocuments(
    r: StaffRequest,
    id: string,
    body: ReturnType<typeof draftBody>,
  ): Promise<unknown>;
  publishV2Documents(
    r: StaffRequest,
    id: string,
    body: ReturnType<typeof publishBody>,
  ): Promise<unknown>;
}
@Controller('v2/staff/catalog/products')
@UseGuards(
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
  CatalogDocumentPermissionGuard,
)
export class CatalogDocumentStaffController {
  constructor(
    @Inject(CatalogDocumentReads) private readonly reads: CatalogDocumentReads,
    @Inject(CatalogDocumentWrites)
    private readonly writes: CatalogDocumentWrites,
    @Inject(CatalogProductService)
    private readonly products: CatalogProductService,
  ) {}
  @Post(':productId/document-files')
  @operation('uploadCatalogDocument')
  async upload(@Req() r: StaffRequest, @Param('productId') p: string) {
    query(r.originalUrl);
    const id = uuid(p),
      key = idem(r.headers['idempotency-key']),
      release = reserveUpload();
    try {
      return outgoing(
        'UploadResponse',
        await this.writes.upload(r, id, key, await uploadParts(r)),
      );
    } finally {
      release();
    }
  }
  @Get(':productId/document-files')
  @operation('listCatalogDocumentAssets')
  assets(@Req() r: StaffRequest, @Param('productId') p: string) {
    return this.reads.assets(r, uuid(p));
  }
  @Get(':productId/document-files/:assetId/content')
  @operation('downloadStaffCatalogDocument')
  download(
    @Req() r: StaffRequest,
    @Res() res: Response,
    @Param('productId') p: string,
    @Param('assetId') a: string,
  ) {
    return this.reads.download(r, res, uuid(p), uuid(a), false);
  }
  @Get(':productId/revisions/:revisionId/documents')
  @operation('listCatalogRevisionDocuments')
  revision(
    @Req() r: StaffRequest,
    @Param('productId') p: string,
    @Param('revisionId') v: string,
  ) {
    return this.reads.revision(r, uuid(p), uuid(v));
  }
  @Put(':productId/draft-documents')
  @operation('replaceCatalogDraftDocuments')
  async replace(@Req() r: StaffRequest, @Param('productId') p: string) {
    query(r.originalUrl);
    return outgoing(
      'MutationResponse',
      await (
        this.products as unknown as ProductV2Commands
      ).replaceV2DraftDocuments(r, uuid(p), draftBody(r.body)),
    );
  }
  @Post(':productId/review-documents')
  @operation('publishCatalogRevisionWithDocuments')
  async publish(@Req() r: StaffRequest, @Param('productId') p: string) {
    query(r.originalUrl);
    return outgoing(
      'MutationResponse',
      await (this.products as unknown as ProductV2Commands).publishV2Documents(
        r,
        uuid(p),
        publishBody(r.body),
      ),
    );
  }
  @Post(':productId/document-files/:assetId/revoke')
  @operation('revokeCatalogDocument')
  async revoke(
    @Req() r: StaffRequest,
    @Param('productId') p: string,
    @Param('assetId') a: string,
  ) {
    query(r.originalUrl);
    return outgoing(
      'RevokeResponse',
      await this.writes.revoke(r, uuid(p), uuid(a), revokeBody(r.body)),
    );
  }
  @Get(':productId/document-audit')
  @operation('listCatalogDocumentAudit')
  history(@Req() r: StaffRequest, @Param('productId') p: string) {
    return this.reads.history(r, uuid(p));
  }
}
@Controller('v2/public/catalog/products')
export class CatalogDocumentPublicController {
  constructor(
    @Inject(CatalogDocumentReads) private readonly reads: CatalogDocumentReads,
  ) {}
  @Get(':slug/documents')
  @operation('listPublicCatalogDocuments')
  list(@Req() r: StaffRequest, @Param('slug') s: string) {
    return this.reads.publicList(r, slug(s));
  }
  @Head(':slug/documents/:publicDocumentId/content')
  @operation('headPublicCatalogDocument')
  head(
    @Req() r: StaffRequest,
    @Res() res: Response,
    @Param('slug') s: string,
    @Param('publicDocumentId') d: string,
  ) {
    return this.reads.download(r, res, slug(s), uuid(d), true, true);
  }
  @Get(':slug/documents/:publicDocumentId/content')
  @operation('downloadPublicCatalogDocument')
  download(
    @Req() r: StaffRequest,
    @Res() res: Response,
    @Param('slug') s: string,
    @Param('publicDocumentId') d: string,
  ) {
    return this.reads.download(r, res, slug(s), uuid(d), true);
  }
}
