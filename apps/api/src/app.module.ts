import { Module } from '@nestjs/common';
import { readConfig } from './config.js';
import { DependencyProbe, READINESS_PROBE } from './health/dependencies.js';
import { HealthController } from './health/health.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { IdentityModule } from './identity/identity.module.js';
import { StaffModule } from './staff/staff.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { CatalogDocumentModule } from './catalog-document/catalog-document.module.js';
import { SuppliersModule } from './suppliers/suppliers.module.js';
import { InquiriesModule } from './inquiries/inquiries.module.js';
import { SupplierIngestionModule } from './supplier-ingestion/supplier-ingestion.module.js';
import { ContentModule } from './content/content.module.js';
import { SpecificationsModule } from './specifications/specifications.module.js';

@Module({
  imports: [
    DatabaseModule,
    IdentityModule,
    StaffModule,
    CatalogModule,
    CatalogDocumentModule,
    SuppliersModule,
    InquiriesModule,
    SupplierIngestionModule,
    ContentModule,
    SpecificationsModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: READINESS_PROBE,
      useFactory: () => new DependencyProbe(readConfig(process.env)),
    },
  ],
})
export class AppModule {}
