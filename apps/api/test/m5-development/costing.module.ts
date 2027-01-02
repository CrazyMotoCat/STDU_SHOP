import { Module, type DynamicModule } from '@nestjs/common';
import type { M5DevInstanceReceipt } from './install/ownership.js';
import { M5_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../src/database/database.module.js';
import { IdentityModule } from '../../src/identity/identity.module.js';
import { StaffModule } from '../../src/staff/staff.module.js';
import { CostingController } from './costing.controller.js';
import { CostingService } from './costing.service.js';

// Test-only app. Deliberately never import normal AppModule/InquiriesModule.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [CostingController],
  providers: [CostingService],
})
export class M5DevelopmentModule {
  static forReceipt(receipt: M5DevInstanceReceipt): DynamicModule {
    return {
      module: M5DevelopmentModule,
      providers: [
        { provide: M5_DEV_RECEIPT, useValue: Object.freeze({ ...receipt }) },
      ],
    };
  }
}
