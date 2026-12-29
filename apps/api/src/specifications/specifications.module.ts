import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InquiriesModule } from '../inquiries/inquiries.module.js';
import { isolatedM46 } from '../specification-admission/profile.js';
import { StaffSpecificationsController } from './specifications.controller.js';
import { SpecificationsService } from './specifications.service.js';

@Module({
  imports: [IdentityModule, InquiriesModule],
  controllers: isolatedM46() ? [StaffSpecificationsController] : [],
  providers: [SpecificationsService],
})
export class SpecificationsModule {}
