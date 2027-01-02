import { Module, type DynamicModule } from '@nestjs/common';
import type { A02CReceipt } from './install/ownership.js';
import { A02_C_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../../../src/database/database.module.js';
import { IdentityModule } from '../../../../src/identity/identity.module.js';
import { StaffModule } from '../../../../src/staff/staff.module.js';
import { A02CCostingController } from './controller.js';
import { A02CCostingService } from './service.js';

// Test-only app. Deliberately never import normal AppModule/InquiriesModule.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [A02CCostingController],
  providers: [A02CCostingService],
})
export class A02CDevelopmentModule {
  static forReceipt(receipt: A02CReceipt): DynamicModule {
    return {
      module: A02CDevelopmentModule,
      providers: [
        {
          provide: A02_C_DEV_RECEIPT,
          useValue: Object.freeze({
            ...receipt,
            a02: Object.freeze({
              ...receipt.a02,
              a01: Object.freeze({ ...receipt.a02.a01 }),
            }),
          }),
        },
      ],
    };
  }
}
