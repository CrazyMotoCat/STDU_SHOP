import { randomUUID } from 'node:crypto';
import { createApiApp } from '../../src/app.factory.js';

// One real anonymous create on the disposable R1-007B database. A separate
// process is essential: the staff browser API stays in its HTTPS profile, and
// the public inquiry entry point is not enabled in that process.
const db = new URL(process.env.STAFF_DATABASE_URL ?? '');
const redis = new URL(process.env.REDIS_URL ?? '');
const tag = process.argv[2] ?? '';
if (
  !/^[a-f0-9]{8}$/.test(tag) ||
  db.hostname !== '127.0.0.1' ||
  db.pathname !== '/stdu_r1_007b_test' ||
  db.username !== 'stdu_runtime' ||
  redis.hostname !== '127.0.0.1' ||
  process.env.APP_ENV !== 'development' ||
  process.env.INQUIRY_PUBLIC_ENABLED !== 'true' ||
  process.env.COOKIE_PROFILE !== 'loopback'
) {
  throw new Error(
    'SRC-07 intake requires the isolated loopback R1-007B fixture.',
  );
}

const app = await createApiApp();
try {
  app.useLogger(false);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  if (!address || typeof address === 'string')
    throw new Error('No intake port');
  const response = await fetch(
    `http://127.0.0.1:${address.port}/v1/public/inquiries`,
    {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:3000',
        'Content-Type': 'application/json',
        'Idempotency-Key': 'm3-direct-' + randomUUID(),
      },
      body: JSON.stringify({
        kind: 'EQUIPMENT',
        contact: { contactName: 'SRC-07 TEST', email: 'src07@example.invalid' },
        equipmentLines: ['A', 'B'].map((suffix, index) => ({
          rawTitle: `TEST Device ${tag} ${suffix}`,
          manufacturerName: 'Northwind Devices',
          originalSku: `NW-SRC07-${tag}-${suffix}`,
          quantity: index === 0 ? '8' : '2,50',
          unit: 'шт',
          notes: 'SRC07 fixture note not for comparison',
        })),
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  const result = await response.json();
  if (
    response.status !== 201 ||
    !/^inq-[a-f0-9]{24}$/.test(result.data?.publicReference ?? '')
  )
    throw new Error(
      'SRC-07 synthetic public intake did not return its 201 receipt.',
    );
  console.log('SRC07_INTAKE ' + result.data.publicReference);
} finally {
  await app.close();
}
