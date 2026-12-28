import { HttpException } from '@nestjs/common';
export class Cat03Error extends HttpException {
  readonly code = 'IDEMPOTENCY_CONFLICT';
  constructor() {
    super('The idempotency key was used for a different upload.', 409);
  }
}
