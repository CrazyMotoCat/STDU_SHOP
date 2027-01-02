import { Module, type DynamicModule } from '@nestjs/common';
import type { A02LReceipt } from './install/ownership.js';
import { A02_L_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../../../src/database/database.module.js';
import { IdentityModule } from '../../../../src/identity/identity.module.js';
import { StaffModule } from '../../../../src/staff/staff.module.js';
import { A02LCostingController } from './controller.js';
import { A02LCostingService } from './service.js';

// Test-only app. Deliberately never import normal AppModule/InquiriesModule.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [A02LCostingController],
  providers: [A02LCostingService],
})
export class A02LDevelopmentModule {
  static forReceipt(receipt: A02LReceipt): DynamicModule {
    return {
      module: A02LDevelopmentModule,
      providers: [
        {
          provide: A02_L_DEV_RECEIPT,
          useValue: Object.freeze({
            ...receipt,
            c: Object.freeze({
              ...receipt.c,
              a02: Object.freeze({
                ...receipt.c.a02,
                a01: Object.freeze({ ...receipt.c.a02.a01 }),
              }),
            }),
          }),
        },
      ],
    };
  }
}
