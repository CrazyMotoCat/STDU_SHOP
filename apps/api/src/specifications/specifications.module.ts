import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InquiriesModule } from '../inquiries/inquiries.module.js';
import { isolatedM46 } from '../specification-admission/profile.js';
import { StaffSpecificationsController } from './specifications.controller.js';
import { StaffEngineeringController } from './engineering.controller.js';
import { EngineeringService } from './engineering.service.js';
import { SpecificationsService } from './specifications.service.js';

@Module({
  imports: [IdentityModule, InquiriesModule],
  controllers: isolatedM46()
    ? [StaffSpecificationsController, StaffEngineeringController]
    : [],
  providers: [SpecificationsService, EngineeringService],
})
export class SpecificationsModule {}
