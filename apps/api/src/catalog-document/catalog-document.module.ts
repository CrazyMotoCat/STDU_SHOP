import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import {
  CatalogDocumentStaffController,
  CatalogDocumentPublicController,
  CatalogDocumentPermissionGuard,
} from './catalog-document.controller.js';
import { CatalogDocumentStorage } from './storage.js';
import { CatalogDocumentReads } from './read.service.js';
import { CatalogDocumentWrites } from './write.service.js';
@Module({
  imports: [IdentityModule, CatalogModule],
  providers: [
    CatalogDocumentStorage,
    CatalogDocumentReads,
    CatalogDocumentWrites,
    CatalogDocumentPermissionGuard,
  ],
  controllers: [
    CatalogDocumentStaffController,
    CatalogDocumentPublicController,
  ],
  exports: [CatalogDocumentStorage],
})
export class CatalogDocumentModule {}
