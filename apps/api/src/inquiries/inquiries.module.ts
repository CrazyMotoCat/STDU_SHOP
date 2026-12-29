import { SpecificationPersistenceService } from '../specification-admission/specification-persistence.service.js';
import { SpecificationAdmissionService } from '../specification-admission/admission.service.js';
import { SpecificationProcessingBroker } from '../specification-admission/processing-broker.js';
import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { PrivateFileStorage } from '../storage/private-file-storage.js';
import {
  PublicInquiryAttachmentsController,
  PublicInquiriesController,
  StaffInquiriesController,
} from './inquiries.controller.js';
import { InquiriesService } from './inquiries.service.js';
import { InquiryScanStreamServer } from './scan-stream.server.js';
import { PdfPositiveScanStreamServer } from './pdf-positive-scan-stream.server.js';
import { PdfSpecificationProcessingBroker } from '../specification-admission/pdf-processing-broker.js';

@Module({
  imports: [IdentityModule],
  controllers: [
    PublicInquiriesController,
    PublicInquiryAttachmentsController,
    StaffInquiriesController,
  ],
  providers: [
    InquiriesService,
    PrivateFileStorage,
    InquiryScanStreamServer,
    PdfPositiveScanStreamServer,
    SpecificationAdmissionService,
    SpecificationProcessingBroker,
    PdfSpecificationProcessingBroker,
    SpecificationPersistenceService,
  ],
  exports: [
    InquiriesService,
    SpecificationAdmissionService,
    SpecificationProcessingBroker,
    PdfSpecificationProcessingBroker,
    SpecificationPersistenceService,
  ],
})
export class InquiriesModule {}
