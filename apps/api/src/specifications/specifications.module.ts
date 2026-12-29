import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InquiriesModule } from '../inquiries/inquiries.module.js';
import {
  isolatedM46,
  isolatedPdfExtraction,
  isolatedPdfTechnical,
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

import { StaffPdfTechnicalMatchingController } from './pdf-technical-matching.controller.js';
import { PdfTechnicalMatchingService } from './pdf-technical-matching.service.js';

import { StaffPdfTechnicalEngineeringController } from './pdf-technical-engineering.controller.js';
import { PdfTechnicalEngineeringService } from './pdf-technical-engineering.service.js';

import { StaffPdfTechnicalHandoffController } from './pdf-technical-handoff.controller.js';
import { PdfTechnicalHandoffService } from './pdf-technical-handoff.service.js';

@Module({
  imports: [IdentityModule, InquiriesModule],
  controllers: isolatedM46()
    ? [
        StaffSpecificationsController,
        StaffEngineeringController,
        ...(isolatedPdfExtraction() ? [StaffPdfExtractionsController] : []),
        ...(isolatedPdfTechnical()
          ? [
              StaffPdfTechnicalMatchingController,
              StaffPdfTechnicalEngineeringController,
              StaffPdfTechnicalHandoffController,
            ]
          : []),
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
    PdfTechnicalMatchingService,
    PdfTechnicalEngineeringService,
    PdfTechnicalHandoffService,
  ],
})
export class SpecificationsModule {}
