import { Module, type DynamicModule } from '@nestjs/common';
import type { A02Receipt } from './install/ownership.js';
import { A02_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../../src/database/database.module.js';
import { IdentityModule } from '../../../src/identity/identity.module.js';
import { StaffModule } from '../../../src/staff/staff.module.js';
import { A02CostingController } from './controller.js';
import { A02CostingService } from './service.js';

// Test-only app. Deliberately never import normal AppModule/InquiriesModule.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [A02CostingController],
  providers: [A02CostingService],
})
export class A02DevelopmentModule {
  static forReceipt(receipt: A02Receipt): DynamicModule {
    return {
      module: A02DevelopmentModule,
      providers: [
        {
          provide: A02_DEV_RECEIPT,
          useValue: Object.freeze({
            ...receipt,
            a01: Object.freeze({ ...receipt.a01 }),
          }),
        },
      ],
    };
  }
}
