import { Module, type DynamicModule } from '@nestjs/common';
import type { A03Receipt } from './install/ownership.js';
import { A03_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../../src/database/database.module.js';
import { IdentityModule } from '../../../src/identity/identity.module.js';
import { StaffModule } from '../../../src/staff/staff.module.js';
import { A03CostingController } from './controller.js';
import { A03CostingService } from './service.js';

// Test-only app. Deliberately never import normal AppModule/InquiriesModule.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [A03CostingController],
  providers: [A03CostingService],
})
export class A03DevelopmentModule {
  static forReceipt(receipt: A03Receipt): DynamicModule {
    return {
      module: A03DevelopmentModule,
      providers: [
        {
          provide: A03_DEV_RECEIPT,
          useValue: Object.freeze({
            ...receipt,
            l: Object.freeze({
              ...receipt.l,
              c: Object.freeze({
                ...receipt.l.c,
                a02: Object.freeze({
                  ...receipt.l.c.a02,
                  a01: Object.freeze({ ...receipt.l.c.a02.a01 }),
                }),
              }),
            }),
          }),
        },
      ],
    };
  }
}
