/** Test-only separate Nest process: receives only runtime credentials and
 * non-privileged identity receipts through an explicit allowlist/IPC. */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {
  type NestInterceptor,
  type ExecutionContext,
  type CallHandler,
} from '@nestjs/common';
import type { StaffRequest } from '../../../src/identity/request.js';
import {
  DATABASE,
  type PrismaDatabase,
} from '../../../src/database/database.module.js';
import { createA04DevelopmentApp } from './app.factory.js';
import type { A04Receipt } from './install/ownership.js';
import type { RedisProof } from '../profile.js';

type Command =
  | { kind: 'BOOT'; receipt: A04Receipt; redisProof: RedisProof }
  | { kind: 'ARM'; gateId: string; actorId: string; path: string }
  | { kind: 'RELEASE'; gateId: string }
  | { kind: 'CLOSE' };
let app: Awaited<ReturnType<typeof createA04DevelopmentApp>> | undefined;
let gate:
  | {
      id: string;
      actorId: string;
      path: string;
      waiting: Promise<void>;
      release: () => void;
    }
  | undefined;
let booting = false;
const send = (payload: object) => process.send?.(payload);
class Gate implements NestInterceptor {
  async intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest<StaffRequest>();
    const g = gate;
    if (
      g &&
      req.method === 'POST' &&
      req.path === g.path &&
      req.staff?.id === g.actorId
    ) {
      send({ kind: 'REACHED', gateId: g.id });
      await g.waiting;
    }
    return next.handle();
  }
}
async function close() {
  gate?.release();
  if (app) await app.close();
}
process.once('disconnect', () => void close().finally(() => process.exit(0)));
process.on('message', (message: Command) => {
  void (async () => {
    switch (message.kind) {
      case 'BOOT': {
        assert(!booting && !app);
        booting = true;
        assert.equal(process.env.M5_A04_RECEIPT_FILE, undefined);
        assert.equal(process.env.M5_A03_RECEIPT_FILE, undefined);
        assert.equal(process.env.M5_A02_L_RECEIPT_FILE, undefined);
        assert.equal(process.env.M5_A02_C_RECEIPT_FILE, undefined);
        assert.equal(process.env.M5_A02_RECEIPT_FILE, undefined);
        assert.equal(process.env.M5_A01_RECEIPT_FILE, undefined);
        assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
        assert.equal(process.env.M5_A01_FIXTURE_DATABASE_URL, undefined);
        app = await createA04DevelopmentApp(
          message.receipt,
          message.redisProof,
          (a) => {
            a.useGlobalInterceptors(new Gate());
          },
        );
        await app.listen(0, '127.0.0.1');
        const [row] = await app.get<PrismaDatabase>(DATABASE).$queryRaw<
          { role: string; db: string; restricted: boolean }[]
        >`SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') restricted`;
        assert.deepEqual(row, {
          role: message.receipt.m.l.c.a02.a01.runtimeRole,
          db: message.receipt.m.l.c.a02.a01.databaseName,
          restricted: true,
        });
        send({
          kind: 'READY',
          url: await app.getUrl(),
          role: row?.role,
          db: row?.db,
          restricted: row?.restricted,
        });
        break;
      }
      case 'ARM': {
        assert(app && !gate);
        let release!: () => void;
        const waiting = new Promise<void>((r) => {
          release = r;
        });
        gate = {
          id: message.gateId,
          actorId: message.actorId,
          path: message.path,
          waiting,
          release,
        };
        send({ kind: 'ARMED', gateId: message.gateId });
        break;
      }
      case 'RELEASE': {
        assert(gate?.id === message.gateId);
        gate.release();
        gate = undefined;
        break;
      }
      case 'CLOSE': {
        await close();
        send({ kind: 'CLOSED' });
        process.disconnect();
        break;
      }
      default:
        throw Error('A04_CHILD_PROTOCOL_INVALID');
    }
  })().catch(async (error: unknown) => {
    const message =
      error instanceof Error
        ? error.name + ': ' + error.message
        : 'A02 L child startup';
    console.error(
      message.replace(/(?:postgres(?:ql)?|redis):\/\/[^\s]+/g, '[redacted]'),
    );
    send({ kind: 'FAILED' });
    await close().catch(() => {});
    process.exit(1);
  });
});
