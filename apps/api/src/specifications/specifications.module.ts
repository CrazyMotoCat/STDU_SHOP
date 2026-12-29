import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InquiriesModule } from '../inquiries/inquiries.module.js';
import {
  isolatedM46,
  isolatedPdfExtraction,
  isolatedTechnicalHandoff,
} from '../specification-admission/profile.js';
import { StaffSpecificationsController } from './specifications.controller.js';
import { StaffEngineeringController } from './engineering.controller.js';
import { EngineeringService } from './engineering.service.js';
import { StaffTechnicalHandoffController } from './handoff.controller.js';
import { TechnicalHandoffService } from './handoff.service.js';
import { SpecificationsService } from './specifications.service.js';
import { StaffPdfExtractionsController } from './pdf-extractions.controller.js';
import { PdfExtractionsService } from './pdf-extractions.service.js';

@Module({
  imports: [IdentityModule, InquiriesModule],
  controllers: isolatedM46()
    ? [
        StaffSpecificationsController,
        StaffEngineeringController,
        ...(isolatedPdfExtraction() ? [StaffPdfExtractionsController] : []),
        ...(isolatedTechnicalHandoff()
          ? [StaffTechnicalHandoffController]
          : []),
      ]
    : [],
  providers: [
    SpecificationsService,
    PdfExtractionsService,
    EngineeringService,
    TechnicalHandoffService,
  ],
})
export class SpecificationsModule {}
