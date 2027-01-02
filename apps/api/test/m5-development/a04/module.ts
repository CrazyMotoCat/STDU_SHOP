import { Module, type DynamicModule } from '@nestjs/common';
import type { A04Receipt } from './install/ownership.js';
import { A04_DEV_RECEIPT } from './profile.js';
import { DatabaseModule } from '../../../src/database/database.module.js';
import { IdentityModule } from '../../../src/identity/identity.module.js';
import { StaffModule } from '../../../src/staff/staff.module.js';
import { A04QuoteController } from './controller.js';
import { A04QuoteService } from './service.js';

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
// Quote-only isolated 07; no prior CostingModule, actual InquiriesModule,
// AppModule, public route, scanner, file, notification or publication module.
@Module({
  imports: [DatabaseModule, IdentityModule, StaffModule],
  controllers: [A04QuoteController],
  providers: [A04QuoteService],
})
export class A04DevelopmentModule {
  static forReceipt(receipt: A04Receipt): DynamicModule {
    return {
      module: A04DevelopmentModule,
      providers: [
        {
          provide: A04_DEV_RECEIPT,
          useValue: freeze(structuredClone(receipt)),
        },
      ],
    };
  }
}
