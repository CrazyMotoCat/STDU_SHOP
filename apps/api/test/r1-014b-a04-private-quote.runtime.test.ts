import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fork, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { IdentityCrypto } from '../src/identity/crypto.js';

type Obj = Record<string, unknown>;
type Http = { status: number; body: Obj; headers: Headers };
type Ack = { id: string; version: number; draftVersionId: string };
type Actor = { id: string; roleId: string; web: StaffAgent };
type Offer = {
  offerRef: string;
  revisionRef: string;
  amount: string;
  supplierRef: string;
  supplierVersionRef: string;
  matchRef: string;
  monetaryBasisRevisionRef: string;
  unitEvidenceRef: string;
  billingEvidenceRef: string;
  amountEvidenceRef: string;
  fxEvidenceRef: string;
  current: boolean;
  profileRef: string;
  expiry: string;
};
type Fixture = {
  inquiryId: string;
  basisId: string;
  basisDigest: string;
  profileId: string;
  sellerRef: string;
  wrongProfile: string;
  productRef: string;
  productVersionRef: string;
  occurrences: [string, string];
  offers: [Offer, Offer, Offer, Offer];
};
type Picked = {
  occurrenceRef: string;
  ordinal: number;
  kind: string;
  productRef?: string;
  productVersionRef?: string;
  quantity?: string;
  unit?: string;
  bindingId?: string;
  parentChoiceVersionRef?: string | null;
  decidedBy?: string;
  decidedAt?: string;
  reason?: string;
  receipt?: {
    id: string;
    selectedBy: string;
    selectedAt: string;
    reason: string;
    sourceSnapshot: Obj;
  } | null;
};
type Breakdown = {
  id: string;
  inquiryId: string;
  version: number;
  draftVersionId: string;
  parentDraftVersionRef: string | null;
  projection: 'FULL' | 'REDUCED';
  occurrences: Picked[];
  technicalBasisDigest?: string;
  inputDigest?: string;
};
const ORIGIN = 'http://127.0.0.1:3000';
const route = '/v1/staff/costings';
const financeReads = [
  'suppliers.read',
  'suppliers.offers.read',
  'catalog.products.read',
  'catalog.references.read',
  'sellers.read',
];
const all = [
  'pricing.costings.read',
  'pricing.costings.write',
  'pricing.procurement.select',
  'inquiries.read_assigned',
  'inquiries.read_all',
  ...financeReads,
];
const seen = {
  http: 0,
  negativeHttp: 0,
  sqlDenials: 0,
  raceWitnesses: 0,
  qLateFailureWitnesses: 0,
  qExpiryWitnesses: 0,
  qAuthorizationChangeWitnesses: 0,
  qEarlierSourceExpiryWitnesses: 0,
};
const nowISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const enabled = process.env.M5_A04_TEST_ENABLED === 'true';
const directSchemaProof = process.env.M5_A04_DIRECT_SCHEMA_PROOF === 'true';
let apiBase = '';
function obj(x: unknown): Obj {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {};
}
function data<T>(r: Http): T {
  return r.body.data as T;
}
function eqKeys(x: unknown, keys: string[]) {
  assert.deepEqual(Object.keys(obj(x)).sort(), keys.sort());
}
function ok(r: Http, status: number, code?: string) {
  assert.equal(r.status, status, String(r.body.code ?? 'response status'));
  if (status >= 400) {
    seen.negativeHttp++;
    if (code) assert.equal(r.body.code, code);
  }
  return r;
}
function error(r: Http, status: number, code?: string) {
  return ok(r, status, code);
}
class StaffAgent {
  private readonly cookies = new Map<string, string>();
  constructor(readonly name: string) {}
  cookie() {
    return [...this.cookies].map(([n, v]) => n + '=' + v).join('; ');
  }
  private remember(headers: Headers) {
    for (const item of headers.getSetCookie()) {
      const pair = item.split(';', 1)[0] ?? '';
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const n = pair.slice(0, i),
        v = pair.slice(i + 1);
      if (!v || /max-age=0/i.test(item)) this.cookies.delete(n);
      else this.cookies.set(n, v);
    }
  }
  async request(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      raw?: string;
      headers?: Record<string, string>;
      csrf?: string | null;
      cookie?: string | null;
      origin?: string | null;
    } = {},
  ): Promise<Http> {
    const headers = new Headers({
      Accept: 'application/json',
      ...(opts.headers ?? {}),
    });
    if (opts.origin !== null) headers.set('Origin', opts.origin ?? ORIGIN);
    const c = opts.cookie === undefined ? this.cookie() : opts.cookie;
    if (c) headers.set('Cookie', c);
    if (
      (opts.body !== undefined || opts.raw !== undefined) &&
      !headers.has('content-type')
    )
      headers.set('Content-Type', 'application/json');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && opts.csrf !== null) {
      const token = opts.csrf ?? (await this.csrf());
      headers.set('X-CSRF-Token', token);
      const current = opts.cookie === undefined ? this.cookie() : opts.cookie;
      if (current) headers.set('Cookie', current);
    }
    const response = await fetch(apiBase + path, {
      method,
      headers,
      body:
        opts.raw ??
        (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    seen.http++;
    this.remember(response.headers);
    return {
      status: response.status,
      body: obj(await response.json()),
      headers: response.headers,
    };
  }
  async csrf() {
    const r = ok(await this.request('GET', '/v1/staff/auth/csrf'), 200);
    const token = data<{ token: string }>(r).token;
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    return token;
  }
  async login(email: string, password: string) {
    const result = await this.request('POST', '/v1/staff/auth/login', {
      body: { email, password },
    });
    ok(result, 200);
    assert(this.cookie().length > 0);
  }
  async write(
    path: string,
    body: unknown,
    version: number,
    key: string = randomUUID(),
  ) {
    return this.request('POST', path, {
      body,
      headers: { 'If-Match': '"' + version + '"', 'Idempotency-Key': key },
    });
  }
}
function checkAck(r: Http, version: number) {
  ok(r, 201);
  const a = data<Ack>(r);
  eqKeys(a, ['id', 'version', 'draftVersionId']);
  assert.match(a.id, uuid);
  assert.match(a.draftVersionId, uuid);
  assert.equal(a.version, version);
  assert.equal(r.headers.get('etag'), '"' + version + '"');
  eqKeys(r.body, ['data', 'meta']);
  eqKeys(r.body.meta, ['requestId']);
  return a;
}
function unknown(occurrenceRef: string, reason = 'No authority yet') {
  return { kind: 'UNKNOWN', occurrenceRef, reason };
}
function chosen(
  occurrenceRef: string,
  o: Offer,
  reason = 'Private test rationale',
) {
  return {
    kind: 'NEW_CHOICE',
    occurrenceRef,
    offerRef: o.offerRef,
    offerRevisionRef: o.revisionRef,
    reason,
    unitConfirmation: {
      kind: 'IDENTICAL',
      priceUnit: 'PCS',
      requestedUnit: 'PCS',
      evidenceRef: o.unitEvidenceRef,
    },
    billingConfirmation: {
      kind: 'AS_CONVERTED',
      evidenceRef: o.billingEvidenceRef,
    },
    amountBasisConfirmation: {
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      operation: 'WHOLE_QUOTED',
      evidenceRef: o.amountEvidenceRef,
    },
    fxConfirmation: {
      kind: 'IDENTICAL_CURRENCY',
      fromCurrency: 'DST',
      toCurrency: 'DST',
      evidenceRef: o.fxEvidenceRef,
    },
  };
}
function createBody(f: Fixture) {
  return {
    inquiryId: f.inquiryId,
    technicalBasisVersionRef: f.basisId,
    sellerFinancialProfileVersionRef: f.profileId,
    calculationCurrency: 'DST',
  };
}
function successor(a: Ack, procurementDecisions: unknown[]) {
  return { parentDraftVersionRef: a.draftVersionId, procurementDecisions };
}
const successorPath = (id: string) => route + '/' + id + '/draft-versions';
const breakdownPath = (id: string, draftId: string) =>
  route + '/' + id + '/versions/' + draftId + '/breakdown';
function occ(b: Breakdown, ref: string) {
  const x = b.occurrences.find((o) => o.occurrenceRef === ref);
  assert(x);
  return x;
}
function full(r: Http) {
  const b = data<Breakdown>(ok(r, 200));
  assert.equal(b.projection, 'FULL');
  assert.match(b.inputDigest ?? '', /^[a-f0-9]{64}$/);
  assert.match(b.technicalBasisDigest ?? '', /^[a-f0-9]{64}$/);
  return b;
}
function privateReceipt(x: Picked) {
  assert(x.receipt);
  assert.match(x.receipt.id, uuid);
  assert.match(x.receipt.selectedAt, nowISO);
  assert.match(x.decidedAt ?? '', nowISO);
  return x.receipt;
}
const cases: string[] = [];
const calcPermission = 'pricing.costings.calculate';
const allA02 = [...all, calcPermission];
let app: ChildProcess | undefined;
function childMessage(kind: string, gateId?: string): Promise<Obj> {
  const child = app;
  assert(child);
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    const onMessage = (m: unknown) => {
      const x = obj(m);
      if (x.kind === 'FAILED') {
        done();
        reject(Error('A01 Nest child failed'));
      } else if (
        x.kind === kind &&
        (gateId === undefined || x.gateId === gateId)
      ) {
        done();
        resolve(x);
      }
    };
    const onExit = () => {
      done();
      reject(Error('A01 Nest child exited'));
    };
    const onError = () => {
      done();
      reject(Error('A01 Nest child IPC failed'));
    };
    const timer = setTimeout(() => {
      done();
      reject(Error('A01 Nest child ' + kind + ' deadline'));
    }, 12000);
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}
async function waitFor(p: Promise<unknown>, name: string) {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      p,
      new Promise((_, no) => {
        t = setTimeout(() => no(Error(name + ' deadline')), 7000);
      }),
    ]);
  } finally {
    clearTimeout(t);
  }
}
type Installer = typeof import('./m5-development/install/ownership.js');
type Factory = typeof import('./m5-development/app.factory.js');
let installer: Installer;
type A02Installer = typeof import('./m5-development/a02/install/ownership.js');
let a02Installer: A02Installer;
type A02Receipt = Parameters<A02Installer['installA02Profile']>[1];
type CInstaller = typeof import('./m5-development/a02/c/install/ownership.js');
let cInstaller: CInstaller;
type CReceipt = Parameters<CInstaller['installA02CProfile']>[1];
let cReceipt: CReceipt;
type LInstaller = typeof import('./m5-development/a02/l/install/ownership.js');
let lInstaller: LInstaller;
type LReceipt = Parameters<LInstaller['installA02LProfile']>[1];
let lReceipt: LReceipt;
type MInstaller = typeof import('./m5-development/a03/install/ownership.js');
let mInstaller: MInstaller;
type MReceipt = Parameters<MInstaller['installA03Profile']>[1];
let mReceipt: MReceipt;
type QInstaller = typeof import('./m5-development/a04/install/ownership.js');
let qInstaller: QInstaller;
type QReceipt = Parameters<QInstaller['installA04Profile']>[1];
let qReceipt: QReceipt;
let a02Receipt: A02Receipt;
type InstanceReceipt = Parameters<Factory['createM5DevelopmentApp']>[0];
type RedisProof = Parameters<Factory['createM5DevelopmentApp']>[1];
let receipt: InstanceReceipt,
  redisProof: RedisProof,
  ownerUri: string,
  fixtureUri: string;
let owner: Client, fixture: Client, nativeRuntime: Client;
let manager: Actor, engineer: Actor, legacyManager: Actor;
const clients = new Set<Client>();
const uri = (name: string) => {
  const u = process.env[name];
  assert(u, 'Missing isolated environment');
  return u;
};
async function connect(connectionString: string, name: string) {
  const c = new Client({
    connectionString,
    application_name: name,
    connectionTimeoutMillis: 3000,
    query_timeout: 10000,
    statement_timeout: 9000,
  });
  c.on('error', () => {});
  await c.connect();
  clients.add(c);
  return c;
}
async function closeClient(c: Client) {
  try {
    await c.end();
  } finally {
    clients.delete(c);
  }
}
async function queryOne(c: Client, text: string, args: unknown[] = []) {
  const result = await c.query(text, args);
  assert.equal(result.rows.length, 1);
  return result.rows[0] as Obj;
}
async function proveOwner(c: Client) {
  const row = await queryOne(
    c,
    'SELECT current_database() db,current_user::text role,session_user::text session,host(inet_server_addr()) host,inet_server_port() port,(SELECT system_identifier::text FROM pg_control_system()) system,(SELECT oid::text FROM pg_database WHERE datname=current_database()) oid,to_char(pg_postmaster_start_time() AT TIME ZONE \'UTC\',\'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') boot',
  );
  assert.deepEqual(row, {
    db: receipt.databaseName,
    role: receipt.ownerRole,
    session: receipt.ownerRole,
    host: receipt.host,
    port: receipt.port,
    system: receipt.systemIdentifier,
    oid: receipt.databaseOid,
    boot: receipt.postmasterStartedAt,
  });
}
async function closeApp() {
  if (!app) return;
  const child = app;
  try {
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    if (child.connected) child.send({ kind: 'CLOSE' });
    await waitFor(exited, 'owned Nest child shutdown');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
    app = undefined;
  }
}
async function startApp(
  stage: 'a01' | 'a02' | 'a02-c' | 'a02-l' | 'a03' | 'a04' = 'a04',
) {
  assert(!app);
  // Deliberately pass no privileged capability path and no owner/fixture DSN.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      [
        'PATH',
        'HOME',
        'LD_LIBRARY_PATH',
        'LANG',
        'LC_ALL',
        'APP_ENV',
        'NODE_ENV',
        'M5_DEVELOPMENT_ISOLATED',
        'HOST',
        'PORT',
        'COOKIE_PROFILE',
        'STAFF_ORIGINS',
        'STAFF_DATABASE_URL',
        'DATABASE_URL',
        'REDIS_URL',
        'SESSION_HMAC_KEY',
        'RATE_LIMIT_KEY',
        'CHECKPOINT_DISABLE',
        'INQUIRY_PUBLIC_ENABLED',
        'SUPPLIER_INGESTION_WORKER_ENABLED',
      ].includes(k),
    ),
  );
  assert(!Object.values(env).includes(ownerUri));
  assert(!Object.values(env).includes(fixtureUri));
  app = fork(
    fileURLToPath(
      new URL(
        stage === 'a01'
          ? './m5-development/a01-native-app-child.ts'
          : stage === 'a02'
            ? './m5-development/a02/a02-native-app-child.ts'
            : stage === 'a02-c'
              ? './m5-development/a02/c-native-app-child.ts'
              : stage === 'a02-l'
                ? './m5-development/a02/l-native-app-child.ts'
                : stage === 'a03'
                  ? './m5-development/a03/m-native-app-child.ts'
                  : './m5-development/a04/q-native-app-child.ts',
        import.meta.url,
      ),
    ),
    [],
    {
      env: {
        ...env,
        M5_DEVELOPMENT_ISOLATED:
          stage === 'a01'
            ? 'a01-v1'
            : stage === 'a02'
              ? 'a02-v1'
              : stage === 'a02-c'
                ? 'a02-c-v1'
                : stage === 'a02-l'
                  ? 'a02-l-v1'
                  : stage === 'a03'
                    ? 'a03-margin-v1'
                    : 'a04-private-quote-v1',
        TSX_TSCONFIG_PATH: fileURLToPath(
          new URL('../tsconfig.check.json', import.meta.url),
        ),
      },
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  // Child errors stay sanitized; raw application diagnostics cannot expose secrets in public logs.
  let diagnostic = '';
  app.stderr?.on('data', (b: Buffer) => {
    if (diagnostic.length < 8192)
      diagnostic += b.toString().slice(0, 8192 - diagnostic.length);
  });
  app.once('exit', (code) => {
    if (code && diagnostic) {
      for (const [key, value] of Object.entries(env)) {
        if (value && /(?:KEY|URL)$/.test(key))
          diagnostic = diagnostic.replaceAll(value, '[redacted]');
      }
      diagnostic = diagnostic.replace(
        /(?:postgres(?:ql)?|redis):\/\/[^\s]+/g,
        '[redacted]',
      );
      console.error('A01_CHILD_DIAGNOSTIC', diagnostic);
    }
  });
  const ready = childMessage('READY');
  app.send({
    kind: 'BOOT',
    receipt:
      stage === 'a01'
        ? receipt
        : stage === 'a02'
          ? a02Receipt
          : stage === 'a02-c'
            ? cReceipt
            : stage === 'a02-l'
              ? lReceipt
              : stage === 'a03'
                ? mReceipt
                : qReceipt,
    redisProof,
  });
  const row = await ready;
  apiBase = String(row.url);
  assert.match(apiBase, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(
    { role: row.role, db: row.db, restricted: row.restricted },
    { role: receipt.runtimeRole, db: receipt.databaseName, restricted: true },
  );
}
async function actor(permissions: string[], label: string): Promise<Actor> {
  const id = randomUUID(),
    roleId = randomUUID(),
    email = 'm5qa-' + label + '-' + id.slice(0, 8) + '@example.invalid',
    password = 'M5 synthetic ' + randomBytes(24).toString('base64url') + '!';
  const passwordHash = await new IdentityCrypto().hashPassword(password, email);
  await owner.query('BEGIN');
  try {
    await owner.query(
      "INSERT INTO role(id,code,name,state) VALUES($1,$2,$3,'ACTIVE')",
      [roleId, 'm5qa-' + label + '-' + id.slice(0, 8), 'Synthetic ' + label],
    );
    const p = await owner.query(
      'SELECT id,code FROM permission WHERE code=ANY($1::text[]) ORDER BY code',
      [permissions],
    );
    assert.deepEqual(
      p.rows.map((x) => x.code),
      [...permissions].sort(),
    );
    await owner.query(
      'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
      [roleId, permissions],
    );
    await owner.query(
      "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state,password_change_required) VALUES($1,$2,$2,$3,$4,'ACTIVE',false)",
      [id, email, 'Synthetic ' + label, passwordHash],
    );
    await owner.query(
      'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$2)',
      [id, roleId],
    );
    await owner.query('COMMIT');
  } catch (e) {
    await owner.query('ROLLBACK');
    throw e;
  }
  const web = new StaffAgent(label);
  await web.login(email, password);
  return { id, roleId, web };
}
async function makeFixture(
  assigned: Actor = manager,
  engineerActor: Actor = engineer,
  expiry = '2099-12-31T23:59:59.987654Z',
): Promise<Fixture> {
  const inquiryId = randomUUID(),
    basisId = randomUUID(),
    profileId = randomUUID(),
    wrongProfile = randomUUID(),
    sellerRef = randomUUID(),
    wrongSeller = randomUUID(),
    productRef = randomUUID(),
    productVersionRef = randomUUID(),
    basisDigest = sha('synthetic-basis:' + basisId),
    occurrences: [string, string] = [randomUUID(), randomUUID()];
  await owner.query(
    "INSERT INTO inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code,assigned_manager_user_id,assigned_engineer_user_id) VALUES($1,$2,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE',$3,$4)",
    [
      inquiryId,
      'inq-' + randomBytes(12).toString('hex'),
      assigned.id,
      engineerActor.id,
    ],
  );
  const make = (
    amount: string,
    profileRef = profileId,
    current = true,
    expiry = '2099-12-31T23:59:59.987654Z',
  ): Offer => ({
    offerRef: randomUUID(),
    revisionRef: randomUUID(),
    amount,
    supplierRef: randomUUID(),
    supplierVersionRef: randomUUID(),
    matchRef: randomUUID(),
    monetaryBasisRevisionRef: randomUUID(),
    unitEvidenceRef: randomUUID(),
    billingEvidenceRef: randomUUID(),
    amountEvidenceRef: randomUUID(),
    fxEvidenceRef: randomUUID(),
    current,
    profileRef,
    expiry,
  });
  const offers: [Offer, Offer, Offer, Offer] = [
    make('123.456789', profileId, true, expiry),
    make('9876543210.000123'),
    make('2.5', wrongProfile),
    make('111.11', profileId, false),
  ];
  await fixture.query('BEGIN');
  try {
    await fixture.query(
      'INSERT INTO m5dev.fixture_basis(id,inquiry_id,digest,is_current) VALUES($1,$2,$3,true)',
      [basisId, inquiryId, basisDigest],
    );
    await fixture.query(
      "INSERT INTO m5dev.fixture_seller_profile(id,seller_ref,currency,is_current) VALUES($1,$2,'DST',true),($3,$4,'DST',true)",
      [profileId, sellerRef, wrongProfile, wrongSeller],
    );
    for (let i = 0; i < 2; i++)
      await fixture.query(
        "INSERT INTO m5dev.fixture_occurrence(basis_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,$3,$4,$5,$6,'PCS')",
        [
          basisId,
          occurrences[i],
          i + 1,
          productRef,
          productVersionRef,
          i === 0 ? '2.125' : '7.5',
        ],
      );
    if (process.env.M5_DEVELOPMENT_ISOLATED === 'a01-v1')
      for (const o of offers)
        await fixture.query(
          `INSERT INTO m5dev.fixture_offer_revision(revision_ref,offer_ref,supplier_ref,supplier_version_ref,seller_profile_ref,product_ref,product_version_ref,effective_match_ref,monetary_basis_revision_ref,amount,currency,unit,source_observed_at,recorded_at,expires_at,cutoff_at,is_current,supplier_active,offer_active,match_current,unit_evidence_ref,billing_evidence_ref,amount_basis_evidence_ref,fx_evidence_ref)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'DST','PCS','2020-01-01T00:00:00.123456Z','2020-01-01T00:00:00.654321Z',$16,$16,$11,true,true,true,$12,$13,$14,$15)`,
          [
            o.revisionRef,
            o.offerRef,
            o.supplierRef,
            o.supplierVersionRef,
            o.profileRef,
            productRef,
            productVersionRef,
            o.matchRef,
            o.monetaryBasisRevisionRef,
            o.amount,
            o.current,
            o.unitEvidenceRef,
            o.billingEvidenceRef,
            o.amountEvidenceRef,
            o.fxEvidenceRef,
            o.expiry,
          ],
        );
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  return {
    inquiryId,
    basisId,
    basisDigest,
    profileId,
    sellerRef,
    wrongProfile,
    productRef,
    productVersionRef,
    occurrences,
    offers,
  };
}
async function readFull(a: Ack, actor: Actor = manager) {
  return full(
    await actor.web.request('GET', breakdownPath(a.id, a.draftVersionId)),
  );
}
async function nativeAudit(a: Ack, actor: Actor, counts: number[]) {
  const result = await owner.query(
    "SELECT actor_user_id::text actor,entity_id::text entity,entity_type,changes,reason_code FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved') AND outcome='SUCCESS' AND entity_id=$1 AND changes->>'draftVersionId'=$2",
    [a.id, a.draftVersionId],
  );
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.actor, actor.id);
  assert.equal(row.entity, a.id);
  assert.equal(row.entity_type, 'Costing');
  eqKeys(row.changes, [
    'inquiryId',
    'draftVersionId',
    'version',
    'occurrenceCount',
    'newChoiceCount',
    'rebindCount',
    'unknownCount',
  ]);
  assert.equal(row.changes.version, a.version);
  assert.equal(row.changes.occurrenceCount, 2);
  assert.deepEqual(
    [
      row.changes.newChoiceCount,
      row.changes.rebindCount,
      row.changes.unknownCount,
    ],
    counts,
  );
  assert(!JSON.stringify(row.changes).includes('Private test rationale'));
  assert(!JSON.stringify(row.changes).includes('123.456789'));
}
function sealCase(name: string) {
  cases.push(name);
}

type SourceSnapshot =
  import('./m5-development/a02/procurement.js').A02SourceSnapshot;
type A02ChoiceReceipt =
  import('./m5-development/a02/procurement.js').A02ChoiceReceipt;
type PureInput =
  import('./m5-development/a02/procurement.js').A02ProcurementInput;
type PureResult =
  import('./m5-development/a02/procurement.js').A02ProcurementResult;
type WithoutRef<T> = T extends unknown ? Omit<T, 'receiptRef'> : never;
type A02Offer = {
  offerRef: string;
  revisionRef: string;
  source: SourceSnapshot;
  unitConfirmation: WithoutRef<A02ChoiceReceipt['unitConfirmation']>;
  billingConfirmation: WithoutRef<A02ChoiceReceipt['billingConfirmation']>;
  amountBasisConfirmation: WithoutRef<
    A02ChoiceReceipt['amountBasisConfirmation']
  >;
  fxConfirmation: WithoutRef<A02ChoiceReceipt['fxConfirmation']>;
};
type A02Fixture = Fixture & {
  policyId: string;
  a02Offers: [A02Offer, A02Offer];
};
type CalcAck = Ack & { calculationVersionId: string };
type Root = Ack & {
  inquiryId: string;
  currentCalculationVersionId: string | null;
};
type Calculation = {
  id: string;
  calculationVersionId: string;
  draftVersionId: string;
  version: number;
  calculationOrdinal: number;
  projection: 'FULL' | 'REDUCED';
  fullDomainState?: 'INCOMPLETE';
  inputDigest?: string;
  createdBy?: string;
  createdAt?: string;
  input?: PureInput;
  result?: PureResult;
};
const exactPair = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
const sourceAt = '2020-01-01T00:00:00.123456Z',
  recordedAt = '2020-01-01T00:00:00.654321Z',
  farExpiry = '2099-12-31T23:59:59.987654Z';
const calcPath = (id: string) => route + '/' + id + '/calculate';
const resultPath = (a: CalcAck) =>
  route + '/' + a.id + '/calculations/' + a.calculationVersionId;
let predecessor: {
  fixture: Fixture;
  first: Ack;
  selected: Ack;
  createKey: string;
  successorKey: string;
  createInput: unknown;
  successorInput: unknown;
  breakdown: Breakdown;
  history: Obj;
};
async function historicalA01(f: Fixture, a: Ack): Promise<Obj> {
  const row = await queryOne(
    owner,
    `SELECT
    (SELECT jsonb_agg(jsonb_build_object('id',d.id,'costing_id',d.costing_id,'no',d.no,'parent_draft_id',d.parent_draft_id,'technical_basis_ref',d.technical_basis_ref,'technical_basis_digest',d.technical_basis_digest,'seller_profile_ref',d.seller_profile_ref,'seller_ref',d.seller_ref,'currency',d.currency,'input_digest',d.input_digest,'created_by',d.created_by,'created_at',d.created_at) ORDER BY d.no) FROM m5dev.draft_version d WHERE d.costing_id=$1 AND d.no<=2) drafts,
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.draft_id,o.ordinal) FROM m5dev.occurrence o WHERE o.costing_id=$1 AND o.draft_id IN(SELECT id FROM m5dev.draft_version WHERE costing_id=$1 AND no<=2)) occurrences,
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM m5dev.choice_receipt r WHERE r.costing_id=$1) receipts,
    (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.draft_id,b.occurrence_ref) FROM m5dev.choice_binding b WHERE b.costing_id=$1) bindings,
    (SELECT jsonb_agg(jsonb_build_object('actor_id',c.actor_id,'action',c.action,'scope_id',c.scope_id,'key',c.key,'request_digest',c.request_digest,'result_id',c.result_id,'result_version',c.result_version,'result_draft_id',c.result_draft_id,'created_at',c.created_at) ORDER BY c.result_version) FROM m5dev.command_receipt c WHERE c.result_id=$1 AND c.result_version<=2) commands,
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.audit_event e WHERE entity_id=$1 AND outcome='SUCCESS' AND action IN('m5.costing.created','m5.costing.draft.saved') AND changes->>'draftVersionId' IN(SELECT id::text FROM m5dev.draft_version WHERE costing_id=$1 AND no<=2)) audits`,
    [a.id],
  );
  assert.equal(f.inquiryId, predecessor?.fixture.inquiryId ?? f.inquiryId);
  return row;
}
async function closeAllClients() {
  for (const c of [...clients]) await closeClient(c);
}
async function seedA02(
  f: Fixture,
  options: { sourceExpiry?: string; fxExpiry?: string } = {},
): Promise<A02Fixture> {
  const policyId = randomUUID();
  const make = (second: boolean): A02Offer => {
    const offerRef = randomUUID(),
      revisionRef = randomUUID(),
      expiry = second ? farExpiry : (options.sourceExpiry ?? farExpiry),
      fxExpiry = second ? farExpiry : (options.fxExpiry ?? farExpiry);
    return {
      offerRef,
      revisionRef,
      source: {
        offerRef,
        offerRevisionRef: revisionRef,
        supplierRef: randomUUID(),
        supplierVersionRef: randomUUID(),
        effectiveMatchRef: randomUUID(),
        monetaryBasisRevisionRef: randomUUID(),
        productRef: f.productRef,
        productVersionRef: f.productVersionRef,
        quotedAmount: second ? '5.125' : '10.125',
        currency: 'SRC',
        priceUnit: 'PACK',
        sourceObservedAt: sourceAt,
        recordedAt,
        expiresAt: expiry,
        cutoffAt: expiry,
      },
      unitConfirmation: {
        kind: 'EXPLICIT_CONVERSION',
        evidenceRef: randomUUID(),
        requestedUnit: 'PCS',
        priceUnit: 'PACK',
        priceUnitsPerRequestedUnit: second
          ? exactPair('1', '7')
          : exactPair('2', '3'),
      },
      billingConfirmation: second
        ? { kind: 'AS_CONVERTED', evidenceRef: randomUUID() }
        : {
            kind: 'MINIMUM_AND_MULTIPLE',
            evidenceRef: randomUUID(),
            minimumPriceUnits: '1.5',
            multiplePriceUnits: '0.25',
          },
      amountBasisConfirmation: {
        operation: second
          ? 'REMOVE_CONFIRMED_INCLUDED'
          : 'ADD_CONFIRMED_NONINCLUDED',
        sourceBasis: second ? 'GROSS_AMOUNT' : 'NET_AMOUNT',
        evidenceRef: randomUUID(),
        costBasisPolicyVersionRef: policyId,
        componentPerPriceUnit: second ? '0.125' : '0.375',
        componentUnit: 'PACK',
        componentCurrency: 'SRC',
      },
      fxConfirmation: {
        kind: 'EXPLICIT_FX',
        evidenceRef: randomUUID(),
        fromCurrency: 'SRC',
        toCurrency: 'DST',
        targetUnitsPerSourceUnit: second
          ? exactPair('13', '9')
          : exactPair('5', '11'),
        sourceRef: randomUUID(),
        rateObservedAt: sourceAt,
        validity: {
          kind: 'EXPLICIT_UNTIL',
          policyVersionRef: randomUUID(),
          validUntil: fxExpiry,
        },
      },
    };
  };
  const a02Offers: [A02Offer, A02Offer] = [make(false), make(true)];
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a03-margin-v1')
    await mInstaller.assertA03FixtureTarget(fixture, mReceipt);
  else if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-l-v1')
    await lInstaller.assertA02LFixtureTarget(fixture, lReceipt);
  else if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-c-v1')
    await cInstaller.assertA02CFixtureTarget(fixture, cReceipt);
  else await a02Installer.assertA02FixtureTarget(fixture, a02Receipt);
  await fixture.query('BEGIN');
  try {
    await fixture.query(
      'INSERT INTO m5dev.fixture_a02_policy(id,seller_profile_ref,is_current) VALUES($1,$2,true)',
      [policyId, f.profileId],
    );
    for (const o of a02Offers) {
      assert.equal(o.fxConfirmation.kind, 'EXPLICIT_FX');
      assert.equal(o.fxConfirmation.validity.kind, 'EXPLICIT_UNTIL');
      await fixture.query(
        `INSERT INTO m5dev.fixture_a02_offer_revision(revision_ref,offer_ref,seller_profile_ref,cost_basis_policy_ref,product_ref,product_version_ref,requested_unit,source_snapshot,unit_confirmation,billing_confirmation,amount_basis_confirmation,fx_confirmation,source_observed_at,recorded_at,expires_at,cutoff_at,fx_rate_observed_at,fx_valid_until,is_current,supplier_active,offer_active,match_current) VALUES($1,$2,$3,$4,$5,$6,'PCS',$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::timestamptz,$13::timestamptz,$14::timestamptz,$14::timestamptz,$15::timestamptz,$16::timestamptz,true,true,true,true)`,
        [
          o.revisionRef,
          o.offerRef,
          f.profileId,
          policyId,
          f.productRef,
          f.productVersionRef,
          JSON.stringify(o.source),
          JSON.stringify(o.unitConfirmation),
          JSON.stringify(o.billingConfirmation),
          JSON.stringify(o.amountBasisConfirmation),
          JSON.stringify(o.fxConfirmation),
          o.source.sourceObservedAt,
          o.source.recordedAt,
          o.source.expiresAt,
          o.fxConfirmation.rateObservedAt,
          o.fxConfirmation.validity.validUntil,
        ],
      );
    }
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  return { ...f, policyId, a02Offers };
}
async function makeA02(
  assigned: Actor = manager,
  options: { sourceExpiry?: string; fxExpiry?: string } = {},
) {
  return seedA02(await makeFixture(assigned), options);
}
function choiceA02(
  occurrenceRef: string,
  o: A02Offer,
  reason = 'Synthetic explicit new procurement evidence',
) {
  return {
    kind: 'NEW_CHOICE',
    occurrenceRef,
    offerRef: o.offerRef,
    offerRevisionRef: o.revisionRef,
    unitEvidenceRef: o.unitConfirmation.evidenceRef,
    billingEvidenceRef: o.billingConfirmation.evidenceRef,
    amountBasisEvidenceRef: o.amountBasisConfirmation.evidenceRef,
    fxEvidenceRef: o.fxConfirmation.evidenceRef,
    reason,
  };
}
function bodyA02(f: A02Fixture) {
  return { ...createBody(f), costBasisPolicyVersionRef: f.policyId };
}
function successorA02(f: A02Fixture, a: Ack, decisions: unknown[]) {
  return {
    parentDraftVersionRef: a.draftVersionId,
    costBasisPolicyVersionRef: f.policyId,
    procurementDecisions: decisions,
  };
}
async function createA02(
  f: A02Fixture,
  a: Actor = manager,
  key = randomUUID(),
) {
  return checkAck(await a.web.write(route, bodyA02(f), 1, key), 1);
}
async function saveA02(
  f: A02Fixture,
  a: Ack,
  actor: Actor,
  decisions: unknown[],
  key = randomUUID(),
) {
  return actor.web.write(
    successorPath(a.id),
    successorA02(f, a, decisions),
    a.version,
    key,
  );
}
function bothChoices(f: A02Fixture) {
  return [
    choiceA02(f.occurrences[0], f.a02Offers[0]),
    choiceA02(f.occurrences[1], f.a02Offers[1]),
  ];
}
async function calculate(
  a: Ack,
  actor: Actor = manager,
  key = randomUUID(),
  body: unknown = { draftVersionRef: a.draftVersionId },
) {
  return actor.web.write(calcPath(a.id), body, a.version, key);
}
function checkCalc(r: Http, version: number, draftId: string) {
  ok(r, 200);
  const a = data<CalcAck>(r);
  eqKeys(a, ['id', 'version', 'draftVersionId', 'calculationVersionId']);
  assert.match(a.calculationVersionId, uuid);
  assert.equal(a.version, version);
  assert.equal(a.draftVersionId, draftId);
  assert.equal(r.headers.get('etag'), '"' + version + '"');
  eqKeys(r.body, ['data', 'meta']);
  eqKeys(r.body.meta, ['requestId']);
  return a;
}
async function root(a: Ack, actor: Actor = manager): Promise<Root> {
  const r = ok(await actor.web.request('GET', route + '/' + a.id), 200),
    v = data<Root>(r);
  eqKeys(v, [
    'id',
    'inquiryId',
    'version',
    'draftVersionId',
    'currentCalculationVersionId',
  ]);
  assert.equal(r.headers.get('etag'), '"' + v.version + '"');
  return v;
}
async function calculation(
  a: CalcAck,
  actor: Actor = manager,
): Promise<Calculation> {
  const c = data<Calculation>(
    ok(await actor.web.request('GET', resultPath(a)), 200),
  );
  assert.equal(c.projection, 'FULL');
  assert.equal(c.id, a.id);
  assert.equal(c.calculationVersionId, a.calculationVersionId);
  assert.equal(c.draftVersionId, a.draftVersionId);
  assert.equal(c.version, a.version);
  assert.equal(c.fullDomainState, 'INCOMPLETE');
  assert.match(c.createdAt ?? '', nowISO);
  assert.match(c.inputDigest ?? '', /^[a-f0-9]{64}$/);
  assert(c.input && c.result);
  return c;
}
async function rootNative(a: Ack) {
  return queryOne(
    owner,
    'SELECT version,current_draft_id::text draft,current_calculation_id::text calc,current_margin_assessment_id::text assessment FROM m5dev.costing_root WHERE id=$1',
    [a.id],
  );
}
function golden(c: Calculation) {
  const r = c.result!;
  assert.equal(r.state, 'CALCULATED');
  assert.deepEqual(r.scope.exactCost, exactPair('13765', '924'));
  assert.equal(r.lines.length, 2);
  const a = r.lines[0]!.result!,
    b = r.lines[1]!.result!;
  assert.deepEqual(
    {
      required: a.requiredPriceUnits,
      billed: a.billedPriceUnits,
      extra: a.extraBilledUnits,
      normalised: a.normalisedUnitCost,
      source: a.sourceExtension,
      target: a.targetExtension,
    },
    {
      required: exactPair('17', '12'),
      billed: exactPair('3', '2'),
      extra: exactPair('1', '12'),
      normalised: exactPair('21', '2'),
      source: exactPair('63', '4'),
      target: exactPair('315', '44'),
    },
  );
  assert.deepEqual(
    {
      required: b.requiredPriceUnits,
      billed: b.billedPriceUnits,
      extra: b.extraBilledUnits,
      normalised: b.normalisedUnitCost,
      source: b.sourceExtension,
      target: b.targetExtension,
    },
    {
      required: exactPair('15', '14'),
      billed: exactPair('15', '14'),
      extra: exactPair('0'),
      normalised: exactPair('5'),
      source: exactPair('75', '14'),
      target: exactPair('325', '42'),
    },
  );
  assert.deepEqual(r.issues, []);
}

// The current test runner owns a genuine A01 -> A02-P -> A02-C sequence in a
// freshly provisioned native test database. Source data is entirely fictional.
// This helper computes the fixture digest independently from the service code.
const canonicalJson = (x: unknown): string => {
  if (Array.isArray(x)) return '[' + x.map(canonicalJson).join(',') + ']';
  if (x && typeof x === 'object') {
    const o = obj(x);
    return (
      '{' +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(x);
};
const unknownComposition = (reason = 'NOT_SELECTED') => ({
  kind: 'UNKNOWN',
  reason,
});
type Slot = { kind: string; subjectRef: string; evidenceRef: string };
function slotOrder(a: Slot, b: Slot) {
  const ka = a.kind + ':' + a.subjectRef + ':' + a.evidenceRef;
  const kb = b.kind + ':' + b.subjectRef + ':' + b.evidenceRef;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}
type CInput =
  import('./m5-development/a02/commercial-coverage.js').A02CommercialCoverageInput;
type CResult =
  import('./m5-development/a02/commercial-coverage.js').A02CommercialCoverageResult;
type CCalculation = Omit<Calculation, 'input' | 'result'> & {
  profile: 'A02_C';
  input: CInput;
  result: CResult;
  procurementProof: { algorithmVersion: string; inputDigest: string };
};
async function seedCPlan(
  f: A02Fixture,
  options: { unknownCoverage?: boolean; validUntil?: string } = {},
) {
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a03-margin-v1')
    await mInstaller.assertA03FixtureTarget(fixture, mReceipt);
  else if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-l-v1')
    await lInstaller.assertA02LFixtureTarget(fixture, lReceipt);
  else await cInstaller.assertA02CFixtureTarget(fixture, cReceipt);
  const economicBasisId = randomUUID(),
    sellableBasisId = randomUUID(),
    planId = randomUUID();
  const [p1, p2] = f.occurrences;
  const work = randomUUID(),
    del = randomUUID();
  const c1 = randomUUID(),
    c2 = randomUUID(),
    c3 = randomUUID(),
    c4 = randomUUID();
  const a = randomUUID(),
    b = randomUUID(),
    d = randomUUID(),
    s1 = randomUUID(),
    s2 = randomUUID(),
    g1 = randomUUID(),
    g2 = randomUUID();
  const ec = [
    {
      economicContributionRef: p1,
      kind: 'PROCUREMENT',
      sourceOccurrenceRefs: [p1],
    },
    {
      economicContributionRef: p2,
      kind: 'PROCUREMENT',
      sourceOccurrenceRefs: [p2],
    },
    { economicContributionRef: work, kind: 'WORK', sourceOccurrenceRefs: [p1] },
    {
      economicContributionRef: del,
      kind: 'LOGISTICS',
      sourceOccurrenceRefs: [p2],
    },
  ];
  const economicBasis = { economicContributions: ec };
  const slots: Slot[] = [];
  function evidence(kind: string, subjectRef: string) {
    const evidenceRef = randomUUID();
    slots.push({ kind, subjectRef, evidenceRef });
    return evidenceRef;
  }
  const common = (costOccurrenceRef: string, economicRef: string) => ({
    costOccurrenceRef,
    coveredEconomicContributionRefs: [economicRef],
    basisOccurrenceRefs: [],
  });
  const laborUnit = randomUUID();
  const costInputs = [
    { ...common(c1, p1), kind: 'PROCUREMENT', procurementOccurrenceRef: p1 },
    { ...common(c2, p2), kind: 'PROCUREMENT', procurementOccurrenceRef: p2 },
    {
      ...common(c3, work),
      kind: 'LABOR',
      confirmationEvidenceRef: evidence('COMPONENT', c3),
      normVersionRef: randomUUID(),
      rateVersionRef: randomUUID(),
      quantityMode: 'COUNT_OF_OPERATIONS',
      normQuantity: '3',
      normUnitRef: laborUnit,
      quantityUnitRef: laborUnit,
      normHoursPerUnit: '0.125',
      complexityFactor: exactPair('7', '3'),
      hourRate: '19.2',
    },
    {
      ...common(c4, del),
      kind: 'LOGISTICS',
      confirmationEvidenceRef: evidence('COMPONENT', c4),
      logisticsKind: 'DELIVERY',
      amount: '1.125',
      conditionVersionRef: randomUUID(),
    },
  ];
  function alloc(
    costOccurrenceRef: string,
    salesLineRef: string,
    amount: ReturnType<typeof exactPair>,
  ) {
    const allocationRef = randomUUID();
    return {
      allocationRef,
      costOccurrenceRef,
      salesLineRef,
      amount,
      evidenceRef: evidence('ALLOCATION', allocationRef),
    };
  }
  const allocations = [
    alloc(c1, a, exactPair('315', '44')),
    alloc(c2, b, exactPair('325', '42')),
    alloc(c3, a, exactPair('84', '5')),
    alloc(c4, d, exactPair('9', '8')),
  ];
  const allocationRecipients = [
    { salesLineRef: a, kind: 'STANDARD' },
    { salesLineRef: b, kind: 'STANDARD' },
    { salesLineRef: d, kind: 'DELIVERY' },
  ];
  const logisticsPlans = [
    {
      costOccurrenceRef: c4,
      mode: 'SEPARATE_LINE',
      evidenceRef: evidence('LOGISTICS', c4),
      salesLineRefs: [d],
    },
  ];
  let sellableBasis: Obj, coverage: Obj;
  const projections = [
    { projectionRef: randomUUID(), salesLineRefs: [a, b, d] },
    { projectionRef: randomUUID(), salesLineRefs: [a, d] },
  ];
  if (options.unknownCoverage) {
    const x = {
      kind: 'UNKNOWN',
      reason: 'Synthetic sellable evidence intentionally unknown',
      evidenceRef: evidence('COVERAGE_UNKNOWN', sellableBasisId),
    };
    sellableBasis = x;
    coverage = structuredClone(x);
  } else {
    const mkPortion = (
      contributionRef: string,
      salesLineRef: string,
      q: ReturnType<typeof exactPair>,
      unit: string,
      treatment: string,
    ) => {
      const portionRef = randomUUID();
      return {
        portionRef,
        contributionRef,
        salesLineRef,
        exactQuantity: q,
        confirmedUnit: unit,
        treatment,
        coverageEvidenceRef: evidence('PORTION', portionRef),
        confirmedBy: manager.id,
        confirmedAt: recordedAt,
        startQuantity: exactPair('0'),
      };
    };
    const contribution = (
      economicOccurrenceRef: string,
      kind: string,
      source: string,
      costOccurrenceRef: string,
      q: ReturnType<typeof exactPair>,
      unit: string,
      line: string,
      treatment: string,
    ) => {
      const sellableContributionRef = randomUUID();
      return {
        sellableContributionRef,
        economicOccurrenceRef,
        kind,
        sourceOccurrenceRefs: [source],
        exactQuantity: q,
        confirmedUnit: unit,
        costOrigin: { kind: 'COST_OWNED', costOccurrenceRef },
        confirmedPortions: [
          mkPortion(sellableContributionRef, line, q, unit, treatment),
        ],
      };
    };
    const anchorRef = randomUUID();
    const contributions = [
      contribution(
        p1,
        'MATERIAL',
        p1,
        c1,
        exactPair('17', '8'),
        'PCS',
        a,
        'INCLUDED_IN_BUNDLE',
      ),
      contribution(
        p2,
        'MATERIAL',
        p2,
        c2,
        exactPair('15', '2'),
        'PCS',
        b,
        'DIRECT_PRICED',
      ),
      contribution(
        work,
        'WORK',
        p1,
        c3,
        exactPair('3'),
        'OPERATION',
        a,
        'INCLUDED_IN_BUNDLE',
      ),
      contribution(
        del,
        'SERVICE',
        p2,
        c4,
        exactPair('1'),
        'SERVICE',
        d,
        'DIRECT_PRICED',
      ),
      {
        sellableContributionRef: anchorRef,
        economicOccurrenceRef: randomUUID(),
        kind: 'FINISHED_PRODUCT',
        sourceOccurrenceRefs: [p1],
        exactQuantity: exactPair('1'),
        confirmedUnit: 'CABINET',
        costOrigin: {
          kind: 'CONFIRMED_FINISHED_PRODUCT',
          evidenceRef: evidence('FINISHED_ANCHOR', anchorRef),
          confirmedBy: manager.id,
          confirmedAt: recordedAt,
          reason: 'Explicit fictional finished-product selling anchor',
        },
        confirmedPortions: [
          mkPortion(anchorRef, a, exactPair('1'), 'CABINET', 'DIRECT_PRICED'),
        ],
      },
    ];
    const technicalOccurrences = [p1, p2].map((occurrenceRef) => ({
      occurrenceRef,
      sellableContributionRefs: contributions
        .filter((x) => x.sourceOccurrenceRefs.includes(occurrenceRef))
        .map((x) => x.sellableContributionRef),
    }));
    const portions = contributions.flatMap((x) =>
      x.confirmedPortions.map((p) => {
        const { startQuantity: _, ...rest } = p;
        void _;
        return structuredClone(rest);
      }),
    );
    sellableBasis = { kind: 'EXPLICIT', technicalOccurrences, contributions };
    coverage = {
      kind: 'EXPLICIT',
      portions,
      salesLines: [
        {
          salesLineRef: a,
          kind: 'BUNDLE',
          sectionRef: s1,
          sourceOccurrenceRefs: [p1],
          saleQuantity: '1',
          saleUnit: 'CABINET',
        },
        {
          salesLineRef: b,
          kind: 'DIRECT',
          sectionRef: s1,
          sourceOccurrenceRefs: [p2],
          saleQuantity: '7.5',
          saleUnit: 'PCS',
        },
        {
          salesLineRef: d,
          kind: 'DIRECT',
          sectionRef: s2,
          sourceOccurrenceRefs: [p2],
          saleQuantity: '1',
          saleUnit: 'SERVICE',
        },
      ],
      sections: [
        { sectionRef: s1, salesLineRefs: [a, b] },
        { sectionRef: s2, salesLineRefs: [d] },
      ],
      quoteGroups: [
        { quoteGroupRef: g1, sectionRefs: [s1] },
        { quoteGroupRef: g2, sectionRefs: [s2] },
      ],
      projections,
    };
  }
  const template = {
    kind: 'A02_C_PLAN_V1',
    allocationRecipients,
    costInputs,
    allocations,
    logisticsPlans,
    coverage,
  };
  const confirmationSlots = slots.sort(slotOrder);
  const templateDigest = sha(canonicalJson(template));
  const validity = options.validUntil ?? farExpiry;
  await fixture.query('BEGIN');
  try {
    for (const [table, rowId, body] of [
      ['fixture_c_economic_basis_version', economicBasisId, economicBasis],
      ['fixture_c_sellable_basis_version', sellableBasisId, sellableBasis],
    ] as const) {
      await fixture.query(
        `INSERT INTO m5dev.${table}(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,is_current,valid_from,valid_until,basis_snapshot) VALUES($1,$2,$3,$4,true,$5,$6,$7::jsonb)`,
        [
          rowId,
          f.basisId,
          f.profileId,
          f.policyId,
          recordedAt,
          validity,
          JSON.stringify(body),
        ],
      );
    }
    await fixture.query(
      `INSERT INTO m5dev.fixture_c_plan_version(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,economic_basis_version_id,sellable_basis_version_id,is_current,valid_from,valid_until,template,template_digest,confirmation_slots) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,$9::jsonb,$10,$11::jsonb)`,
      [
        planId,
        f.basisId,
        f.profileId,
        f.policyId,
        economicBasisId,
        sellableBasisId,
        recordedAt,
        validity,
        JSON.stringify(template),
        templateDigest,
        JSON.stringify(confirmationSlots),
      ],
    );
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  const decision = {
    kind: 'SELECT_PLAN',
    planVersionRef: planId,
    economicBasisVersionRef: economicBasisId,
    sellableBasisVersionRef: sellableBasisId,
    confirmations: confirmationSlots,
    reason: 'Explicit fictional composition plan selection',
  };
  return {
    f,
    planId,
    economicBasisId,
    sellableBasisId,
    decision,
    templateDigest,
    template,
    economicBasis,
    sellableBasis,
    confirmationSlots,
    lines: [a, b, d],
    costRefs: [c1, c2, c3, c4],
  };
}
type CPlan = Awaited<ReturnType<typeof seedCPlan>>;
function bodyC(f: A02Fixture) {
  return { ...bodyA02(f), compositionDecision: unknownComposition() };
}
function successorC(
  p: CPlan,
  a: Ack,
  decisions: unknown[] = bothChoices(p.f),
  compositionDecision: unknown = p.decision,
) {
  return { ...successorA02(p.f, a, decisions), compositionDecision };
}
async function createC(
  f: A02Fixture,
  actor: Actor = manager,
  key = randomUUID(),
) {
  return checkAck(await actor.web.write(route, bodyC(f), 1, key), 1);
}
async function state() {
  const rows = await owner.query(
    `SELECT 'roots' name,count(*)::int count FROM m5dev.costing_root UNION ALL SELECT 'drafts',count(*) FROM m5dev.draft_version UNION ALL SELECT 'cInputs',count(*) FROM m5dev.c_draft_input UNION ALL SELECT 'pReceipts',count(*) FROM m5dev.a02_choice_receipt UNION ALL SELECT 'pBindings',count(*) FROM m5dev.a02_choice_binding UNION ALL SELECT 'calc',count(*) FROM m5dev.calculation_version UNION ALL SELECT 'cResults',count(*) FROM m5dev.c_calculation_result UNION ALL SELECT 'cCosts',count(*) FROM m5dev.c_calculation_cost_result UNION ALL SELECT 'cRecipients',count(*) FROM m5dev.c_calculation_recipient_result UNION ALL SELECT 'cScopes',count(*) FROM m5dev.c_calculation_scope UNION ALL SELECT 'cCoverage',count(*) FROM m5dev.c_calculation_coverage UNION ALL SELECT 'cViews',count(*) FROM m5dev.c_calculation_view UNION ALL SELECT 'lDraft',count(*) FROM m5dev.l_draft_input UNION ALL SELECT 'lReceipts',count(*) FROM m5dev.l_receipt_identity UNION ALL SELECT 'lIdentity',count(*) FROM m5dev.l_pricing_identity UNION ALL SELECT 'lDecisions',count(*) FROM m5dev.l_line_decision UNION ALL SELECT 'lCandidates',count(*) FROM m5dev.l_candidate_rule UNION ALL SELECT 'lDiscounts',count(*) FROM m5dev.l_discount_selection UNION ALL SELECT 'lStages',count(*) FROM m5dev.l_discount_stage UNION ALL SELECT 'lTargets',count(*) FROM m5dev.l_discount_target UNION ALL SELECT 'lResults',count(*) FROM m5dev.l_calculation_result UNION ALL SELECT 'lLines',count(*) FROM m5dev.l_calculation_line UNION ALL SELECT 'lTrace',count(*) FROM m5dev.l_calculation_discount_trace UNION ALL SELECT 'lScope',count(*) FROM m5dev.l_calculation_scope UNION ALL SELECT 'lViews',count(*) FROM m5dev.l_calculation_view UNION ALL SELECT 'lBreakdown',count(*) FROM m5dev.l_calculation_treatment_breakdown UNION ALL SELECT 'mDraft',count(*) FROM m5dev.m_draft_input UNION ALL SELECT 'mBinding',count(*) FROM m5dev.m_draft_binding UNION ALL SELECT 'mResult',count(*) FROM m5dev.m_calculation_result UNION ALL SELECT 'mCheck',count(*) FROM m5dev.m_check UNION ALL SELECT 'mAssessment',count(*) FROM m5dev.m_assessment UNION ALL SELECT 'mDecision',count(*) FROM m5dev.m_decision UNION ALL SELECT 'mCommand',count(*) FROM m5dev.m_decision_command_receipt UNION ALL SELECT 'pLines',count(*) FROM m5dev.calculation_line UNION ALL SELECT 'pScopes',count(*) FROM m5dev.calculation_scope UNION ALL SELECT 'command',count(*) FROM m5dev.command_receipt UNION ALL SELECT 'calcCommand',count(*) FROM m5dev.calculation_command_receipt UNION ALL SELECT 'audit',count(*) FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated','m5.costing.margin.calculated','m5.costing.margin.decided') AND outcome='SUCCESS'`,
  );
  return Object.fromEntries(
    rows.rows.map((x) => [String(x.name), Number(x.count)]),
  );
}
async function calcC(a: CalcAck, actor: Actor = manager) {
  const c = data<CCalculation>(
    ok(await actor.web.request('GET', resultPath(a)), 200),
  );
  assert.equal(c.projection, 'FULL');
  assert.equal(c.profile, 'A02_C');
  assert.equal(c.id, a.id);
  assert.equal(c.calculationVersionId, a.calculationVersionId);
  assert.equal(c.draftVersionId, a.draftVersionId);
  assert.equal(c.version, a.version);
  assert.equal(c.fullDomainState, 'INCOMPLETE');
  assert.match(c.createdAt ?? '', nowISO);
  assert.match(c.inputDigest ?? '', /^[a-f0-9]{64}$/);
  assert.match(c.procurementProof.inputDigest, /^[a-f0-9]{64}$/);
  return c;
}
async function verifyCNative(a: CalcAck, c: CCalculation, p: CPlan) {
  const row = await queryOne(
    owner,
    `SELECT c.algorithm_version,c.input_digest,c.input_snapshot,c.result_snapshot,c.state,c.coverage_state,c.plan_id::text,v.root_generation,v.created_by::text FROM m5dev.c_calculation_result c JOIN m5dev.calculation_version v ON v.id=c.calculation_id WHERE c.calculation_id=$1`,
    [a.calculationVersionId],
  );
  assert.equal(row.algorithm_version, c.result.algorithmVersion);
  assert.equal(row.input_digest, c.inputDigest);
  assert.deepEqual(row.input_snapshot, c.input);
  assert.deepEqual(row.result_snapshot, c.result);
  assert.equal(row.state, c.result.state);
  assert.equal(row.coverage_state, c.result.coverageState);
  assert.equal(row.plan_id, p.planId);
  assert.equal(row.root_generation, a.version);
  assert.equal(row.created_by, manager.id);
  assert.equal(sha(canonicalJson(c.input)), c.inputDigest);
  const audits = await owner.query(
    `SELECT action,reason_code,changes,actor_user_id::text actor FROM audit_event WHERE entity_id=$1 AND outcome='SUCCESS' AND action='m5.costing.composition.calculated' AND changes->>'calculationVersionId'=$2`,
    [a.id, a.calculationVersionId],
  );
  assert.equal(audits.rows.length, 1);
  const audit = audits.rows[0];
  assert.equal(audit.reason_code, 'COST_COMPOSITION_CALCULATED');
  assert.equal(audit.actor, manager.id);
  assert.equal(audit.changes.draftVersionId, a.draftVersionId);
  assert.equal(audit.changes.version, a.version);
  assert(!JSON.stringify(audit.changes).includes('10.125'));
}
function goldenC(c: CCalculation, p: CPlan) {
  assert.equal(c.result.state, 'CALCULATED');
  assert.equal(c.result.coverageState, 'VALIDATED');
  assert.deepEqual(c.result.scope.exactCost, exactPair('303277', '9240'));
  assert.deepEqual(
    c.result.costResult.costLines.map((x) => x.exactCost),
    [
      exactPair('315', '44'),
      exactPair('325', '42'),
      exactPair('84', '5'),
      exactPair('9', '8'),
    ],
  );
  const recipients = new Map(
    c.result.costResult.recipientCosts.map((x) => [
      x.salesLineRef,
      x.exactCost,
    ]),
  );
  assert.deepEqual(
    p.lines.map((x) => recipients.get(x)),
    [exactPair('5271', '220'), exactPair('325', '42'), exactPair('9', '8')],
  );
  const v = c.result.coverage;
  assert(v);
  assert.equal(v.portions.length, 5);
  assert.equal(new Set(v.portions.map((x) => x.portionRef)).size, 5);
  assert.deepEqual(
    v.sections.map((x) => x.exactCost),
    [exactPair('146441', '4620'), exactPair('9', '8')],
  );
}
async function historicalP(a: CalcAck) {
  const row = await queryOne(
    owner,
    `SELECT (SELECT to_jsonb(v)-'composition_profile'-'sales_profile'-'margin_profile' FROM m5dev.calculation_version v WHERE id=$1) calc,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.ordinal) FROM m5dev.calculation_line l WHERE calculation_id=$1) lines,(SELECT to_jsonb(s) FROM m5dev.calculation_scope s WHERE calculation_id=$1) scope,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.calculation_command_receipt c WHERE result_calculation_id=$1) commands,(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM m5dev.a02_choice_receipt r WHERE draft_id=$2) receipts,(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.occurrence_ref) FROM m5dev.a02_choice_binding b WHERE draft_id=$2) bindings,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
    [a.calculationVersionId, a.draftVersionId, a.id],
  );
  return row;
}
let oldP: {
  f: A02Fixture;
  first: Ack;
  selected: Ack;
  calc: CalcAck;
  createKey: string;
  saveKey: string;
  calcKey: string;
  view: Calculation;
  breakdown: Breakdown;
  history: Obj;
};
const childFailed = /A01 Nest child (?:failed|exited|READY deadline)/;
const proofAbsent = async (
  stage: 'a01' | 'a02' | 'a02-c' | 'a02-l' | 'a03',
) => {
  await assert.rejects(startApp(stage), childFailed);
  await closeApp();
};

async function historicalC(a: CalcAck) {
  return queryOne(
    owner,
    `SELECT
    (SELECT to_jsonb(v)-'sales_profile'-'margin_profile' FROM m5dev.calculation_version v WHERE id=$1) pVersion,
    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.ordinal) FROM m5dev.calculation_line l WHERE calculation_id=$1) pLines,
    (SELECT to_jsonb(q) FROM m5dev.calculation_scope q WHERE calculation_id=$1) pScope,
    (SELECT to_jsonb(c) FROM m5dev.c_draft_input c WHERE draft_id=$2) cDraft,
    (SELECT to_jsonb(c) FROM m5dev.c_calculation_result c WHERE calculation_id=$1) cResult,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.cost_occurrence_ref) FROM m5dev.c_calculation_cost_result c WHERE calculation_id=$1) cCosts,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.sales_line_ref) FROM m5dev.c_calculation_recipient_result c WHERE calculation_id=$1) cRecipients,
    (SELECT to_jsonb(c) FROM m5dev.c_calculation_scope c WHERE calculation_id=$1) cScope,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.portion_ref) FROM m5dev.c_calculation_coverage c WHERE calculation_id=$1) cCoverage,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.kind,c.view_ref) FROM m5dev.c_calculation_view c WHERE calculation_id=$1) cViews,
    (SELECT jsonb_agg(to_jsonb(q) ORDER BY q.key) FROM m5dev.calculation_command_receipt q WHERE result_calculation_id=$1) command,
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
    [a.calculationVersionId, a.draftVersionId, a.id],
  );
}
let oldC: {
  p: CPlan;
  first: Ack;
  selected: Ack;
  calc: CalcAck;
  createKey: string;
  saveKey: string;
  calcKey: string;
  view: CCalculation;
  breakdown: Breakdown;
  history: Obj;
};

// Actual L05 fixture source is independent of request DTO. All financial
// facts below are purely fictional DST, sealed under the fixture role.
type LInput =
  import('./m5-development/a02/sales-pricing.js').A02SalesPricingInput;
type LResult =
  import('./m5-development/a02/sales-pricing.js').A02SalesPricingResult;
type LProfile = Extract<
  import('./m5-development/a02/sales-pricing.js').A02SalesSellerProfile,
  { kind: 'CONFIRMED' }
>;
type LTreatment =
  import('./m5-development/a02/sales-pricing.js').A02SalesTreatment;
type LRule = import('./m5-development/a02/sales-pricing.js').A02SalesPriceRule;
type LDiscountStage =
  import('./m5-development/a02/sales-pricing.js').A02SalesDiscountStage;
type LCalculation = Omit<Calculation, 'input' | 'result'> & {
  profile: 'A02_L';
  input: LInput;
  result: LResult;
  procurementProof: { algorithmVersion: string; inputDigest: string };
  compositionProof: { algorithmVersion: string; inputDigest: string };
};
type LSide = 'BASE' | 'TOTAL' | 'BASE_AND_TOTAL';
type LRuleSpec =
  | {
      method: 'FIXED';
      amount: string;
      amountMode: 'LINE_TOTAL';
      authoritySide: LSide;
    }
  | {
      method: 'FIXED';
      amount: string;
      amountMode: 'PER_SALE_UNIT';
      priceUnit: string;
      authoritySide: LSide;
    }
  | { method: 'MARKUP'; markupFraction: ReturnType<typeof exactPair> }
  | {
      method: 'TARGET_MARGIN';
      targetMarginFraction: ReturnType<typeof exactPair>;
    };
type LTreatmentSpec =
  | {
      kind: 'TAX_ADDED' | 'TAX_INCLUDED';
      rateFraction: ReturnType<typeof exactPair>;
    }
  | { kind: 'EXPLICIT_NOT_CHARGED'; reason: string };
type LContext = {
  salesLineRef: string;
  saleQuantity: string;
  saleUnit: string;
  segment: ReturnType<typeof lNa>;
  category: ReturnType<typeof lNa>;
  brand: ReturnType<typeof lNa>;
};
function lNa() {
  return {
    kind: 'EXPLICIT_NOT_APPLICABLE' as const,
    reason: 'Explicit fictional unrestricted selling context',
    evidenceRef: randomUUID(),
  };
}
const lNoCharge: LTreatmentSpec = {
  kind: 'EXPLICIT_NOT_CHARGED',
  reason: 'Explicit fictional no-charge component',
};
const lFixed = (amount: string, authoritySide: LSide): LRuleSpec => ({
  method: 'FIXED',
  amount,
  amountMode: 'LINE_TOTAL',
  authoritySide,
});
const lMarkup = (markupFraction: ReturnType<typeof exactPair>): LRuleSpec => ({
  method: 'MARKUP',
  markupFraction,
});
const lMargin = (
  targetMarginFraction: ReturnType<typeof exactPair>,
): LRuleSpec => ({ method: 'TARGET_MARGIN', targetMarginFraction });
function lAuthority(t: LTreatment): LSide {
  return t.kind === 'TAX_ADDED'
    ? 'BASE'
    : t.kind === 'TAX_INCLUDED'
      ? 'TOTAL'
      : 'BASE_AND_TOTAL';
}
function lUnknown(reason = 'Explicit fictional sales evidence not selected') {
  return { kind: 'UNKNOWN', reason };
}
const lPercent = (
  ordinal: number,
  targets: string[],
  fraction: ReturnType<typeof exactPair>,
): LDiscountStage => ({
  discountRef: randomUUID(),
  versionRef: randomUUID(),
  ordinal,
  targetSalesLineRefs: targets,
  evidenceRef: randomUUID(),
  method: 'PERCENT_ON_RUNNING_AUTHORITY',
  fraction,
});
const lFixedDiscount = (
  ordinal: number,
  side: LSide,
  totalAmount: ReturnType<typeof exactPair>,
  allocations: { salesLineRef: string; amount: ReturnType<typeof exactPair> }[],
): LDiscountStage => ({
  discountRef: randomUUID(),
  versionRef: randomUUID(),
  ordinal,
  targetSalesLineRefs: allocations.map((x) => x.salesLineRef),
  evidenceRef: randomUUID(),
  method: 'FIXED_ON_RUNNING_AUTHORITY',
  currency: 'DST',
  authoritySide: side,
  totalAmount,
  allocations,
});
type SalesFixtureOptions = {
  kind?: 'ROUNDING' | 'DISCOUNTS' | 'METHODS' | 'MARGIN' | 'MARGIN_BETA';
  roundingMode?: 'HALF_UP' | 'HALF_EVEN';
  scale?: number;
  validUntil?: string;
};
function makeSalesFixture(p: CPlan, options: SalesFixtureOptions = {}) {
  const profileVersionRef = p.f.profileId,
    catalogVersionRef = randomUUID(),
    pricingPlanVersionRef = randomUUID(),
    discountPlanVersionRef = randomUUID(),
    taxTreatmentPolicyVersionRef = randomUUID(),
    validUntil = options.validUntil ?? farExpiry;
  const profile: LProfile = {
    kind: 'CONFIRMED',
    sellerRef: p.f.sellerRef,
    profileVersionRef,
    calculationCurrency: 'DST',
    moneyScale: options.scale ?? 2,
    roundingMode: options.roundingMode ?? 'HALF_EVEN',
    taxTreatmentPolicyVersionRef,
    costBasisPolicyVersionRef: p.f.policyId,
    configurationEvidenceRef: randomUUID(),
    validFrom: recordedAt,
    validUntil,
  };
  const [a, b, d] = p.lines;
  assert(a && b && d);
  const kind = options.kind ?? 'ROUNDING';
  const specs: { treatment: LTreatmentSpec; rule: LRuleSpec }[] =
    kind === 'MARGIN_BETA'
      ? [
          {
            treatment: {
              kind: 'TAX_INCLUDED',
              rateFraction: exactPair('1', '5'),
            },
            rule: lFixed('60', 'TOTAL'),
          },
          {
            treatment: {
              kind: 'TAX_ADDED',
              rateFraction: exactPair('1', '10'),
            },
            rule: lFixed('30', 'BASE'),
          },
          { treatment: lNoCharge, rule: lFixed('2', 'BASE_AND_TOTAL') },
        ]
      : kind === 'MARGIN'
        ? [
            {
              treatment: {
                kind: 'TAX_ADDED',
                rateFraction: exactPair('1', '8'),
              },
              rule: lFixed('25', 'BASE'),
            },
            { treatment: lNoCharge, rule: lFixed('12', 'BASE_AND_TOTAL') },
            { treatment: lNoCharge, rule: lFixed('1.5', 'BASE_AND_TOTAL') },
          ]
        : kind === 'DISCOUNTS'
          ? [
              {
                treatment: {
                  kind: 'TAX_ADDED',
                  rateFraction: exactPair('1', '5'),
                },
                rule: lFixed('10.035', 'BASE'),
              },
              {
                treatment: {
                  kind: 'TAX_ADDED',
                  rateFraction: exactPair('1', '5'),
                },
                rule: {
                  method: 'FIXED',
                  amount: '2.75',
                  amountMode: 'PER_SALE_UNIT',
                  priceUnit: 'PCS',
                  authoritySide: 'BASE',
                },
              },
              {
                treatment: {
                  kind: 'TAX_INCLUDED',
                  rateFraction: exactPair('1', '3'),
                },
                rule: lFixed('3.125', 'TOTAL'),
              },
            ]
          : kind === 'METHODS'
            ? [
                {
                  treatment: {
                    kind: 'TAX_INCLUDED',
                    rateFraction: exactPair('1', '5'),
                  },
                  rule: lMarkup(exactPair('1', '4')),
                },
                {
                  treatment: {
                    kind: 'TAX_INCLUDED',
                    rateFraction: exactPair('1', '5'),
                  },
                  rule: lMargin(exactPair('1', '3')),
                },
                { treatment: lNoCharge, rule: lFixed('0', 'BASE_AND_TOTAL') },
              ]
            : [
                {
                  treatment: {
                    kind: 'TAX_ADDED',
                    rateFraction: exactPair('1', '2'),
                  },
                  rule: lFixed('0.025', 'BASE'),
                },
                {
                  treatment: {
                    kind: 'TAX_INCLUDED',
                    rateFraction: exactPair('1', '2'),
                  },
                  rule: {
                    method: 'FIXED',
                    amount: '0.01',
                    amountMode: 'PER_SALE_UNIT',
                    priceUnit: 'PCS',
                    authoritySide: 'TOTAL',
                  },
                },
                { treatment: lNoCharge, rule: lMarkup(exactPair('1', '3')) },
              ];
  const common = () => ({
    versionRef: randomUUID(),
    sellerRef: p.f.sellerRef,
    profileVersionRef,
    evidenceRef: randomUUID(),
    validFrom: recordedAt,
    validUntil,
  });
  const treatmentRules: LTreatment[] = specs.map((x) => ({
    ...common(),
    taxTreatmentPolicyVersionRef,
    ...x.treatment,
  }));
  const priceRules: LRule[] = specs.map((x) => ({
    ...common(),
    eligibility: 'UNRESTRICTED',
    currency: 'DST',
    ...x.rule,
  }));
  // Valid catalog includes an unselected compatible markup, and incompatible
  // fixed unit/authority facts which must not appear as applicable candidates.
  priceRules.push({
    ...common(),
    eligibility: 'UNRESTRICTED',
    currency: 'DST',
    ...lMarkup(exactPair('0')),
  });
  priceRules.push({
    ...common(),
    eligibility: 'UNRESTRICTED',
    currency: 'DST',
    method: 'FIXED',
    amount: '1',
    amountMode: 'PER_SALE_UNIT',
    priceUnit: 'PACK',
    authoritySide: 'BASE',
  });
  const cCoverage = obj(p.template.coverage);
  assert.equal(cCoverage.kind, 'EXPLICIT');
  const cLines = cCoverage.salesLines as {
    salesLineRef: string;
    saleQuantity: string;
    saleUnit: string;
  }[];
  const lineContexts: LContext[] = cLines
    .map((l) => ({
      salesLineRef: l.salesLineRef,
      saleQuantity: l.saleQuantity,
      saleUnit: l.saleUnit,
      segment: lNa(),
      category: lNa(),
      brand: lNa(),
    }))
    .sort((x, y) =>
      x.salesLineRef < y.salesLineRef
        ? -1
        : x.salesLineRef > y.salesLineRef
          ? 1
          : 0,
    );
  const treatmentRuleVersionRefs = treatmentRules
      .map((t) => t.versionRef)
      .sort(),
    priceRuleVersionRefs = priceRules.map((r) => r.versionRef).sort();
  const catalogDigest = sha(
    canonicalJson({
      profileVersionRef,
      treatmentRuleVersionRefs,
      priceRuleVersionRefs,
    }),
  );
  const discountEvidenceRef = randomUUID();
  const discountStages: LDiscountStage[] =
    kind === 'DISCOUNTS'
      ? [
          lPercent(30, [a, b], exactPair('1', '4')),
          lFixedDiscount(20, 'BASE', exactPair('3', '7'), [
            { salesLineRef: a, amount: exactPair('1', '7') },
            { salesLineRef: b, amount: exactPair('2', '7') },
          ]),
          lPercent(10, [a, b], exactPair('1', '3')),
          lFixedDiscount(20, 'TOTAL', exactPair('1', '8'), [
            { salesLineRef: d, amount: exactPair('1', '8') },
          ]),
        ]
      : [];
  const planDigest = sha(
    canonicalJson({
      profileVersionRef,
      catalogVersionRef,
      compositionPlanVersionRef: p.planId,
      discountPlanVersionRef,
      lineContexts,
    }),
  );
  return {
    p,
    kind,
    profile,
    profileVersionRef,
    catalogVersionRef,
    pricingPlanVersionRef,
    discountPlanVersionRef,
    treatmentRules,
    priceRules,
    treatmentRuleVersionRefs,
    priceRuleVersionRefs,
    lineContexts,
    catalogDigest,
    planDigest,
    discountStages,
    discountEvidenceRef,
    validUntil,
  };
}
type LFixture = ReturnType<typeof makeSalesFixture>;
function pricingDecision(
  f: LFixture,
  options: {
    unknownTreatment?: number;
    unknownRule?: number;
    unknownDiscount?: boolean;
  } = {},
) {
  const lineDecisions = f.p.lines
    .map((ref, i) => {
      const context = f.lineContexts.find((x) => x.salesLineRef === ref)!;
      assert(context);
      const t = f.treatmentRules[i]!,
        r = f.priceRules[i]!,
        isUnknownTreatment = options.unknownTreatment === i;
      const candidateRuleVersionRefs = f.priceRules
        .filter(
          (rule) =>
            rule.method !== 'FIXED' ||
            ((rule.amountMode !== 'PER_SALE_UNIT' ||
              rule.priceUnit === context.saleUnit) &&
              (isUnknownTreatment || rule.authoritySide === lAuthority(t))),
        )
        .map((x) => x.versionRef)
        .sort();
      return {
        salesLineRef: ref,
        treatmentChoice: isUnknownTreatment
          ? {
              kind: 'UNKNOWN',
              reason: 'Explicit synthetic no treatment selected',
            }
          : {
              kind: 'SELECTED',
              treatmentRuleVersionRef: t.versionRef,
              evidenceRef: t.evidenceRef,
              reason: 'Explicit fictional treatment selection',
            },
        ruleChoice:
          options.unknownRule === i
            ? {
                kind: 'UNKNOWN',
                reason: 'Explicit synthetic no price rule selected',
              }
            : {
                kind: 'SELECTED',
                selectedRuleVersionRef: r.versionRef,
                candidateRuleVersionRefs,
                ruleEvidenceRef: r.evidenceRef,
                reason: 'Explicit fictional price rule selection',
              },
      };
    })
    .sort((x, y) =>
      x.salesLineRef < y.salesLineRef
        ? -1
        : x.salesLineRef > y.salesLineRef
          ? 1
          : 0,
    );
  const discountChoice = options.unknownDiscount
    ? {
        kind: 'UNKNOWN',
        reason: 'Explicit synthetic discount choice unresolved',
      }
    : {
        kind: 'SELECTED',
        discountPlanVersionRef: f.discountPlanVersionRef,
        evidenceRef: f.discountEvidenceRef,
        reason: 'Explicit sealed fictional discount selection',
      };
  return {
    kind: 'SELECT_PRICING',
    pricingPlanVersionRef: f.pricingPlanVersionRef,
    catalogVersionRef: f.catalogVersionRef,
    profileVersionRef: f.profileVersionRef,
    lineDecisions,
    discountChoice,
    reason: 'Explicit fictional whole sales plan selection',
  };
}
const lCandidatesPath = (f: LFixture, a: Ack) =>
  route +
  '/' +
  a.id +
  '/pricing-candidates?costBasisPolicyVersionRef=' +
  f.p.f.policyId +
  '&compositionPlanVersionRef=' +
  f.p.planId;
function bodyL(f: A02Fixture) {
  return { ...bodyC(f), salesDecision: lUnknown('NOT_SELECTED') };
}
function successorL(
  f: LFixture,
  a: Ack,
  salesDecision: unknown = pricingDecision(f),
  procurementDecisions: unknown[] = bothChoices(f.p.f),
  compositionDecision: unknown = f.p.decision,
) {
  return {
    ...successorC(f.p, a, procurementDecisions, compositionDecision),
    salesDecision,
  };
}
async function createL(
  f: A02Fixture,
  actor: Actor = manager,
  key = randomUUID(),
) {
  return checkAck(await actor.web.write(route, bodyL(f), 1, key), 1);
}
async function calcL(a: CalcAck, actor: Actor = manager) {
  const c = data<LCalculation>(
    ok(await actor.web.request('GET', resultPath(a)), 200),
  );
  assert.equal(c.projection, 'FULL');
  assert.equal(c.profile, 'A02_L');
  assert.equal(c.id, a.id);
  assert.equal(c.calculationVersionId, a.calculationVersionId);
  assert.equal(c.draftVersionId, a.draftVersionId);
  assert.equal(c.version, a.version);
  assert.equal(c.fullDomainState, 'INCOMPLETE');
  assert.match(c.createdAt ?? '', nowISO);
  assert.match(c.inputDigest ?? '', /^[a-f0-9]{64}$/);
  assert.match(c.procurementProof.inputDigest, /^[a-f0-9]{64}$/);
  assert.match(c.compositionProof.inputDigest, /^[a-f0-9]{64}$/);
  return c;
}

async function seedLFixture(p: CPlan, options: SalesFixtureOptions = {}) {
  const f = makeSalesFixture(p, options),
    x = f.profile;
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a03-margin-v1')
    await mInstaller.assertA03FixtureTarget(fixture, mReceipt);
  else await lInstaller.assertA02LFixtureTarget(fixture, lReceipt);
  await fixture.query('BEGIN');
  try {
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_seller_profile_version(profile_version_ref,seller_ref,cost_basis_policy_version_ref,tax_treatment_policy_version_ref,money_scale,rounding_mode,configuration_evidence_ref,valid_from,valid_until,is_current) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`,
      [
        x.profileVersionRef,
        x.sellerRef,
        x.costBasisPolicyVersionRef,
        x.taxTreatmentPolicyVersionRef,
        x.moneyScale,
        x.roundingMode,
        x.configurationEvidenceRef,
        x.validFrom,
        x.validUntil,
      ],
    );
    for (const [table, rules] of [
      ['fixture_l_treatment_rule_version', f.treatmentRules],
      ['fixture_l_price_rule_version', f.priceRules],
    ] as const)
      for (const r of rules)
        await fixture.query(
          `INSERT INTO m5dev.${table}(id,profile_version_ref,valid_from,valid_until,is_current,rule_snapshot) VALUES($1,$2,$3,$4,true,$5::jsonb)`,
          [
            r.versionRef,
            r.profileVersionRef,
            r.validFrom,
            r.validUntil,
            JSON.stringify(r),
          ],
        );
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_catalog_version(id,profile_version_ref,is_current,valid_from,valid_until,treatment_rule_refs,price_rule_refs,catalog_digest) VALUES($1,$2,true,$3,$4,$5::uuid[],$6::uuid[],$7)`,
      [
        f.catalogVersionRef,
        f.profileVersionRef,
        recordedAt,
        f.validUntil,
        f.treatmentRuleVersionRefs,
        f.priceRuleVersionRefs,
        f.catalogDigest,
      ],
    );
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_discount_plan_version(id,profile_version_ref,catalog_id,composition_plan_id,is_current,valid_from,valid_until,stages,evidence_ref) VALUES($1,$2,$3,$4,true,$5,$6,$7::jsonb,$8)`,
      [
        f.discountPlanVersionRef,
        f.profileVersionRef,
        f.catalogVersionRef,
        p.planId,
        recordedAt,
        f.validUntil,
        JSON.stringify(f.discountStages),
        f.discountEvidenceRef,
      ],
    );
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_pricing_plan_version(id,profile_version_ref,catalog_id,composition_plan_id,discount_plan_id,is_current,valid_from,valid_until,line_contexts,plan_digest) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8::jsonb,$9)`,
      [
        f.pricingPlanVersionRef,
        f.profileVersionRef,
        f.catalogVersionRef,
        p.planId,
        f.discountPlanVersionRef,
        recordedAt,
        f.validUntil,
        JSON.stringify(f.lineContexts),
        f.planDigest,
      ],
    );
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  return f;
}
async function setupL(
  options: SalesFixtureOptions & {
    unknownTreatment?: number;
    unknownRule?: number;
    unknownDiscount?: boolean;
    unknownProcurement?: boolean;
    unknownSales?: boolean;
    sourceExpiry?: string;
  } = {},
) {
  const f = await makeA02(manager, { sourceExpiry: options.sourceExpiry }),
    p = await seedCPlan(f),
    sales = await seedLFixture(p, options),
    createKey = randomUUID(),
    a = await createL(f, manager, createKey);
  const body = successorL(
      sales,
      a,
      options.unknownSales ? lUnknown() : pricingDecision(sales, options),
      options.unknownProcurement
        ? [
            unknown(f.occurrences[0]),
            choiceA02(f.occurrences[1], f.a02Offers[1]),
          ]
        : bothChoices(f),
    ),
    key = randomUUID(),
    b = checkAck(
      await manager.web.write(successorPath(a.id), body, a.version, key),
      2,
    );
  return { p, sales, a, b, body, key, createKey };
}
const sortRef = <T extends { versionRef: string }>(xs: readonly T[]) =>
  [...xs].sort((a, b) =>
    a.versionRef < b.versionRef ? -1 : a.versionRef > b.versionRef ? 1 : 0,
  );
function verifyPricingCandidate(menu: Obj[], f: LFixture) {
  assert.equal(menu.length, 1);
  const m = menu[0]!;
  eqKeys(m, [
    'pricingPlanVersionRef',
    'catalogVersionRef',
    'profileVersionRef',
    'planSnapshot',
  ]);
  assert.equal(m.pricingPlanVersionRef, f.pricingPlanVersionRef);
  assert.equal(m.catalogVersionRef, f.catalogVersionRef);
  assert.equal(m.profileVersionRef, f.profileVersionRef);
  const plan = obj(m.planSnapshot);
  assert.equal(plan.pricingPlanId, f.pricingPlanVersionRef);
  assert.equal(plan.compositionPlanId, f.p.planId);
  assert.equal(plan.profileVersionRef, f.profileVersionRef);
  assert.equal(plan.catalogId, f.catalogVersionRef);
  assert.equal(plan.discountPlanId, f.discountPlanVersionRef);
  assert.deepEqual(plan.profile, f.profile);
  assert.deepEqual(plan.treatmentRules, sortRef(f.treatmentRules));
  assert.deepEqual(plan.priceRules, sortRef(f.priceRules));
  assert.deepEqual(obj(plan.catalog), {
    validFrom: recordedAt,
    validUntil: f.validUntil,
    treatmentRuleVersionRefs: f.treatmentRuleVersionRefs,
    priceRuleVersionRefs: f.priceRuleVersionRefs,
    digest: f.catalogDigest,
  });
  assert.deepEqual(obj(plan.discountPlan), {
    validFrom: recordedAt,
    validUntil: f.validUntil,
    evidenceRef: f.discountEvidenceRef,
    stages: f.discountStages,
  });
  assert.deepEqual(obj(plan.pricingPlan), {
    validFrom: recordedAt,
    validUntil: f.validUntil,
    lineContexts: f.lineContexts,
    digest: f.planDigest,
  });
  return plan;
}
function moneyExpected(
  baseMinor: string,
  componentMinor: string,
  totalMinor: string,
  scale = 2,
) {
  const display = (x: string) => {
    const s = x.padStart(scale + 1, '0');
    return scale === 0 ? s : s.slice(0, -scale) + '.' + s.slice(-scale);
  };
  assert(BigInt(baseMinor) + BigInt(componentMinor) === BigInt(totalMinor));
  return {
    baseMinor,
    componentMinor,
    totalMinor,
    base: display(baseMinor),
    component: display(componentMinor),
    total: display(totalMinor),
  };
}
function goldenL(c: LCalculation, f: LFixture) {
  const r = c.result;
  assert.equal(r.state, 'CALCULATED');
  assert.equal(r.algorithmVersion, 'A02_SALES_ARITHMETIC_RATIONAL_V1');
  assert.equal(r.compositionResult.coverageState, 'VALIDATED');
  assert.deepEqual(r.scope.exactCost, exactPair('303277', '9240'));
  assert.equal(r.lines.length, 3);
  assert.equal(c.fullDomainState, 'INCOMPLETE');
  const prices = f.p.lines.map(
    (ref) => r.lines.find((x) => x.salesLineRef === ref)!.pricing!,
  );
  assert(prices.every(Boolean));
  if (f.kind === 'ROUNDING') {
    const even = f.profile.roundingMode === 'HALF_EVEN';
    assert.deepEqual(
      prices[0]!.money,
      even ? moneyExpected('2', '1', '3') : moneyExpected('3', '2', '5'),
    );
    assert.deepEqual(prices[1]!.preDiscountAuthority, exactPair('3', '40'));
    assert.deepEqual(prices[1]!.money, moneyExpected('5', '3', '8'));
    assert.deepEqual(prices[2]!.money, moneyExpected('150', '0', '150'));
    assert.deepEqual(
      r.scope.money,
      even
        ? moneyExpected('157', '4', '161')
        : moneyExpected('158', '5', '163'),
    );
    assert(prices.every((p) => p.discountStages.length === 0));
  } else if (f.kind === 'DISCOUNTS') {
    assert.deepEqual(
      prices.map((x) => x.finalAuthority),
      [exactPair('13749', '2800'), exactPair('1131', '112'), exactPair('3')],
    );
    assert.deepEqual(
      prices.map((x) => x.money),
      [
        moneyExpected('491', '98', '589'),
        moneyExpected('1010', '202', '1212'),
        moneyExpected('225', '75', '300'),
      ],
    );
    assert.deepEqual(r.scope.money, moneyExpected('1726', '375', '2101'));
    assert.deepEqual(
      prices[0]!.discountStages.map((x) => x.ordinal),
      [10, 20, 30],
    );
    assert.deepEqual(
      prices[1]!.discountStages.map((x) => x.ordinal),
      [10, 20, 30],
    );
    assert.deepEqual(
      prices[0]!.discountStages[1]!.deduction,
      exactPair('1', '7'),
    );
    assert.deepEqual(
      prices[1]!.discountStages[1]!.deduction,
      exactPair('2', '7'),
    );
  } else {
    assert.deepEqual(
      prices[0]!.preDiscountAuthority,
      exactPair('15813', '440'),
    );
    assert.deepEqual(prices[1]!.preDiscountAuthority, exactPair('195', '14'));
    assert.deepEqual(prices[0]!.money, moneyExpected('2995', '599', '3594'));
    assert.deepEqual(prices[1]!.money, moneyExpected('1161', '232', '1393'));
    assert.deepEqual(prices[2]!.money, moneyExpected('0', '0', '0'));
    assert.deepEqual(r.scope.money, moneyExpected('4156', '831', '4987'));
  }
  assert.deepEqual(r.projections[0]?.money, r.scope.money);
  assert.equal(r.projections[0]?.kind, 'NON_ADDITIVE');
  assert.deepEqual(r.issues, []);
  assert.equal(
    new Set(r.scope.treatmentBreakdown?.map((x) => x.treatmentRuleVersionRef))
      .size,
    3,
  );
}
async function verifyLNative(
  a: CalcAck,
  c: LCalculation,
  pricingPlanId: string | null,
) {
  const x = await queryOne(
    owner,
    `SELECT l.algorithm_version,l.input_digest,l.input_snapshot,l.result_snapshot,l.state,l.pricing_plan_id::text,v.root_generation,v.created_by::text,c.input_snapshot c_input,c.result_snapshot c_result,c.input_digest c_digest,v.input_digest p_digest,v.algorithm_version p_algorithm,c.algorithm_version c_algorithm FROM m5dev.l_calculation_result l JOIN m5dev.calculation_version v ON v.id=l.calculation_id JOIN m5dev.c_calculation_result c ON c.calculation_id=l.calculation_id WHERE l.calculation_id=$1`,
    [a.calculationVersionId],
  );
  assert.equal(x.algorithm_version, c.result.algorithmVersion);
  assert.equal(x.input_digest, c.inputDigest);
  assert.deepEqual(x.input_snapshot, c.input);
  assert.deepEqual(x.result_snapshot, c.result);
  assert.equal(x.state, c.result.state);
  assert.equal(x.pricing_plan_id, pricingPlanId);
  assert.equal(x.root_generation, a.version);
  assert.equal(x.created_by, manager.id);
  assert.equal(sha(canonicalJson(c.input)), c.inputDigest);
  assert.deepEqual(x.c_input, c.input.composition);
  assert.deepEqual(x.c_result, c.result.compositionResult);
  assert.deepEqual(c.procurementProof, {
    algorithmVersion: x.p_algorithm,
    inputDigest: x.p_digest,
  });
  assert.deepEqual(c.compositionProof, {
    algorithmVersion: x.c_algorithm,
    inputDigest: x.c_digest,
  });
  const lines = await owner.query(
    'SELECT line_snapshot FROM m5dev.l_calculation_line WHERE calculation_id=$1 ORDER BY sales_line_ref',
    [a.calculationVersionId],
  );
  const sortLine = (arr: readonly LResult['lines'][number][]) =>
    [...arr].sort((l, r) =>
      l.salesLineRef < r.salesLineRef
        ? -1
        : l.salesLineRef > r.salesLineRef
          ? 1
          : 0,
    );
  assert.deepEqual(
    lines.rows.map((r) => r.line_snapshot),
    sortLine(c.result.lines),
  );
  const trace = await owner.query(
    'SELECT sales_line_ref::text,trace_snapshot FROM m5dev.l_calculation_discount_trace WHERE calculation_id=$1 ORDER BY sales_line_ref,ordinal',
    [a.calculationVersionId],
  );
  assert.deepEqual(
    trace.rows,
    sortLine(c.result.lines).flatMap((l) =>
      (l.pricing?.discountStages ?? []).map((t) => ({
        sales_line_ref: l.salesLineRef,
        trace_snapshot: t,
      })),
    ),
  );
  const scope = await queryOne(
    owner,
    'SELECT scope_snapshot FROM m5dev.l_calculation_scope WHERE calculation_id=$1',
    [a.calculationVersionId],
  );
  assert.deepEqual(scope.scope_snapshot, c.result.scope);
  const views = await owner.query(
    'SELECT kind,view_ref::text,view_snapshot FROM m5dev.l_calculation_view WHERE calculation_id=$1 ORDER BY kind,view_ref',
    [a.calculationVersionId],
  );
  const orderView = (
    v: { kind: string; view_ref: string; view_snapshot: unknown }[],
  ) =>
    v.sort((a, b) =>
      a.kind < b.kind
        ? -1
        : a.kind > b.kind
          ? 1
          : a.view_ref < b.view_ref
            ? -1
            : a.view_ref > b.view_ref
              ? 1
              : 0,
    );
  assert.deepEqual(
    views.rows,
    orderView([
      ...c.result.sections.map((v) => ({
        kind: 'SECTION',
        view_ref: v.sectionRef,
        view_snapshot: v,
      })),
      ...c.result.quoteGroups.map((v) => ({
        kind: 'GROUP',
        view_ref: v.quoteGroupRef,
        view_snapshot: v,
      })),
      ...c.result.projections.map((v) => ({
        kind: 'PROJECTION',
        view_ref: v.projectionRef,
        view_snapshot: v,
      })),
    ]),
  );
  const breakdowns = await owner.query(
    'SELECT kind,view_ref::text,treatment_rule_version_ref::text,breakdown_snapshot FROM m5dev.l_calculation_treatment_breakdown WHERE calculation_id=$1 ORDER BY kind,view_ref,treatment_rule_version_ref',
    [a.calculationVersionId],
  );
  const expectedBreakdowns = [
    { kind: 'WHOLE', ref: a.calculationVersionId, view: c.result.scope },
    ...c.result.sections.map((v) => ({
      kind: 'SECTION',
      ref: v.sectionRef,
      view: v,
    })),
    ...c.result.quoteGroups.map((v) => ({
      kind: 'GROUP',
      ref: v.quoteGroupRef,
      view: v,
    })),
    ...c.result.projections.map((v) => ({
      kind: 'PROJECTION',
      ref: v.projectionRef,
      view: v,
    })),
  ]
    .flatMap(({ kind, ref, view }) =>
      (view.treatmentBreakdown ?? []).map((b) => ({
        kind,
        view_ref: ref,
        treatment_rule_version_ref: b.treatmentRuleVersionRef,
        breakdown_snapshot: b,
      })),
    )
    .sort((a, b) => {
      const k = `${a.kind}:${a.view_ref}:${a.treatment_rule_version_ref}`;
      const l = `${b.kind}:${b.view_ref}:${b.treatment_rule_version_ref}`;
      return k < l ? -1 : k > l ? 1 : 0;
    });
  assert.deepEqual(breakdowns.rows, expectedBreakdowns);
  const audits = await owner.query(
    `SELECT action,reason_code,changes,actor_user_id::text actor FROM audit_event WHERE entity_id=$1 AND outcome='SUCCESS' AND action='m5.costing.sales.calculated' AND changes->>'calculationVersionId'=$2`,
    [a.id, a.calculationVersionId],
  );
  assert.equal(audits.rows.length, 1);
  const e = audits.rows[0];
  assert.equal(e.reason_code, 'SALES_ARITHMETIC_CALCULATED');
  assert.equal(e.actor, manager.id);
  eqKeys(e.changes, [
    'inquiryId',
    'draftVersionId',
    'calculationVersionId',
    'version',
    'salesLineCount',
    'calculatedCount',
    'incompleteCount',
    'coverageState',
    'state',
  ]);
  assert.equal(e.changes.version, a.version);
  assert.equal(e.changes.draftVersionId, a.draftVersionId);
  assert.equal(e.changes.salesLineCount, c.result.lines.length);
  assert.equal(
    e.changes.calculatedCount,
    c.result.lines.filter((l) => l.state === 'CALCULATED').length,
  );
  assert.equal(
    e.changes.incompleteCount,
    c.result.lines.filter((l) => l.state === 'INCOMPLETE').length,
  );
  assert.equal(
    e.changes.coverageState,
    c.result.compositionResult.coverageState,
  );
  assert.equal(e.changes.state, c.result.state);
  assert(!JSON.stringify(e.changes).includes('0.025'));
}
let finance: Actor, managerWithRight: Actor;
const marginRight = 'pricing.margin.decide';
const financePermissions = [
  'pricing.costings.read',
  'inquiries.read_all',
  marginRight,
  ...financeReads,
];
let oldL: {
  x: Awaited<ReturnType<typeof setupL>>;
  ack: CalcAck;
  calcKey: string;
  view: LCalculation;
  breakdown: Breakdown;
  history: Obj;
};
async function historicalL(a: CalcAck) {
  return queryOne(
    owner,
    `SELECT
  (SELECT to_jsonb(v)-'margin_profile' FROM m5dev.calculation_version v WHERE id=$1) pVersion,
  (SELECT to_jsonb(l) FROM m5dev.l_draft_input l WHERE draft_id=$2) lDraft,
  (SELECT to_jsonb(l) FROM m5dev.l_calculation_result l WHERE calculation_id=$1) lResult,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.sales_line_ref) FROM m5dev.l_calculation_line l WHERE calculation_id=$1) lLines,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.sales_line_ref,l.ordinal) FROM m5dev.l_calculation_discount_trace l WHERE calculation_id=$1) trace,
  (SELECT to_jsonb(l) FROM m5dev.l_calculation_scope l WHERE calculation_id=$1) lScope,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.kind,l.view_ref) FROM m5dev.l_calculation_view l WHERE calculation_id=$1) lViews,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.kind,l.view_ref,l.treatment_rule_version_ref) FROM m5dev.l_calculation_treatment_breakdown l WHERE calculation_id=$1) lBreakdown,
  (SELECT to_jsonb(c) FROM m5dev.c_calculation_result c WHERE calculation_id=$1) cResult,
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.calculation_command_receipt c WHERE result_calculation_id=$1) command,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
    [a.calculationVersionId, a.draftVersionId, a.id],
  );
}
type MInput =
  import('./m5-development/a03/margin-assessment.js').A03MarginInput;
type MResult =
  import('./m5-development/a03/margin-assessment.js').A03MarginResult;
type MScope =
  import('./m5-development/a03/margin-assessment.js').A03MarginScopeSet;
type MPolicy =
  import('./m5-development/a03/margin-assessment.js').A03MarginPolicy;
type MCheck =
  import('./m5-development/a03/margin-assessment.js').A03MarginCheck;
type MDecision =
  import('./m5-development/a03/margin-assessment.js').A03MarginDecision;
type MSelection =
  import('./m5-development/a03/margin-assessment.js').A03MarginSelection;
type MCalcAck = CalcAck & { assessmentVersionRef: string };
type MDecisionAck = MCalcAck & { checkRef: string; decisionRef: string };
type MCalculation = Omit<Calculation, 'input' | 'result'> & {
  profile: 'A03_MARGIN';
  assessmentVersionRef: string;
  input: MInput;
  result: MResult;
  procurementProof: { algorithmVersion: string; inputDigest: string };
  compositionProof: { algorithmVersion: string; inputDigest: string };
  salesProof: { algorithmVersion: string; inputDigest: string };
};
type MAssessment = {
  assessmentVersionRef: string;
  ordinal: number;
  parentAssessmentVersionRef: string | null;
  rootGeneration: number;
  triggerDecisionRef: string | null;
  assessedBy: string;
  assessedAt: string;
  decisionRefs: string[];
  assessmentInputDigest: string;
  assessmentSnapshot: MResult['assessment'];
};
type MHistory = {
  id: string;
  calculationVersionId: string;
  draftVersionId: string;
  projection: 'FULL';
  fullDomainState: 'INCOMPLETE';
  assessments: MAssessment[];
  decisions: MDecision[];
  currentness: {
    state: 'CURRENT' | 'SUPERSEDED' | 'RECALCULATE_REQUIRED';
    checkedAt: string;
    assessmentVersionRef: string;
    marginControlSatisfied: boolean;
    applicableDecisionRefs: string[];
  };
};
function mUnknown(reason = 'Explicit fictional margin policy not selected') {
  return { kind: 'UNKNOWN', reason };
}
function bodyM(f: A02Fixture) {
  return { ...bodyL(f), marginDecision: mUnknown('NOT_SELECTED') };
}
async function createM(f: A02Fixture, who = manager, key = randomUUID()) {
  return checkAck(await who.web.write(route, bodyM(f), 1, key), 1);
}
async function seedMargin(
  s: LFixture,
  options: {
    marginExpiry?: string;
    thresholds?: ReturnType<typeof exactPair>[];
    requiredOnly?: ('LINE' | 'SECTION' | 'WHOLE')[];
  } = {},
) {
  const p = s.p,
    scopeSetVersionRef = randomUUID(),
    scopeRootRef = randomUUID(),
    validUntil = options.marginExpiry ?? farExpiry;
  const coverage = obj(p.template.coverage),
    lines = (coverage.salesLines as { salesLineRef: string }[]).map(
      (l) => l.salesLineRef,
    ),
    sections = coverage.sections as {
      sectionRef: string;
      salesLineRefs: string[];
    }[];
  assert.deepEqual(lines, p.lines);
  const requiredScopes: MScope['requiredScopes'] = [
    ...lines.map((scopeRef) => ({
      scopeKind: 'LINE' as const,
      scopeRef,
      salesLineRefs: [scopeRef],
    })),
    ...sections.map((g) => ({
      scopeKind: 'SECTION' as const,
      scopeRef: g.sectionRef,
      salesLineRefs: g.salesLineRefs,
    })),
    {
      scopeKind: 'WHOLE' as const,
      scopeRef: randomUUID(),
      salesLineRefs: lines,
    },
  ].filter(
    (x) => !options.requiredOnly || options.requiredOnly.includes(x.scopeKind),
  );
  assert(requiredScopes.length);
  const scopeSet: MScope = {
    scopeSetVersionRef,
    technicalBasisRef: p.f.basisId,
    sellerRef: p.f.sellerRef,
    profileVersionRef: p.f.profileId,
    costBasisPolicyVersionRef: p.f.policyId,
    currency: 'DST',
    evidenceRef: randomUUID(),
    confirmedBy: engineer.id,
    confirmedAt: recordedAt,
    validFrom: recordedAt,
    validUntil,
    requiredScopes,
  };
  const defaults = [
    exactPair('1', '10'),
    exactPair('0'),
    exactPair('1', '4'),
    exactPair('1', '10'),
    exactPair('0'),
    exactPair('11', '100'),
  ];
  const policies: MPolicy[] = requiredScopes.map(
    ({ scopeKind, scopeRef }, i) => ({
      policyVersionRef: randomUUID(),
      scopeSetVersionRef,
      scopeKind,
      scopeRef,
      minimumMarginFraction:
        options.thresholds?.[i] ?? defaults[i] ?? exactPair('0'),
      evidenceRef: randomUUID(),
      confirmedBy: engineer.id,
      confirmedAt: recordedAt,
      validFrom: recordedAt,
      validUntil,
    }),
  );
  await fixture.query('BEGIN');
  try {
    await fixture.query(
      'INSERT INTO m5dev.fixture_m_scope_set_version(id,root_ref,version_no,technical_basis_id,seller_ref,seller_profile_version_id,cost_basis_policy_version_id,composition_plan_id,pricing_plan_id,valid_from,valid_until,is_current,scope_snapshot,scope_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,true,$11::jsonb,$12)',
      [
        scopeSetVersionRef,
        scopeRootRef,
        p.f.basisId,
        p.f.sellerRef,
        p.f.profileId,
        p.f.policyId,
        p.planId,
        s.pricingPlanVersionRef,
        recordedAt,
        validUntil,
        JSON.stringify(scopeSet),
        sha(canonicalJson(scopeSet)),
      ],
    );
    for (const policy of policies)
      await fixture.query(
        'INSERT INTO m5dev.fixture_m_policy_version(id,root_ref,version_no,scope_set_id,scope_kind,scope_ref,valid_from,valid_until,is_current,policy_snapshot,policy_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,true,$8::jsonb,$9)',
        [
          policy.policyVersionRef,
          randomUUID(),
          scopeSetVersionRef,
          policy.scopeKind,
          policy.scopeRef,
          recordedAt,
          validUntil,
          JSON.stringify(policy),
          sha(canonicalJson(policy)),
        ],
      );
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  const decision = {
    kind: 'SELECT_POLICY_SET',
    scopeSetVersionRef,
    bindings: policies.map((x) => ({
      scopeKind: x.scopeKind,
      scopeRef: x.scopeRef,
      policyVersionRef: x.policyVersionRef,
      evidenceRef: x.evidenceRef,
      reason: 'Explicit fictional required margin selection',
    })),
    reason: 'Explicit fictional independent margin scope set',
  };
  return { sales: s, scopeSet, policies, decision, scopeRootRef };
}
type MFixture = Awaited<ReturnType<typeof seedMargin>>;
const mCandidatesPath = (s: LFixture, a: Ack) =>
  route +
  '/' +
  a.id +
  '/margin-candidates?costBasisPolicyVersionRef=' +
  s.p.f.policyId +
  '&compositionPlanVersionRef=' +
  s.p.planId +
  '&pricingPlanVersionRef=' +
  s.pricingPlanVersionRef;
function successorM(
  m: MFixture,
  a: Ack,
  opts: {
    unknownMargin?: boolean;
    unknownProcurement?: boolean;
    unknownSales?: boolean;
    unknownRule?: number;
  } = {},
): Obj {
  const s = m.sales,
    p = s.p,
    dec = opts.unknownProcurement
      ? [
          unknown(p.f.occurrences[0]),
          choiceA02(p.f.occurrences[1], p.f.a02Offers[1]),
        ]
      : bothChoices(p.f);
  return {
    ...successorL(
      s,
      a,
      opts.unknownSales
        ? lUnknown()
        : pricingDecision(s, { unknownRule: opts.unknownRule }),
      dec,
    ),
    marginDecision: opts.unknownMargin ? mUnknown() : m.decision,
  };
}
type SetupMOpts = SalesFixtureOptions & {
  assigned?: Actor;
  baseFixture?: Fixture;
  unknownMargin?: boolean;
  unknownProcurement?: boolean;
  unknownSales?: boolean;
  unknownRule?: number;
  sourceExpiry?: string;
  marginExpiry?: string;
  thresholds?: ReturnType<typeof exactPair>[];
};
async function prepareM(options: SetupMOpts = {}) {
  const who = options.assigned ?? manager,
    f = options.baseFixture
      ? await seedA02(options.baseFixture, {
          sourceExpiry: options.sourceExpiry,
        })
      : await makeA02(who, { sourceExpiry: options.sourceExpiry }),
    p = await seedCPlan(f),
    sales = await seedLFixture(p, {
      ...options,
      kind: options.kind ?? 'MARGIN',
    }),
    m = await seedMargin(sales, options),
    createKey = randomUUID(),
    a = await createM(f, who, createKey);
  return { who, f, p, sales, m, a, createKey };
}
async function setupM(options: SetupMOpts = {}) {
  const x = await prepareM(options),
    body = successorM(x.m, x.a, options),
    saveKey = randomUUID(),
    b = checkAck(
      await x.who.web.write(successorPath(x.a.id), body, x.a.version, saveKey),
      2,
    );
  return { ...x, b, body, saveKey };
}
function checkMCalc(r: Http, version: number, draftId: string): MCalcAck {
  ok(r, 200);
  const a = data<MCalcAck>(r);
  eqKeys(a, [
    'id',
    'version',
    'draftVersionId',
    'calculationVersionId',
    'assessmentVersionRef',
  ]);
  assert.match(a.calculationVersionId, uuid);
  assert.match(a.assessmentVersionRef, uuid);
  assert.equal(a.version, version);
  assert.equal(a.draftVersionId, draftId);
  assert.equal(r.headers.get('etag'), '"' + version + '"');
  eqKeys(r.body, ['data', 'meta']);
  eqKeys(r.body.meta, ['requestId']);
  return a;
}
function decisionPath(a: Ack, checkRef: string) {
  return route + '/' + a.id + '/margin-checks/' + checkRef + '/decision';
}
function decisionBody(c: MCheck, outcome: 'APPROVE' | 'REJECT' = 'APPROVE') {
  return {
    calculationVersionRef: c.calculationVersionRef,
    checkRef: c.checkRef,
    policyVersionRef: c.policyVersionRef,
    outcome,
    reason: 'Explicit fictional financial decision',
  };
}
async function decide(
  a: Ack,
  c: MCheck,
  who = finance,
  key = randomUUID(),
  body: unknown = decisionBody(c),
) {
  return who.web.write(decisionPath(a, c.checkRef), body, a.version, key);
}
function checkDecision(
  r: Http,
  prior: MCalcAck,
  c: MCheck,
  version: number,
): MDecisionAck {
  ok(r, 200);
  const a = data<MDecisionAck>(r);
  eqKeys(a, [
    'id',
    'version',
    'draftVersionId',
    'calculationVersionId',
    'checkRef',
    'decisionRef',
    'assessmentVersionRef',
  ]);
  assert.equal(a.id, prior.id);
  assert.equal(a.version, version);
  assert.equal(a.draftVersionId, prior.draftVersionId);
  assert.equal(a.calculationVersionId, prior.calculationVersionId);
  assert.equal(a.checkRef, c.checkRef);
  assert.match(a.decisionRef, uuid);
  assert.match(a.assessmentVersionRef, uuid);
  assert.notEqual(a.assessmentVersionRef, prior.assessmentVersionRef);
  assert.equal(r.headers.get('etag'), '"' + version + '"');
  eqKeys(r.body, ['data', 'meta']);
  eqKeys(r.body.meta, ['requestId']);
  return a;
}
async function calcM(a: MCalcAck, who = manager) {
  const c = data<MCalculation>(
    ok(await who.web.request('GET', resultPath(a)), 200),
  );
  assert.equal(c.projection, 'FULL');
  assert.equal(c.profile, 'A03_MARGIN');
  assert.equal(c.id, a.id);
  assert.equal(c.calculationVersionId, a.calculationVersionId);
  assert.equal(c.draftVersionId, a.draftVersionId);
  assert.equal(c.assessmentVersionRef, a.assessmentVersionRef);
  assert.equal(c.fullDomainState, 'INCOMPLETE');
  assert.match(c.createdAt ?? '', nowISO);
  assert.match(c.inputDigest ?? '', /^[a-f0-9]{64}$/);
  assert.match(c.salesProof.inputDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(c.input.decisions, []);
  assert.equal(c.input.calculationVersionRef, a.calculationVersionId);
  return c;
}
const mHistoryPath = (a: CalcAck) => resultPath(a) + '/margin-assessments';
async function mHistory(a: CalcAck, who = manager): Promise<MHistory> {
  const h = data<MHistory>(
    ok(await who.web.request('GET', mHistoryPath(a)), 200),
  );
  eqKeys(h, [
    'id',
    'calculationVersionId',
    'draftVersionId',
    'projection',
    'fullDomainState',
    'assessments',
    'decisions',
    'currentness',
  ]);
  assert.equal(h.id, a.id);
  assert.equal(h.calculationVersionId, a.calculationVersionId);
  assert.equal(h.draftVersionId, a.draftVersionId);
  assert.equal(h.projection, 'FULL');
  assert.equal(h.fullDomainState, 'INCOMPLETE');
  assert.match(h.currentness.checkedAt, nowISO);
  assert(h.assessments.length);
  assert.equal(
    h.currentness.assessmentVersionRef,
    h.assessments.at(-1)?.assessmentVersionRef,
  );
  return h;
}
function candidateM(menu: Obj[], m: MFixture) {
  assert.equal(menu.length, 1);
  const [row] = menu;
  eqKeys(row, ['scopeSetVersionRef', 'scopeSet', 'policies']);
  assert.deepEqual(row, {
    scopeSetVersionRef: m.scopeSet.scopeSetVersionRef,
    scopeSet: m.scopeSet,
    policies: m.policies,
  });
}
async function adoptionM(a: Ack, m: MFixture, who = manager) {
  const b = await readFull(a, who),
    mview = obj((b as unknown as Obj).margin);
  eqKeys(mview, [
    'selection',
    'selectionDigest',
    'reason',
    'actorId',
    'createdAt',
  ]);
  assert.equal(mview.actorId, who.id);
  assert.match(String(mview.createdAt), nowISO);
  assert.equal(mview.reason, m.decision.reason);
  const s = mview.selection as MSelection;
  assert(s.kind === 'SELECTED');
  assert.deepEqual(s.scopeSet, m.scopeSet);
  assert.deepEqual(s.policies, m.policies);
  assert.equal(s.bindings.length, m.policies.length);
  assert.equal(
    new Set(s.bindings.map((x) => x.receiptRef)).size,
    s.bindings.length,
  );
  for (const x of s.bindings) {
    const pol = m.policies.find(
      (v) => v.scopeKind === x.scopeKind && v.scopeRef === x.scopeRef,
    )!;
    assert(pol);
    assert.equal(x.policyVersionRef, pol.policyVersionRef);
    assert.equal(x.evidenceRef, pol.evidenceRef);
    assert.equal(x.draftVersionRef, a.draftVersionId);
    assert.equal(x.confirmedBy, who.id);
    assert.match(x.confirmedAt, nowISO);
    assert.match(x.receiptRef, uuid);
  }
  const stored = await queryOne(
    owner,
    'SELECT scope_set_id::text,selection_snapshot,selection_digest,actor_id::text,m5dev.utc_text(created_at) AS created_at,reason FROM m5dev.m_draft_input WHERE draft_id=$1',
    [a.draftVersionId],
  );
  assert.deepEqual(stored, {
    scope_set_id: m.scopeSet.scopeSetVersionRef,
    selection_snapshot: s,
    selection_digest: mview.selectionDigest,
    actor_id: who.id,
    created_at: mview.createdAt,
    reason: mview.reason,
  });
  assert.equal(mview.selectionDigest, sha(canonicalJson(s)));
  return s;
}
async function verifyMNative(a: MCalcAck, c: MCalculation, h: MHistory) {
  const stored = await queryOne(
    owner,
    'SELECT m.initial_input_snapshot,m.initial_input_digest,m.initial_result_snapshot,m.selection_digest,m.algorithm_version,v.input_digest p_digest,v.algorithm_version p_algorithm,cc.input_digest c_digest,cc.algorithm_version c_algorithm,l.input_digest l_digest,l.algorithm_version l_algorithm,l.input_snapshot l_input,l.result_snapshot l_result FROM m5dev.m_calculation_result m JOIN m5dev.calculation_version v ON v.id=m.calculation_id JOIN m5dev.c_calculation_result cc ON cc.calculation_id=m.calculation_id JOIN m5dev.l_calculation_result l ON l.calculation_id=m.calculation_id WHERE m.calculation_id=$1',
    [a.calculationVersionId],
  );
  assert.deepEqual(stored.initial_input_snapshot, c.input);
  assert.deepEqual(stored.initial_result_snapshot, c.result);
  assert.equal(stored.initial_input_digest, c.inputDigest);
  assert.equal(sha(canonicalJson(c.input)), c.inputDigest);
  assert.equal(
    stored.selection_digest,
    sha(canonicalJson(c.input.policySelection)),
  );
  assert.equal(stored.algorithm_version, c.result.algorithmVersion);
  assert.deepEqual(stored.l_input, c.input.sales);
  assert.deepEqual(stored.l_result, c.result.salesResult);
  assert.deepEqual(c.procurementProof, {
    algorithmVersion: stored.p_algorithm,
    inputDigest: stored.p_digest,
  });
  assert.deepEqual(c.compositionProof, {
    algorithmVersion: stored.c_algorithm,
    inputDigest: stored.c_digest,
  });
  assert.deepEqual(c.salesProof, {
    algorithmVersion: stored.l_algorithm,
    inputDigest: stored.l_digest,
  });
  const checks = await owner.query(
    'SELECT id::text,check_digest,check_snapshot FROM m5dev.m_check WHERE calculation_id=$1 ORDER BY id',
    [a.calculationVersionId],
  );
  assert.deepEqual(
    checks.rows,
    [...c.result.checks]
      .sort((a, b) =>
        a.checkRef < b.checkRef ? -1 : a.checkRef > b.checkRef ? 1 : 0,
      )
      .map((v) => ({
        id: v.checkRef,
        check_digest: v.checkDigest,
        check_snapshot: v,
      })),
  );
  for (const v of c.result.checks) {
    const { checkDigest, ...check } = v;
    assert.equal(checkDigest, sha(canonicalJson(check)));
    assert.equal(v.salesInputDigest, c.salesProof.inputDigest);
    assert.equal(v.policySelectionDigest, stored.selection_digest);
  }
  const assessments = await owner.query(
    `SELECT id::text AS "assessmentVersionRef",ordinal,parent_assessment_id::text AS "parentAssessmentVersionRef",root_generation AS "rootGeneration",trigger_decision_id::text AS "triggerDecisionRef",assessed_by::text AS "assessedBy",m5dev.utc_text(assessed_at) AS "assessedAt",decision_refs AS "decisionRefs",assessment_input_digest AS "assessmentInputDigest",assessment_snapshot AS "assessmentSnapshot" FROM m5dev.m_assessment WHERE calculation_id=$1 ORDER BY ordinal`,
    [a.calculationVersionId],
  );
  assert.deepEqual(assessments.rows, h.assessments);
  assert.equal(h.assessments[0]!.assessmentVersionRef, a.assessmentVersionRef);
  assert.equal(h.assessments[0]!.ordinal, 1);
  assert.equal(h.assessments[0]!.parentAssessmentVersionRef, null);
  assert.equal(h.assessments[0]!.triggerDecisionRef, null);
  assert.deepEqual(h.assessments[0]!.decisionRefs, []);
  assert.deepEqual(h.assessments[0]!.assessmentSnapshot, c.result.assessment);
  const decisions = await owner.query(
    `SELECT id::text AS "decisionRef",check_id::text AS "checkRef",calculation_id::text AS "calculationVersionRef",policy_version_ref::text AS "policyVersionRef",check_digest AS "checkDigest",outcome,reason,decided_by::text AS "decidedBy",m5dev.utc_text(decided_at) AS "decidedAt" FROM m5dev.m_decision WHERE calculation_id=$1 ORDER BY root_generation`,
    [a.calculationVersionId],
  );
  assert.deepEqual(decisions.rows, h.decisions);
  for (const row of h.assessments) {
    const known = h.decisions.filter((x) =>
        row.decisionRefs.includes(x.decisionRef),
      ),
      input = { ...c.input, assessedAt: row.assessedAt, decisions: known };
    assert.equal(row.assessmentInputDigest, sha(canonicalJson(input)));
  }
  const audit = await owner.query(
    `SELECT reason_code,changes,actor_user_id::text actor FROM audit_event WHERE entity_id=$1 AND outcome='SUCCESS' AND action='m5.costing.margin.calculated' AND changes->>'calculationVersionId'=$2`,
    [a.id, a.calculationVersionId],
  );
  assert.equal(audit.rows.length, 1);
  const e = audit.rows[0];
  assert.equal(e.reason_code, 'MARGIN_CONTROL_CALCULATED');
  assert.equal(e.actor, c.createdBy);
  eqKeys(e.changes, [
    'inquiryId',
    'draftVersionId',
    'calculationVersionId',
    'assessmentVersionId',
    'version',
    'checkCount',
  ]);
  assert.equal(e.changes.draftVersionId, a.draftVersionId);
  assert.equal(e.changes.calculationVersionId, a.calculationVersionId);
  assert.equal(e.changes.assessmentVersionId, a.assessmentVersionRef);
  assert.equal(e.changes.version, a.version);
  assert.equal(e.changes.checkCount, c.result.checks.length);
  for (const d of h.decisions) {
    const ad = h.assessments.find(
      (x) => x.triggerDecisionRef === d.decisionRef,
    )!;
    assert(ad);
    const e = await queryOne(
      owner,
      `SELECT reason_code,changes,actor_user_id::text actor FROM audit_event WHERE entity_id=$1 AND outcome='SUCCESS' AND action='m5.costing.margin.decided' AND changes->>'decisionId'=$2`,
      [a.id, d.decisionRef],
    );
    assert.equal(e.reason_code, 'MARGIN_DECISION_RECORDED');
    assert.equal(e.actor, d.decidedBy);
    const changes = obj(e.changes);
    eqKeys(changes, [
      'inquiryId',
      'draftVersionId',
      'calculationVersionId',
      'checkId',
      'decisionId',
      'assessmentVersionId',
      'version',
      'outcome',
    ]);
    assert.equal(changes.checkId, d.checkRef);
    assert.equal(changes.calculationVersionId, a.calculationVersionId);
    assert.equal(changes.assessmentVersionId, ad.assessmentVersionRef);
    assert.equal(changes.version, ad.rootGeneration);
    assert.equal(changes.outcome, d.outcome);
  }
}
// Independent exact signed rationals. Native results are compared against known
// input dollars/cents (not recomputed from actual margin output or gross totals).
type RQ = readonly [bigint, bigint];
function rq(n: bigint, d = 1n): RQ {
  assert(d > 0n);
  let a = n < 0n ? -n : n,
    b = d;
  while (b !== 0n) {
    const r = a % b;
    a = b;
    b = r;
  }
  return [n / a, d / a];
}
const rqAdd = (a: RQ, b: RQ) => rq(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const rqSub = (a: RQ, b: RQ) => rq(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
const rqDiv = (a: RQ, b: RQ) => rq(a[0] * b[1], a[1] * b[0]);
const rqOut = (a: RQ) => exactPair(String(a[0]), String(a[1]));
function goldenM(c: MCalculation, m: MFixture, kind = 'MARGIN') {
  const r = c.result,
    [a, b, d] = m.sales.p.lines;
  assert(a && b && d);
  const costs = new Map<string, RQ>([
    [a, rq(5271n, 220n)],
    [b, rq(325n, 42n)],
    [d, rq(9n, 8n)],
  ]);
  const net =
    kind === 'MARGIN'
      ? [2500n, 1200n, 150n]
      : kind === 'METHODS'
        ? [2995n, 1161n, 0n]
        : [2n, 5n, 150n];
  const gross =
    kind === 'MARGIN'
      ? [2812n, 1200n, 150n]
      : kind === 'METHODS'
        ? [3594n, 1393n, 0n]
        : [3n, 8n, 150n];
  const sales = new Map<
    string,
    { cost: RQ; net: RQ; base: bigint; gross: bigint }
  >(
    m.sales.p.lines.map((ref, i) => [
      ref,
      {
        cost: costs.get(ref)!,
        net: rq(net[i]!, 100n),
        base: net[i]!,
        gross: gross[i]!,
      },
    ]),
  );
  assert.equal(r.salesResult.state, 'CALCULATED');
  for (const line of r.salesResult.lines) {
    const expected = sales.get(line.salesLineRef)!;
    assert(expected && line.pricing);
    assert.deepEqual(line.exactCost, rqOut(expected.cost));
    assert.equal(line.pricing.money.baseMinor, String(expected.base));
    assert.equal(line.pricing.money.totalMinor, String(expected.gross));
  }
  assert.equal(r.checks.length, m.scopeSet.requiredScopes.length);
  for (const x of r.checks) {
    const scope = m.scopeSet.requiredScopes.find(
      (y) => y.scopeKind === x.scopeKind && y.scopeRef === x.scopeRef,
    )!;
    const pol = m.policies.find(
      (y) => y.scopeKind === x.scopeKind && y.scopeRef === x.scopeRef,
    )!;
    assert(scope && pol);
    assert.deepEqual(x.salesLineRefs, scope.salesLineRefs);
    const members = scope.salesLineRefs.map((y) => sales.get(y)!);
    const C = members.map((x) => x.cost).reduce(rqAdd, rq(0n)),
      N = members.map((x) => x.net).reduce(rqAdd, rq(0n)),
      P = rqSub(N, C),
      M = N[0] === 0n ? null : rqDiv(P, N),
      K = C[0] === 0n ? null : rqDiv(P, C);
    assert.deepEqual(x.cost, rqOut(C));
    assert.deepEqual(x.netRevenue, rqOut(N));
    assert.deepEqual(x.profit, rqOut(P));
    assert.deepEqual(x.actualMargin, M ? rqOut(M) : null);
    assert.deepEqual(x.actualMarkup, K ? rqOut(K) : null);
    assert.deepEqual(x.minimumMarginFraction, pol.minimumMarginFraction);
    const T = pol.minimumMarginFraction;
    assert.equal(
      x.state,
      M === null
        ? 'UNDEFINED'
        : M[0] * BigInt(T.denominator) >= BigInt(T.numerator) * M[1]
          ? 'PASS'
          : 'BELOW_THRESHOLD',
    );
  }
  assert.equal(
    r.salesResult.scope.money?.baseMinor,
    String(net.reduce((a, b) => a + b, 0n)),
  );
  assert.equal(
    r.salesResult.scope.money?.totalMinor,
    String(gross.reduce((a, b) => a + b, 0n)),
  );
  assert(!Object.hasOwn(r.assessment, 'readyForQuote'));
  assert.equal(c.fullDomainState, 'INCOMPLETE');
}
function assessmentState(
  h: MHistory,
  state: string,
  expectedDecisionRefs: string[] = [],
) {
  const a = h.assessments.at(-1)!;
  assert.equal(a.assessmentSnapshot.state, state);
  assert.deepEqual(
    a.assessmentSnapshot.applicableDecisionRefs,
    expectedDecisionRefs,
  );
  assert.equal(
    a.assessmentSnapshot.marginControlSatisfied,
    state === 'MARGIN_CONTROL_SATISFIED',
  );
  return a;
}
// No costing commands after the 07 marker. Prebuild actual independent roots under genuine 06.
type QuoteCost = {
  x: Awaited<ReturnType<typeof setupM>>;
  ack: MCalcAck;
  latest: MCalcAck;
  view: MCalculation;
  h: MHistory;
  history: Obj;
  input: MInput;
  superseded?: MCalcAck;
  supersededHistory?: Obj;
  costRoot: Obj;
  inquiry: Obj;
};
async function historicalM(a: MCalcAck) {
  return {
    prior: await historicalL(a),
    margin: await queryOne(
      owner,
      `SELECT (SELECT to_jsonb(d) FROM m5dev.m_draft_input d WHERE draft_id=$2) draft,(SELECT to_jsonb(m) FROM m5dev.m_calculation_result m WHERE calculation_id=$1) result,(SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM m5dev.m_check k WHERE calculation_id=$1) checks,(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.ordinal) FROM m5dev.m_assessment s WHERE calculation_id=$1) assessments,(SELECT jsonb_agg(to_jsonb(d) ORDER BY d.root_generation) FROM m5dev.m_decision d WHERE calculation_id=$1) decisions,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.m_decision_command_receipt c WHERE result_calculation_id=$1) decisions_command,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
      [a.calculationVersionId, a.draftVersionId, a.id],
    ),
  };
}
async function inquiryNative(id: string) {
  return queryOne(
    owner,
    'SELECT version,status::text,assigned_manager_user_id::text manager_id,assigned_engineer_user_id::text engineer_id FROM inquiry WHERE id=$1',
    [id],
  );
}
async function secondSeller(f: Fixture): Promise<Fixture> {
  const profileId = randomUUID(),
    sellerRef = randomUUID();
  await mInstaller.assertA03FixtureTarget(fixture, mReceipt);
  await fixture.query(
    "INSERT INTO m5dev.fixture_seller_profile(id,seller_ref,currency,is_current) VALUES($1,$2,'DST',true)",
    [profileId, sellerRef],
  );
  return { ...f, profileId, sellerRef };
}
async function prepareQuoteCost(
  options: SetupMOpts = {},
  makeFresh = false,
  qualify = true,
): Promise<QuoteCost> {
  assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a03-margin-v1');
  const x = await setupM(options),
    first = checkMCalc(await calculate(x.b, x.who), 3, x.b.draftVersionId),
    ack = makeFresh
      ? checkMCalc(await calculate(first, x.who), 4, first.draftVersionId)
      : first,
    v = await calcM(ack, x.who);
  let latest: MCalcAck = ack;
  if (qualify) {
    for (const c of v.result.checks.filter(
      (c) => c.state === 'BELOW_THRESHOLD',
    ))
      latest = checkDecision(
        await decide(latest, c, finance),
        ack,
        c,
        latest.version + 1,
      );
  }
  if (qualify) {
    candidateM(
      data<Obj[]>(
        ok(await x.who.web.request('GET', mCandidatesPath(x.sales, x.a)), 200),
      ),
      x.m,
    );
    await adoptionM(x.b, x.m, x.who);
  }
  assert.equal(
    (await root(ack, x.who)).currentCalculationVersionId,
    ack.calculationVersionId,
  );
  const h = await mHistory(ack, x.who);
  if (qualify)
    assessmentState(
      h,
      'MARGIN_CONTROL_SATISFIED',
      h.decisions.map((d) => d.decisionRef),
    );
  else assert.equal(h.currentness.marginControlSatisfied, false);
  assert.equal(h.currentness.state, 'CURRENT');
  if (qualify && x.sales.kind === 'MARGIN') goldenM(v, x.m);
  await verifyMNative(ack, v, h);
  const input = {
    ...v.input,
    assessedAt: h.assessments.at(-1)!.assessedAt,
    decisions: h.decisions,
  };
  assert.equal(
    sha(canonicalJson(input)),
    h.assessments.at(-1)!.assessmentInputDigest,
  );
  return {
    x,
    ack,
    latest,
    view: v,
    h,
    history: await historicalM(ack),
    input,
    superseded: makeFresh ? first : undefined,
    supersededHistory: makeFresh ? await historicalM(first) : undefined,
    costRoot: await rootNative(latest),
    inquiry: await inquiryNative(x.f.inquiryId),
  };
}
type QDraftInput =
  import('./m5-development/a04/quote-projection.js').A04QuoteDraftInput;
type QApprovalInput =
  import('./m5-development/a04/quote-projection.js').A04QuoteApprovalInput;
type QProjection =
  import('./m5-development/a04/quote-projection.js').A04QuoteProjection;
type QTechnical =
  import('./m5-development/a04/quote-projection.js').A04TechnicalWitness;
type QSeller =
  import('./m5-development/a04/quote-projection.js').A04SellerQuoteProfile;
type QTerms =
  import('./m5-development/a04/quote-projection.js').A04TermsWitness;
type QDisplay =
  import('./m5-development/a04/quote-projection.js').A04DisplayWitness;
type QuoteFixture = {
  c: QuoteCost;
  technical: QTechnical;
  seller: QSeller;
  terms: QTerms;
  display: QDisplay;
};
let alpha: QuoteCost,
  beta: QuoteCost,
  incompleteRoot: QuoteCost,
  undefinedRoot: QuoteCost,
  draftOnlyRoot: QuoteCost;
let expiryRoot: QuoteCost | undefined;
let earlierSourceCutoff: string | undefined;
let qe: QuoteFixture | undefined;
let qa: QuoteFixture,
  qb: QuoteFixture,
  qi: QuoteFixture,
  qu: QuoteFixture,
  qd: QuoteFixture;
let qReader: Actor,
  qHistoryReader: Actor,
  qNoScope: Actor,
  qOther: Actor,
  qNoSources: Actor;
const technicalCache = new Map<string, QTechnical>();
const qroute = '/v1/staff/quotes';
async function grantQuote(who: Actor, codes: string[]) {
  await proveOwner(owner);
  const known = await owner.query(
    'SELECT code FROM permission WHERE code=ANY($1::text[]) ORDER BY code',
    [codes],
  );
  assert.deepEqual(
    known.rows.map((x) => x.code),
    [...codes].sort(),
  );
  await owner.query(
    'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
    [who.roleId, codes],
  );
}
/** Ordinary permission removal on one dedicated owned synthetic role. */
async function removeQuoteGrant(
  who: Actor,
  code: 'quotes.drafts.write' | 'quotes.approve',
) {
  await proveOwner(owner);
  const result = await owner.query(
    'DELETE FROM role_permission WHERE role_id=$1 AND permission_id=(SELECT id FROM permission WHERE code=$2)',
    [who.roleId, code],
  );
  assert.equal(result.rowCount, 1);
}
/** Test-controlled assignment on the dedicated synthetic inquiry only. Neither
 * Inquiry.status nor its version, nor any live lifecycle, is modified. */
async function fixtureAssign(
  f: QuoteFixture,
  kind: 'manager' | 'engineer',
  from: string,
  to: string,
) {
  await proveOwner(owner);
  const key =
    kind === 'manager'
      ? 'assigned_manager_user_id'
      : 'assigned_engineer_user_id';
  const r = await owner.query(
    `UPDATE public.inquiry SET ${key}=$2::uuid WHERE id=$1::uuid AND ${key}=$3::uuid AND status='TRIAGE' AND version=$4`,
    [f.c.x.f.inquiryId, to, from, f.c.inquiry.version],
  );
  assert.equal(r.rowCount, 1);
}
/** Existing test-only post-guard gate; all actual service permission and scope
 * checks remain active. Always release the held HTTP request. */
async function qAfterGuardChange(
  who: Actor,
  path: string,
  request: () => Promise<Http>,
  change: () => Promise<void>,
) {
  const child = app;
  assert(child);
  const gateId = randomUUID();
  const armed = childMessage('ARMED', gateId);
  child.send({ kind: 'ARM', gateId, actorId: who.id, path });
  await armed;
  const reached = childMessage('REACHED', gateId);
  const pending = request();
  try {
    await reached;
    await change();
    seen.raceWitnesses++;
  } catch (e) {
    void pending.catch(() => undefined);
    throw e;
  } finally {
    child.send({ kind: 'RELEASE', gateId });
  }
  return pending;
}
async function seedQuote(c: QuoteCost): Promise<QuoteFixture> {
  assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a04-private-quote-v1');
  await qInstaller.assertA04FixtureTarget(fixture, qReceipt);
  const f = c.x.f,
    mi = c.input,
    pp = mi.sales.profile;
  assert(pp.kind === 'CONFIRMED');
  const cov = mi.sales.composition.coverage;
  assert(cov.kind === 'EXPLICIT');
  const common = () => ({
    evidenceRef: randomUUID(),
    confirmedBy: engineer.id,
    confirmedAt: recordedAt,
    validFrom: recordedAt,
    validUntil: farExpiry,
  });
  let technical = technicalCache.get(f.basisId);
  const createTechnical = !technical;
  if (!technical) {
    const occurrences =
      mi.sales.composition.costing.procurement.occurrences.map(
        ({
          occurrenceRef,
          ordinal,
          productRef,
          productVersionRef,
          quantity,
          requestedUnit,
        }) => ({
          occurrenceRef,
          ordinal,
          productRef,
          productVersionRef,
          quantity,
          requestedUnit,
        }),
      );
    technical = {
      kind: 'M5_TEST_OWNED_WHOLE_BASIS',
      witnessVersionRef: randomUUID(),
      inquiryRef: f.inquiryId,
      technicalBasisRef: f.basisId,
      technicalBasisDigest: f.basisDigest,
      occurrences,
      membershipDigest: sha(canonicalJson(occurrences)),
      engineerRef: engineer.id,
      evidenceRef: randomUUID(),
      confirmedAt: recordedAt,
      validFrom: recordedAt,
      validUntil: farExpiry,
      reason: 'Fictional private witness note',
    };
  }
  const label = c.x.sales.kind === 'MARGIN_BETA' ? 'Beta' : 'Alpha';
  const legal = {
      kind: 'TEST_ONLY_LEGAL_IDENTITY',
      versionRef: randomUUID(),
      sellerRef: f.sellerRef,
      label: 'TEST_ONLY Legal ' + label,
      ...common(),
    },
    bank = {
      kind: 'TEST_ONLY_BANK_DETAILS',
      versionRef: randomUUID(),
      sellerRef: f.sellerRef,
      label: 'TEST_ONLY Bank ' + label,
      ...common(),
    };
  const seller: QSeller = {
    kind: 'TEST_ONLY_SELLER_QUOTE_PROFILE',
    versionRef: randomUUID(),
    sellerRef: f.sellerRef,
    profileVersionRef: pp.profileVersionRef,
    costBasisPolicyVersionRef: pp.costBasisPolicyVersionRef,
    currency: 'DST',
    legalIdentityVersionRef: legal.versionRef,
    bankDetailsVersionRef: bank.versionRef,
    displayName: 'TEST_ONLY Seller ' + label,
    legalLabel: legal.label,
    bankLabel: bank.label,
    componentLabel: 'TEST_ONLY Component',
    ...common(),
  };
  const terms: QTerms = {
    kind: 'TEST_ONLY_TERMS',
    versionRef: randomUUID(),
    sellerQuoteProfileVersionRef: seller.versionRef,
    publicTerms: 'TEST_ONLY Terms ' + label,
    ...common(),
  };
  const display: QDisplay = {
    kind: 'TEST_ONLY_DISPLAY_BASIS',
    versionRef: randomUUID(),
    sellerQuoteProfileVersionRef: seller.versionRef,
    technicalBasisRef: f.basisId,
    compositionPlanVersionRef: c.x.p.planId,
    compositionInputDigest: sha(canonicalJson(mi.sales.composition)),
    sections: cov.sections.map((s, i) => ({
      sectionRef: s.sectionRef,
      title: i === 0 ? 'TEST_ONLY Section Alpha' : 'TEST_ONLY Section Beta',
      evidenceRef: randomUUID(),
    })),
    lines: cov.salesLines.map((l, i) => ({
      salesLineRef: l.salesLineRef,
      sectionRef: l.sectionRef,
      title: [
        'TEST_ONLY Fictional Bundle',
        'TEST_ONLY Fictional Material',
        'TEST_ONLY Fictional Delivery',
      ][i]!,
      quantity: l.saleQuantity,
      confirmedUnit: l.saleUnit,
      displayUnitLabel: [
        'TEST_ONLY Bundle',
        'TEST_ONLY Pieces',
        'TEST_ONLY Services',
      ][i]!,
      evidenceRef: randomUUID(),
    })),
    ...common(),
  };
  const digest = (x: unknown) => sha(canonicalJson(x));
  await fixture.query('BEGIN');
  try {
    if (createTechnical)
      await fixture.query(
        'INSERT INTO m5dev.fixture_q_technical_version(id,root_ref,version_no,inquiry_id,technical_basis_id,technical_basis_digest,engineer_id,valid_from,valid_until,is_current,witness_snapshot,witness_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,true,$9::jsonb,$10)',
        [
          technical.witnessVersionRef,
          randomUUID(),
          f.inquiryId,
          f.basisId,
          f.basisDigest,
          technical.engineerRef,
          recordedAt,
          farExpiry,
          JSON.stringify(technical),
          digest(technical),
        ],
      );
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_legal_version(id,root_ref,version_no,seller_ref,valid_from,valid_until,is_current,legal_snapshot,legal_digest) VALUES($1,$2,1,$3,$4,$5,true,$6::jsonb,$7)',
      [
        legal.versionRef,
        randomUUID(),
        f.sellerRef,
        recordedAt,
        farExpiry,
        JSON.stringify(legal),
        digest(legal),
      ],
    );
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_bank_version(id,root_ref,version_no,seller_ref,valid_from,valid_until,is_current,bank_snapshot,bank_digest) VALUES($1,$2,1,$3,$4,$5,true,$6::jsonb,$7)',
      [
        bank.versionRef,
        randomUUID(),
        f.sellerRef,
        recordedAt,
        farExpiry,
        JSON.stringify(bank),
        digest(bank),
      ],
    );
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_seller_profile_version(id,root_ref,version_no,seller_ref,seller_profile_version_id,cost_basis_policy_version_id,legal_version_id,bank_version_id,valid_from,valid_until,is_current,profile_snapshot,profile_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9,true,$10::jsonb,$11)',
      [
        seller.versionRef,
        randomUUID(),
        f.sellerRef,
        f.profileId,
        f.policyId,
        legal.versionRef,
        bank.versionRef,
        recordedAt,
        farExpiry,
        JSON.stringify(seller),
        digest(seller),
      ],
    );
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_terms_version(id,root_ref,version_no,seller_quote_profile_id,valid_from,valid_until,is_current,terms_snapshot,terms_digest) VALUES($1,$2,1,$3,$4,$5,true,$6::jsonb,$7)',
      [
        terms.versionRef,
        randomUUID(),
        seller.versionRef,
        recordedAt,
        farExpiry,
        JSON.stringify(terms),
        digest(terms),
      ],
    );
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_display_version(id,root_ref,version_no,seller_quote_profile_id,technical_basis_id,composition_plan_id,composition_input_digest,valid_from,valid_until,is_current,display_snapshot,display_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,true,$9::jsonb,$10)',
      [
        display.versionRef,
        randomUUID(),
        seller.versionRef,
        f.basisId,
        c.x.p.planId,
        display.compositionInputDigest,
        recordedAt,
        farExpiry,
        JSON.stringify(display),
        digest(display),
      ],
    );
    await fixture.query('COMMIT');
  } catch (e) {
    await fixture.query('ROLLBACK');
    throw e;
  }
  technicalCache.set(f.basisId, technical);
  return { c, technical, seller, terms, display };
}
type QAck = {
  id: string;
  version: number;
  draftVersionId: string;
  status: 'DRAFT' | 'APPROVED_PRIVATE';
  revisionId: string | null;
};
type QMeta = {
  id: string;
  inquiryId: string;
  version: number;
  draftVersionId: string;
  status: 'DRAFT' | 'APPROVED_PRIVATE';
  latestApprovedRevisionId: string | null;
  currentDraftNo: number;
};
type QDetail = QMeta & { projection: QProjection };
type QRevision = {
  id: string;
  inquiryId: string;
  revisionId: string;
  revisionNo: number;
  predecessorRevisionId: string | null;
  projection: QProjection;
};
const qpath = (a: QAck) => qroute + '/' + a.id;
const qRevisionPath = (a: QAck, r: string) => qpath(a) + '/revisions/' + r;
const qHeader = (version: number) => ({
  'If-Match': '"' + version + '"',
  'Idempotency-Key': randomUUID(),
});
function qBody(
  f: QuoteFixture,
  options: {
    presentation?: 'LINE' | 'SUMMARY' | 'MIXED';
    expiresAt?: string;
    onePart?: boolean;
    previous?: MCalcAck;
  } = {},
) {
  const c = f.c,
    sections = f.display.sections.map((s) => s.sectionRef),
    presentation = options.presentation ?? 'LINE',
    ack = options.previous ?? c.latest;
  return {
    inquiryId: c.x.f.inquiryId,
    costingId: ack.id,
    calculationVersionRef: ack.calculationVersionId,
    costingVersion: ack.version,
    assessmentVersionRef: ack.assessmentVersionRef,
    technicalWitnessVersionRef: f.technical.witnessVersionRef,
    sellerQuoteProfileVersionRef: f.seller.versionRef,
    displayWitnessVersionRef: f.display.versionRef,
    terms: { versionRef: f.terms.versionRef, evidenceRef: f.terms.evidenceRef },
    presentation,
    detailSectionRefs: presentation === 'MIXED' ? [sections[0]!] : [],
    parts: options.onePart
      ? [{ sectionRefs: [...sections].reverse() }]
      : [...sections].reverse().map((ref) => ({ sectionRefs: [ref] })),
    expiresAt: options.expiresAt ?? farExpiry,
    reason: 'Private fictional managerial note',
  };
}
function successorQ(
  f: QuoteFixture,
  a: QAck,
  opts: Parameters<typeof qBody>[1] = {},
) {
  const { inquiryId, ...b } = qBody(f, opts);
  void inquiryId;
  return { ...b, parentDraftVersionRef: a.draftVersionId };
}
function checkQ(
  r: Http,
  status: 201 | 200,
  version: number,
  wanted: QAck['status'],
): QAck {
  ok(r, status);
  const a = data<QAck>(r);
  eqKeys(a, ['id', 'version', 'draftVersionId', 'status', 'revisionId']);
  assert.match(a.id, uuid);
  assert.match(a.draftVersionId, uuid);
  assert.equal(a.version, version);
  assert.equal(a.status, wanted);
  if (wanted === 'DRAFT') assert.equal(a.revisionId, null);
  else assert.match(a.revisionId ?? '', uuid);
  assert.equal(r.headers.get('etag'), '"' + version + '"');
  eqKeys(r.body, ['data', 'meta']);
  eqKeys(r.body.meta, ['requestId']);
  return a;
}
async function createQ(
  f: QuoteFixture,
  opts: Parameters<typeof qBody>[1] = {},
  who = f.c.x.who,
  key = randomUUID(),
) {
  return checkQ(
    await who.web.write(
      qroute,
      qBody(f, opts),
      Number(f.c.inquiry.version),
      key,
    ),
    201,
    1,
    'DRAFT',
  );
}
async function approveQ(
  a: QAck,
  who = manager,
  key: string = randomUUID(),
  body: unknown = { draftVersionRef: a.draftVersionId },
) {
  return who.web.write(qpath(a) + '/approve', body, a.version, key);
}
async function qDetail(a: QAck, who = qReader) {
  const r = ok(await who.web.request('GET', qpath(a)), 200);
  const d = data<QDetail>(r);
  eqKeys(d, [
    'id',
    'inquiryId',
    'version',
    'draftVersionId',
    'status',
    'latestApprovedRevisionId',
    'currentDraftNo',
    'projection',
  ]);
  assert.equal(d.id, a.id);
  assert.equal(r.headers.get('etag'), '"' + d.version + '"');
  return d;
}
async function qRevision(a: QAck, ref = a.revisionId!, who = qHistoryReader) {
  assert(ref);
  const d = data<QRevision>(
    ok(await who.web.request('GET', qRevisionPath(a, ref)), 200),
  );
  eqKeys(d, [
    'id',
    'inquiryId',
    'revisionId',
    'revisionNo',
    'predecessorRevisionId',
    'projection',
  ]);
  assert.equal(d.id, a.id);
  assert.equal(d.revisionId, ref);
  return d;
}
async function qState() {
  const q = await owner.query(
    `SELECT 'qPackage' name,count(*)::int count FROM m5dev.q_package UNION ALL SELECT 'qDraft',count(*) FROM m5dev.q_draft_version UNION ALL SELECT 'qRevision',count(*) FROM m5dev.q_revision UNION ALL SELECT 'draftParts',count(*) FROM m5dev.q_draft_part UNION ALL SELECT 'draftPartSections',count(*) FROM m5dev.q_draft_part_section UNION ALL SELECT 'revisionParts',count(*) FROM m5dev.q_revision_part UNION ALL SELECT 'revisionPartSections',count(*) FROM m5dev.q_revision_part_section UNION ALL SELECT 'displayMap',count(*) FROM m5dev.q_display_map UNION ALL SELECT 'qCommands',count(*) FROM m5dev.q_command_receipt UNION ALL SELECT 'qAudit',count(*) FROM audit_event WHERE action IN ('m5.quote.created','m5.quote.draft.saved','m5.quote.revision.draft.created','m5.quote.approved') AND outcome='SUCCESS'`,
  );
  return {
    ...(await state()),
    ...Object.fromEntries(q.rows.map((r) => [String(r.name), Number(r.count)])),
  };
}
async function rootQNative(a: QAck) {
  return queryOne(
    owner,
    'SELECT inquiry_id::text,version,current_draft_id::text,latest_approved_revision_id::text FROM m5dev.q_package WHERE id=$1',
    [a.id],
  );
}
async function qNoMutation(work: () => Promise<unknown>, a?: QAck) {
  const before = await qState(),
    root = a ? await rootQNative(a) : null;
  await work();
  assert.deepEqual(await qState(), before);
  if (a) assert.deepEqual(await rootQNative(a), root);
}
async function assertCostUnchanged(f: QuoteFixture) {
  assert.deepEqual(await rootNative(f.c.latest), f.c.costRoot);
  assert.deepEqual(await inquiryNative(f.c.x.f.inquiryId), f.c.inquiry);
  assert.equal(f.c.inquiry.status, 'TRIAGE');
  assert.deepEqual(await historicalM(f.c.ack), f.c.history);
  if (f.c.superseded)
    assert.deepEqual(await historicalM(f.c.superseded), f.c.supersededHistory);
}
function proofContext(f: QuoteFixture) {
  const c = f.c,
    a = c.latest,
    v = c.view;
  return {
    inquiryRef: c.x.f.inquiryId,
    costingRef: a.id,
    draftVersionRef: a.draftVersionId,
    calculationVersionRef: a.calculationVersionId,
    assessmentVersionRef: a.assessmentVersionRef,
    costingGeneration: a.version,
    technicalBasisRef: c.x.f.basisId,
    technicalBasisDigest: c.x.f.basisDigest,
    compositionPlanVersionRef: c.x.p.planId,
    pricingPlanVersionRef: c.x.sales.pricingPlanVersionRef,
    salesInputDigest: v.salesProof.inputDigest,
    marginInputDigest: sha(canonicalJson(c.input)),
    assessmentDigest: sha(
      canonicalJson(c.h.assessments.at(-1)!.assessmentSnapshot),
    ),
  };
}
function qCollectRefs(x: unknown, out = new Set<string>()) {
  if (typeof x === 'string') {
    if (uuid.test(x)) out.add(x);
  } else if (x && typeof x === 'object') {
    for (const v of Object.values(x)) qCollectRefs(v, out);
  }
  return out;
}
function qRefSet(m: QDraftInput['displayRefs']) {
  return new Set([
    m.quoteRef,
    ...m.parts.map((p) => p.displayRef),
    ...m.sections.map((s) => s.displayRef),
    ...m.lines.map((l) => l.displayRef),
  ]);
}
function qSafeProjection(
  projection: QProjection,
  input: QDraftInput,
  displayRefs: QDraftInput['displayRefs'],
  f: QuoteFixture,
  revisionNo: number | null,
) {
  // Independent known pre-07 integer minor amounts; no recalc or quote rounding.
  const money =
    f.c.x.sales.kind === 'MARGIN_BETA'
      ? [
          moneyExpected('5000', '1000', '6000'),
          moneyExpected('3000', '300', '3300'),
          moneyExpected('200', '0', '200'),
        ]
      : [
          moneyExpected('2500', '312', '2812'),
          moneyExpected('1200', '0', '1200'),
          moneyExpected('150', '0', '150'),
        ];
  const lineMoney = new Map<string, ReturnType<typeof moneyExpected>>(
    f.c.x.p.lines.map((ref, i) => [ref, money[i]!]),
  );
  const cov = input.marginInput.sales.composition.coverage;
  assert(cov.kind === 'EXPLICIT');
  const total = (xs: ReturnType<typeof moneyExpected>[]) => {
    const b = xs.reduce((a, x) => a + BigInt(x.baseMinor), 0n),
      t = xs.reduce((a, x) => a + BigInt(x.componentMinor), 0n);
    return moneyExpected(String(b), String(t), String(b + t));
  };
  const sectionProjection: QProjection['sections'][number][] = cov.sections.map(
    (s) => {
      const x = input.displayWitness.sections.find(
          (z) => z.sectionRef === s.sectionRef,
        )!,
        m = displayRefs.sections.find((z) => z.sectionRef === s.sectionRef)!,
        amount = total(s.salesLineRefs.map((z) => lineMoney.get(z)!));
      const base = { ref: m.displayRef, title: x.title, money: amount };
      if (
        input.intent.presentation === 'LINE' ||
        input.intent.detailSectionRefs.includes(s.sectionRef)
      )
        return {
          ...base,
          mode: 'DETAIL',
          lines: s.salesLineRefs.map((ref) => {
            const l = input.displayWitness.lines.find(
                (x) => x.salesLineRef === ref,
              )!,
              map = displayRefs.lines.find((x) => x.salesLineRef === ref)!;
            return {
              ref: map.displayRef,
              title: l.title,
              quantity: l.quantity,
              unit: l.displayUnitLabel,
              money: lineMoney.get(ref)!,
            };
          }),
        };
      return { ...base, mode: 'SUMMARY' };
    },
  );
  const parts = input.intent.parts.map((p) => {
    const mp = displayRefs.parts.find((v) => v.partRef === p.partRef)!,
      refs = p.sectionRefs.map(
        (s) => displayRefs.sections.find((v) => v.sectionRef === s)!.displayRef,
      );
    return {
      ref: mp.displayRef,
      sectionRefs: refs,
      money: total(
        refs.map((ref) => sectionProjection.find((s) => s.ref === ref)!.money),
      ),
    };
  });
  const expected: QProjection = {
    kind: 'SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1',
    quoteRef: displayRefs.quoteRef,
    revisionNo,
    seller: {
      name: f.seller.displayName,
      legalLabel: f.seller.legalLabel,
      bankLabel: f.seller.bankLabel,
      componentLabel: f.seller.componentLabel,
    },
    expiresAt: input.intent.expiresAt,
    currency: 'DST',
    scale: 2,
    presentation: input.intent.presentation,
    publicTerms: f.terms.publicTerms,
    parts,
    sections: sectionProjection,
    totals: total(money),
  };
  assert.deepEqual(projection, expected);
  const serial = JSON.stringify(projection),
    allowed = qRefSet(displayRefs),
    privateRefs = qCollectRefs(input);
  for (const ref of allowed) privateRefs.delete(ref);
  for (const ref of qCollectRefs(projection)) assert(allowed.has(ref));
  for (const ref of privateRefs) assert(!serial.includes(ref));
  for (const key of [
    'costingRef',
    'assessmentVersionRef',
    'salesInputDigest',
    'actualMargin',
    'actualMarkup',
    'purchase',
    'supplier',
    'technicalBasis',
    'checkDigest',
    'discountStages',
    'profileVersionRef',
    'confirmedBy',
    'confirmedAt',
    'sourceSnapshot',
    'readyForQuote',
    'token',
    'issueAt',
    'filename',
    'audit',
    'Private fictional managerial note',
  ])
    assert(!serial.includes(key));
  for (const s of projection.sections)
    if (s.mode === 'SUMMARY') assert(!Object.hasOwn(s, 'lines'));
  assert.deepEqual(
    projection.totals,
    total(projection.parts.map((p) => p.money)),
  );
  assert.deepEqual(
    projection.totals,
    total(projection.sections.map((p) => p.money)),
  );
}
async function qVerifyDraft(
  a: QAck,
  f: QuoteFixture,
  body: ReturnType<typeof qBody> | ReturnType<typeof successorQ>,
  detail: QDetail,
) {
  const stored = await queryOne(
    owner,
    `SELECT to_jsonb(d) row,d.input_snapshot input,d.projection_snapshot projection,d.draft_digest,d.projection_digest FROM m5dev.q_draft_version d WHERE id=$1`,
    [a.draftVersionId],
  );
  const input = stored.input as QDraftInput,
    projection = stored.projection as QProjection;
  assert.deepEqual(projection, detail.projection);
  assert.equal(input.packageRef, a.id);
  assert.equal(input.quoteDraftRef, a.draftVersionId);
  assert.equal(input.quoteDraftNo, detail.currentDraftNo);
  assert.deepEqual(input.context, proofContext(f));
  assert.deepEqual(input.marginInput, f.c.input);
  assert.deepEqual(input.technicalWitness, f.technical);
  assert.deepEqual(input.sellerProfile, f.seller);
  assert.deepEqual(input.termsWitness, f.terms);
  assert.deepEqual(input.displayWitness, f.display);
  assert.equal(input.intent.managerRef, f.c.x.who.id);
  assert.equal(input.intent.expiresAt, body.expiresAt);
  assert.equal(input.intent.presentation, body.presentation);
  assert.deepEqual(input.intent.detailSectionRefs, body.detailSectionRefs);
  assert.deepEqual(
    input.intent.parts.map((x) => ({ sectionRefs: x.sectionRefs })),
    body.parts,
  );
  assert.equal(input.intent.reason, body.reason);
  assert.equal(input.intent.selectedTermsVersionRef, f.terms.versionRef);
  assert.equal(input.intent.selectedTermsEvidenceRef, f.terms.evidenceRef);
  assert.match(input.intent.capturedAt, nowISO);
  assert.equal(stored.projection_digest, sha(canonicalJson(projection)));
  assert.equal(
    stored.draft_digest,
    sha(
      canonicalJson({
        algorithmVersion: 'A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1',
        draft: input,
        projectionDigest: stored.projection_digest,
      }),
    ),
  );
  const privateRow = obj(stored.row);
  assert.equal(privateRow.inquiry_version, f.c.inquiry.version);
  assert.equal(privateRow.costing_generation, f.c.latest.version);
  assert.equal(privateRow.calculation_id, f.c.ack.calculationVersionId);
  assert.equal(privateRow.assessment_id, f.c.latest.assessmentVersionRef);
  qSafeProjection(projection, input, input.displayRefs, f, null);
  const pure = (
    await import('./m5-development/a04/quote-projection.js')
  ).evaluateA04QuoteDraft(input);
  assert.equal(pure.fullDomainState, 'INCOMPLETE');
  assert.deepEqual(pure.liveBlockingIssues, [
    'TECHNICAL_BASIS_UNAVAILABLE',
    'SELLER_QUOTE_PROFILE_INCOMPLETE',
  ]);
  assert.deepEqual(pure.projection, projection);
  return { stored, input, projection };
}
async function qVerifyRevision(
  a: QAck,
  f: QuoteFixture,
  old: Awaited<ReturnType<typeof qVerifyDraft>>,
  revision: QRevision,
) {
  assert(a.revisionId);
  const stored = await queryOne(
    owner,
    `SELECT to_jsonb(r) row,r.approval_intent_snapshot approval_intent,r.projection_snapshot projection,r.projection_digest,r.approval_digest,r.draft_digest FROM m5dev.q_revision r WHERE id=$1`,
    [a.revisionId],
  );
  const approval = {
    ...obj(stored.approval_intent),
    draft: old.input,
  } as unknown as QApprovalInput;
  assert.deepEqual(stored.projection, revision.projection);
  assert.equal(approval.approvalRef, a.revisionId);
  assert.equal(approval.approvedBy, f.c.x.who.id);
  assert.match(approval.approvedAt, nowISO);
  assert.equal(approval.revisionNo, revision.revisionNo);
  assert.equal(approval.expectedDraftDigest, old.stored.draft_digest);
  assert.deepEqual(approval.currentContext, proofContext(f));
  assert.equal(stored.draft_digest, old.stored.draft_digest);
  assert.equal(stored.projection_digest, sha(canonicalJson(stored.projection)));
  assert.equal(
    stored.approval_digest,
    sha(
      canonicalJson({
        algorithmVersion: 'A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1',
        approval,
        projectionDigest: stored.projection_digest,
      }),
    ),
  );
  for (const ref of qRefSet(approval.displayRefs))
    assert(!qRefSet(old.input.displayRefs).has(ref));
  qSafeProjection(
    revision.projection,
    old.input,
    approval.displayRefs,
    f,
    revision.revisionNo,
  );
  const pure = (
    await import('./m5-development/a04/quote-projection.js')
  ).evaluateA04QuoteApproval(approval);
  assert.equal(pure.fullDomainState, 'INCOMPLETE');
  assert.deepEqual(pure.projection, revision.projection);
  return stored;
}
async function qVerifyAudit(
  a: QAck,
  f: QuoteFixture,
  action: string,
  reason: string,
  extra: Obj = {},
) {
  const row = await queryOne(
    owner,
    `SELECT reason_code,changes,entity_type,actor_user_id::text actor FROM audit_event WHERE entity_id=$1 AND action=$2 AND outcome='SUCCESS' AND changes->>'version'=$3`,
    [a.id, action, String(a.version)],
  );
  assert.equal(row.reason_code, reason);
  assert.equal(row.entity_type, 'QuotePackage');
  assert.equal(row.actor, f.c.x.who.id);
  const changes = obj(row.changes);
  eqKeys(changes, [
    'inquiryId',
    'draftVersionId',
    'version',
    'partCount',
    'sectionCount',
    ...Object.keys(extra),
  ]);
  assert.equal(changes.inquiryId, f.c.x.f.inquiryId);
  assert.equal(changes.draftVersionId, a.draftVersionId);
  assert.equal(changes.version, a.version);
  assert.equal(changes.sectionCount, f.display.sections.length);
  assert(Number.isInteger(changes.partCount));
  for (const [k, v] of Object.entries(extra)) assert.equal(changes[k], v);
}
async function qHistorical(a: QAck) {
  return queryOne(
    owner,
    `SELECT (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.no) FROM m5dev.q_draft_version d WHERE package_id=$1) drafts,(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.revision_no) FROM m5dev.q_revision r WHERE package_id=$1) revisions,(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.display_ref) FROM m5dev.q_display_map m WHERE package_id=$1) display_maps,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.q_command_receipt c WHERE result_package_id=$1) commands,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$1 AND outcome='SUCCESS' AND action IN('m5.quote.created','m5.quote.draft.saved','m5.quote.revision.draft.created','m5.quote.approved')) audits`,
    [a.id],
  );
}
let mainQuote: {
  first: QAck;
  draft: QAck;
  approved: QAck;
  approvalKey: string;
  key: string;
  body: ReturnType<typeof qBody>;
  draftBody: ReturnType<typeof successorQ>;
  draftKey: string;
  revision: QRevision;
  draftStored: Awaited<ReturnType<typeof qVerifyDraft>>;
  revisionStored: Obj;
};
let finalQuote: { approved: QAck; revision: QRevision; history: Obj };

describe.skipIf(!enabled)(
  'A04 owned native private quote (genuine A01, P, C04, L05 and M06 histories)',
  () => {
    vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });
    beforeAll(async () => {
      assert.equal(process.env.APP_ENV, 'development');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a01-v1');
      assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
      assert.equal(process.env.M5_A02_RECEIPT_FILE, undefined);
      const proofFile = uri('M5_A04_RECEIPT_FILE');
      assert.equal(statSync(proofFile).mode & 0o777, 0o600);
      const proof = JSON.parse(readFileSync(proofFile, 'utf8'));
      ({ receipt, redisProof, ownerUri, fixtureUri } = proof);
      a02Receipt = { a01: receipt, a02Nonce: proof.a02Nonce };
      cReceipt = { a02: a02Receipt, cNonce: proof.cNonce };
      lReceipt = { c: cReceipt, lNonce: proof.lNonce };
      mReceipt = { l: lReceipt, marginNonce: proof.marginNonce };
      qReceipt = { m: mReceipt, quoteNonce: proof.quoteNonce };
      for (const s of [ownerUri, fixtureUri, uri('STAFF_DATABASE_URL')]) {
        const u = new URL(s);
        assert.equal(u.hostname, '127.0.0.1');
        assert.equal(u.port, String(receipt.port));
        assert.equal(u.pathname, '/' + receipt.databaseName);
        assert.equal(u.search, '');
        assert.equal(u.hash, '');
      }
      assert(!Object.values(process.env).includes(ownerUri));
      assert(!Object.values(process.env).includes(fixtureUri));
      installer = await import('./m5-development/install/ownership.js');
      a02Installer = await import('./m5-development/a02/install/ownership.js');
      cInstaller = await import('./m5-development/a02/c/install/ownership.js');
      lInstaller = await import('./m5-development/a02/l/install/ownership.js');
      mInstaller = await import('./m5-development/a03/install/ownership.js');
      qInstaller = await import('./m5-development/a04/install/ownership.js');
      owner = await connect(ownerUri, 'cqa-owner-a01');
      await proveOwner(owner);
      fixture = await connect(fixtureUri, 'cqa-fixture-a01');
      await installer.assertM5DevFixtureTarget(fixture, receipt);
      await startApp('a01');
      legacyManager = await actor(all, 'cqa-legacy');
      engineer = await actor(
        ['inquiries.read_assigned', 'inquiries.read_all'],
        'cqa-engineer',
      );
      const f = await makeFixture(legacyManager),
        createKey = randomUUID(),
        successorKey = randomUUID(),
        createInput = createBody(f),
        first = checkAck(
          await legacyManager.web.write(route, createInput, 1, createKey),
          1,
        ),
        successorInput = successor(first, [
          chosen(f.occurrences[0], f.offers[0]),
          unknown(f.occurrences[1]),
        ]),
        selected = checkAck(
          await legacyManager.web.write(
            successorPath(first.id),
            successorInput,
            first.version,
            successorKey,
          ),
          2,
        ),
        breakdown = await readFull(selected, legacyManager);
      await nativeAudit(selected, legacyManager, [1, 0, 1]);
      assert.equal(
        privateReceipt(occ(breakdown, f.occurrences[0])).sourceSnapshot
          .quotedAmount,
        '123.456789',
      );
      predecessor = {
        fixture: f,
        first,
        selected,
        createKey,
        successorKey,
        createInput,
        successorInput,
        breakdown,
        history: await historicalA01(f, selected),
      };
      console.log('A01_PREDECESSOR_HISTORY_WITNESS');
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a02-v1';
      owner = await connect(ownerUri, 'cqa-sole-03-owner');
      await proveOwner(owner);
      await a02Installer.installA02Profile(owner, a02Receipt);
      await proofAbsent('a01');
      assert.deepEqual(await historicalA01(f, selected), predecessor.history);
      fixture = await connect(fixtureUri, 'cqa-fixture-p');
      await a02Installer.assertA02FixtureTarget(fixture, a02Receipt);
      await startApp('a02');
      manager = await actor(allA02, 'cqa-manager');
      const pf = await makeA02(),
        pCreateKey = randomUUID(),
        pSaveKey = randomUUID(),
        pCalcKey = randomUUID(),
        pa = await createA02(pf, manager, pCreateKey),
        pb = checkAck(
          await saveA02(pf, pa, manager, bothChoices(pf), pSaveKey),
          2,
        ),
        pc = checkCalc(
          await calculate(pb, manager, pCalcKey),
          3,
          pb.draftVersionId,
        ),
        pv = await calculation(pc),
        pBreak = await readFull(pb);
      golden(pv);
      oldP = {
        f: pf,
        first: pa,
        selected: pb,
        calc: pc,
        createKey: pCreateKey,
        saveKey: pSaveKey,
        calcKey: pCalcKey,
        view: pv,
        breakdown: pBreak,
        history: await historicalP(pc),
      };
      console.log('A02_P_PREDECESSOR_HISTORY_WITNESS');
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a02-c-v1';
      owner = await connect(ownerUri, 'cqa-sole-04-owner');
      await proveOwner(owner);
      await cInstaller.installA02CProfile(owner, cReceipt);
      await proofAbsent('a02');
      await proofAbsent('a01');
      assert.deepEqual(await historicalP(pc), oldP.history);
      assert.deepEqual(await historicalA01(f, selected), predecessor.history);
      fixture = await connect(fixtureUri, 'cqa-fixture-composition');
      await cInstaller.assertA02CFixtureTarget(fixture, cReceipt);
      nativeRuntime = await connect(
        uri('STAFF_DATABASE_URL'),
        'cqa-runtime-composition',
      );
      assert.deepEqual(
        await queryOne(
          nativeRuntime,
          "SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') restricted",
        ),
        {
          role: receipt.runtimeRole,
          db: receipt.databaseName,
          restricted: true,
        },
      );
      await startApp('a02-c');

      // Actual C04 predecessor history generated through its genuine unchanged
      // restricted app, not fabricated rows or a copied database.
      const cf = await makeA02(),
        cp = await seedCPlan(cf),
        cCreateKey = randomUUID(),
        cSaveKey = randomUUID(),
        cCalcKey = randomUUID(),
        ca = await createC(cf, manager, cCreateKey),
        cb = checkAck(
          await manager.web.write(
            successorPath(ca.id),
            successorC(cp, ca),
            ca.version,
            cSaveKey,
          ),
          2,
        ),
        cc = checkCalc(
          await calculate(cb, manager, cCalcKey),
          3,
          cb.draftVersionId,
        ),
        cv = await calcC(cc),
        cBreak = await readFull(cb);
      goldenC(cv, cp);
      await verifyCNative(cc, cv, cp);
      oldC = {
        p: cp,
        first: ca,
        selected: cb,
        calc: cc,
        createKey: cCreateKey,
        saveKey: cSaveKey,
        calcKey: cCalcKey,
        view: cv,
        breakdown: cBreak,
        history: await historicalC(cc),
      };
      console.log('A02_C_PREDECESSOR_HISTORY_WITNESS');
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a02-l-v1';
      owner = await connect(ownerUri, 'lqa-sole-05-owner');
      await proveOwner(owner);
      await lInstaller.installA02LProfile(owner, lReceipt);
      await proofAbsent('a02-c');
      await proofAbsent('a02');
      await proofAbsent('a01');
      assert.deepEqual(await historicalC(cc), oldC.history);
      assert.deepEqual(await historicalP(pc), oldP.history);
      assert.deepEqual(await historicalA01(f, selected), predecessor.history);
      fixture = await connect(fixtureUri, 'lqa-fixture-sales');
      await lInstaller.assertA02LFixtureTarget(fixture, lReceipt);
      nativeRuntime = await connect(
        uri('STAFF_DATABASE_URL'),
        'lqa-runtime-sales',
      );
      assert.deepEqual(
        await queryOne(
          nativeRuntime,
          "SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') restricted",
        ),
        {
          role: receipt.runtimeRole,
          db: receipt.databaseName,
          restricted: true,
        },
      );
      await startApp('a02-l');
      const x = await setupL({ kind: 'DISCOUNTS' }),
        calcKey = randomUUID(),
        ack = checkCalc(
          await calculate(x.b, manager, calcKey),
          3,
          x.b.draftVersionId,
        ),
        view = await calcL(ack),
        lBreakdown = await readFull(x.b);
      goldenL(view, x.sales);
      verifyPricingCandidate(
        data<Obj[]>(
          ok(
            await manager.web.request('GET', lCandidatesPath(x.sales, x.a)),
            200,
          ),
        ),
        x.sales,
      );
      await verifyLNative(ack, view, x.sales.pricingPlanVersionRef);
      oldL = {
        x,
        ack,
        calcKey,
        view,
        breakdown: lBreakdown,
        history: await historicalL(ack),
      };
      console.log('A02_L_PREDECESSOR_HISTORY_WITNESS');
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a03-margin-v1';
      owner = await connect(ownerUri, 'mqa-sole-06-owner');
      await proveOwner(owner);
      await mInstaller.installA03Profile(owner, mReceipt);
      await proofAbsent('a02-l');
      await proofAbsent('a02-c');
      await proofAbsent('a02');
      await proofAbsent('a01');
      assert.deepEqual(await historicalL(ack), oldL.history);
      assert.deepEqual(await historicalC(cc), oldC.history);
      assert.deepEqual(await historicalP(pc), oldP.history);
      assert.deepEqual(await historicalA01(f, selected), predecessor.history);
      fixture = await connect(fixtureUri, 'mqa-fixture');
      await mInstaller.assertA03FixtureTarget(fixture, mReceipt);
      nativeRuntime = await connect(uri('STAFF_DATABASE_URL'), 'mqa-runtime');
      assert.deepEqual(
        await queryOne(
          nativeRuntime,
          "SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') restricted",
        ),
        {
          role: receipt.runtimeRole,
          db: receipt.databaseName,
          restricted: true,
        },
      );
      await startApp('a03');
      console.log('A03_CHILD_READY_RESTRICTED');
      finance = await actor(financePermissions, 'mqa-finance');
      managerWithRight = await actor(
        [...allA02, marginRight],
        'mqa-manager-explicit-right',
      );
      // Build complete genuine 06 roots before installing quote-only 07. No
      // costing mutation is invoked after the upgrade.
      alpha = await prepareQuoteCost({ kind: 'MARGIN' }, true);
      const altFixture = await secondSeller(alpha.x.f);
      beta = await prepareQuoteCost({
        kind: 'MARGIN_BETA',
        baseFixture: altFixture,
      });
      assert.equal(alpha.x.f.inquiryId, beta.x.f.inquiryId);
      assert.equal(alpha.x.f.basisId, beta.x.f.basisId);
      assert.notEqual(alpha.x.f.sellerRef, beta.x.f.sellerRef);
      assert.notEqual(alpha.ack.id, beta.ack.id);
      incompleteRoot = await prepareQuoteCost(
        { unknownMargin: true },
        false,
        false,
      );
      undefinedRoot = await prepareQuoteCost({ kind: 'METHODS' }, false, false);
      draftOnlyRoot = await prepareQuoteCost({ assigned: managerWithRight });
      if (!directSchemaProof) {
        // Seal a distinct genuine 06 root last, with one immutable P validity
        // deadline. No source timestamp is altered after the 07 upgrade.
        earlierSourceCutoff = String(
          (
            await queryOne(
              fixture,
              `SELECT to_char((clock_timestamp()+interval '70 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp`,
            )
          ).stamp,
        );
        expiryRoot = await prepareQuoteCost({
          sourceExpiry: earlierSourceCutoff,
        });
        assert.equal(
          expiryRoot.x.f.a02Offers[0].source.expiresAt,
          earlierSourceCutoff,
        );
        assert.equal(
          expiryRoot.x.f.a02Offers[0].source.cutoffAt,
          earlierSourceCutoff,
        );
      }
      console.log('A03_PREDECESSOR_HISTORY_WITNESS');
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a04-private-quote-v1';
      owner = await connect(ownerUri, 'qqa-sole-07-owner');
      await proveOwner(owner);
      await qInstaller.installA04Profile(owner, qReceipt);
      await proofAbsent('a03');
      await proofAbsent('a02-l');
      await proofAbsent('a02-c');
      await proofAbsent('a02');
      await proofAbsent('a01');
      assert.deepEqual(await historicalL(oldL.ack), oldL.history);
      assert.deepEqual(await historicalC(oldC.calc), oldC.history);
      assert.deepEqual(await historicalP(oldP.calc), oldP.history);
      assert.deepEqual(
        await historicalA01(predecessor.fixture, predecessor.selected),
        predecessor.history,
      );
      for (const source of [
        alpha,
        beta,
        incompleteRoot,
        undefinedRoot,
        draftOnlyRoot,
      ])
        assert.deepEqual(await historicalM(source.ack), source.history);
      fixture = await connect(fixtureUri, 'qqa-fixture');
      await qInstaller.assertA04FixtureTarget(fixture, qReceipt);
      nativeRuntime = await connect(uri('STAFF_DATABASE_URL'), 'qqa-runtime');
      assert.deepEqual(
        await queryOne(
          nativeRuntime,
          "SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') restricted",
        ),
        {
          role: receipt.runtimeRole,
          db: receipt.databaseName,
          restricted: true,
        },
      );
      await startApp();
      console.log('A04_CHILD_READY_RESTRICTED');
      await grantQuote(manager, ['quotes.drafts.write', 'quotes.approve']);
      await grantQuote(managerWithRight, ['quotes.drafts.write']);
      qReader = await actor(
        ['quotes.read', 'inquiries.read_all'],
        'qqa-reader',
      );
      qHistoryReader = await actor(
        ['quotes.history.read', 'inquiries.read_all'],
        'qqa-history',
      );
      qNoScope = await actor(
        ['quotes.read', 'quotes.history.read', 'inquiries.read_assigned'],
        'qqa-out-of-scope',
      );
      qOther = await actor(
        [
          'quotes.drafts.write',
          'quotes.approve',
          'pricing.costings.read',
          'inquiries.read_all',
          ...financeReads,
        ],
        'qqa-unassigned-writer',
      );
      qNoSources = await actor(
        [
          'quotes.drafts.write',
          'pricing.costings.read',
          'inquiries.read_all',
          ...financeReads.filter((p) => p !== 'suppliers.offers.read'),
        ],
        'qqa-source-limited',
      );
      qa = await seedQuote(alpha);
      qb = await seedQuote(beta);
      qi = await seedQuote(incompleteRoot);
      qu = await seedQuote(undefinedRoot);
      qd = await seedQuote(draftOnlyRoot);
      if (expiryRoot) {
        assert.deepEqual(await historicalM(expiryRoot.ack), expiryRoot.history);
        qe = await seedQuote(expiryRoot);
      }
    });
    afterAll(async () => {
      try {
        await closeApp();
      } finally {
        for (const c of [...clients]) await closeClient(c).catch(() => {});
      }
      if (directSchemaProof) return;
      console.log(
        'A04_RUNTIME_RECEIPT ' +
          JSON.stringify({
            scope: 'OWNED_SYNTHETIC_PRIVATE_QUOTE_ONLY',
            controlledAuthorityMode:
              'OWNER_FIXTURE_ONLY_NO_INQUIRY_VERSION_OR_STATUS_CHANGE',
            earlierSourceMode: 'IMMUTABLE_PRE_07_P_CUTOFF',
            ...seen,
            cases,
          }),
      );
    });
    if (directSchemaProof) {
      it('direct native private quote schema proof on independently owned genuine prior HTTP histories', async () => {
        await closeApp();
        const { runA04SchemaProof } =
          await import('./m5-development/a04/install/schema-proof.js');
        const result = await runA04SchemaProof(
          owner,
          fixture,
          nativeRuntime,
          qReceipt,
          qBody(qa),
          qBody(qb),
          manager.id,
          qNoSources.id,
        );
        assert(result.sqlDenies > 0);
        assert.equal(result.fullDomainState, 'INCOMPLETE');
        assert.equal(result.authority, 'SYNTHETIC_TEST_ONLY');
        console.log('A04_DIRECT_SCHEMA_RECEIPT ' + JSON.stringify(result));
      });
      return;
    }
    it('genuine prior A01/P/C/L/M histories and current quote-only restricted native profile; no cost or inquiry write', async () => {
      assert.deepEqual(
        await historicalA01(predecessor.fixture, predecessor.selected),
        predecessor.history,
      );
      assert.deepEqual(await historicalP(oldP.calc), oldP.history);
      assert.deepEqual(await historicalC(oldC.calc), oldC.history);
      assert.deepEqual(await historicalL(oldL.ack), oldL.history);
      for (const q of [qa, qb, qi, qu, qd]) await assertCostUnchanged(q);
      assert.deepEqual(qa.technical, qb.technical);
      assert.notEqual(qa.seller.versionRef, qb.seller.versionRef);
      assert.notEqual(qa.c.latest.id, qb.c.latest.id);
      assert.notEqual(
        qa.c.latest.calculationVersionId,
        qb.c.latest.calculationVersionId,
      );
      assert.notEqual(
        qa.c.latest.assessmentVersionRef,
        qb.c.latest.assessmentVersionRef,
      );
      assert.deepEqual(qa.c.inquiry, qb.c.inquiry);
      // Ordinary route/ACL existence proof, never execute a retired costing writer.
      error(
        await manager.web.request('GET', route + '/' + qa.c.latest.id),
        404,
      );
      const role = await queryOne(
        nativeRuntime,
        "SELECT NOT has_table_privilege(current_user,'m5dev.calculation_version','INSERT') AND NOT has_column_privilege(current_user,'m5dev.costing_root','version','UPDATE') AS old_write_revoked",
      );
      assert.equal(role.old_write_revoked, true);
      assert.equal((await qState()).qPackage, 0);
      assert.equal((await qState()).qRevision, 0);
      assert(qe && earlierSourceCutoff);
      const expiring = qe,
        cutoff = earlierSourceCutoff;
      const d = await createQ(expiring);
      const stored = await qVerifyDraft(
        d,
        expiring,
        qBody(expiring),
        await qDetail(d),
      );
      assert.equal(stored.input.intent.expiresAt, farExpiry);
      const sourceRef = expiring.c.x.f.a02Offers[0].revisionRef;
      const sourceBefore = await queryOne(
        owner,
        'SELECT to_jsonb(o) row FROM m5dev.fixture_a02_offer_revision o WHERE revision_ref=$1',
        [sourceRef],
      );
      const remaining = async () =>
        Number(
          (
            await queryOne(
              owner,
              'SELECT extract(epoch FROM ($1::timestamptz-clock_timestamp()))*1000 ms',
              [cutoff],
            )
          ).ms,
        );
      // Do not hold a lock while waiting for the ordinary fixture's finite
      // validity. Start the request with ~7 seconds of native validity left.
      const maxWait = Date.now() + 90_000;
      while ((await remaining()) > 7000 && Date.now() < maxWait)
        await sleep(100);
      assert(
        (await remaining()) > 5000,
        'Earlier source fixture not live at request',
      );
      assert.equal(
        (
          await queryOne(
            owner,
            'SELECT cutoff_at=expires_at AND expires_at=$2::timestamptz AS matched FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1',
            [sourceRef, cutoff],
          )
        ).matched,
        true,
      );
      const held = await connect(
        fixtureUri,
        'qqa-ordinary-earlier-source-later-display',
      );
      let pending: Promise<Http> | undefined;
      const before = await qState(),
        pointer = await rootQNative(d);
      try {
        await qInstaller.assertA04FixtureTarget(held, qReceipt);
        await held.query('BEGIN');
        const pid = Number(
          (await queryOne(held, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await held.query(
          'SELECT id FROM m5dev.fixture_q_display_version WHERE id=$1 FOR UPDATE',
          [expiring.display.versionRef],
        );
        assert((await remaining()) > 0);
        pending = approveQ(d);
        let blocked = false;
        const pollUntil = Date.now() + 4000;
        while (Date.now() < pollUntil) {
          if (
            (
              await owner.query(
                'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))',
                [pid],
              )
            ).rows.length
          ) {
            blocked = true;
            break;
          }
          await sleep(20);
        }
        assert(blocked, 'Actual later display blocking witness missing');
        assert(
          (await remaining()) > 0,
          'Earlier source expired before actual wait',
        );
        seen.raceWitnesses++;
        const deadline = Date.now() + 8000;
        while ((await remaining()) > 0 && Date.now() < deadline)
          await sleep(20);
        assert((await remaining()) <= 0);
        await held.query('COMMIT');
        error(await pending, 409);
        pending = undefined;
      } finally {
        await held.query('ROLLBACK').catch(() => undefined);
        await closeClient(held);
        if (pending) await pending.catch(() => undefined);
      }
      assert.deepEqual(await qState(), before);
      assert.deepEqual(await rootQNative(d), pointer);
      assert.equal((await qDetail(d)).status, 'DRAFT');
      assert.deepEqual(
        await queryOne(
          owner,
          'SELECT to_jsonb(o) row FROM m5dev.fixture_a02_offer_revision o WHERE revision_ref=$1',
          [sourceRef],
        ),
        sourceBefore,
      );
      await assertCostUnchanged(expiring);
      seen.qEarlierSourceExpiryWitnesses++;
      sealCase('legacy_a01_p_c_l_m_history_and_quote_only_profile');
    });
    it('exact private LINE draft, MIXED successor, separate approval and cross-action idempotency; safe projection and immutable economics', async () => {
      const key = randomUUID(),
        body = qBody(qa),
        first = checkQ(
          await manager.web.write(
            qroute,
            body,
            Number(qa.c.inquiry.version),
            key,
          ),
          201,
          1,
          'DRAFT',
        ),
        initial = await qDetail(first),
        initialStored = await qVerifyDraft(first, qa, body, initial);
      assert.equal(initial.inquiryId, qa.c.x.f.inquiryId);
      assert.equal(initial.currentDraftNo, 1);
      assert.equal(initial.status, 'DRAFT');
      assert.equal(initial.latestApprovedRevisionId, null);
      assert(initial.projection.sections.every((s) => s.mode === 'DETAIL'));
      assert.deepEqual(
        initial.projection.totals,
        moneyExpected('3850', '312', '4162'),
      );
      await qVerifyAudit(first, qa, 'm5.quote.created', 'QUOTE_DRAFT_CREATED');
      await assertCostUnchanged(qa);
      await qNoMutation(async () => {
        assert.deepEqual(
          checkQ(
            await manager.web.write(
              qroute,
              body,
              Number(qa.c.inquiry.version),
              key,
            ),
            201,
            1,
            'DRAFT',
          ),
          first,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, reason: 'Another fictional reason' },
            Number(qa.c.inquiry.version),
            key,
          ),
          409,
          'IDEMPOTENCY_KEY_REUSED',
        );
      }, first);
      const draftKey = randomUUID(),
        draftBody = successorQ(qa, first, { presentation: 'MIXED' }),
        draft = checkQ(
          await manager.web.write(
            qpath(first) + '/draft-versions',
            draftBody,
            first.version,
            draftKey,
          ),
          201,
          2,
          'DRAFT',
        ),
        mixed = await qDetail(draft),
        draftStored = await qVerifyDraft(draft, qa, draftBody, mixed);
      assert.equal(draft.id, first.id);
      assert.notEqual(draft.draftVersionId, first.draftVersionId);
      assert.equal(mixed.currentDraftNo, 2);
      assert.deepEqual(
        mixed.projection.sections.map((s) => s.mode),
        ['DETAIL', 'SUMMARY'],
      );
      assert(!Object.hasOwn(mixed.projection.sections[1]!, 'lines'));
      assert.deepEqual(
        await queryOne(
          owner,
          'SELECT to_jsonb(d) row FROM m5dev.q_draft_version d WHERE id=$1',
          [first.draftVersionId],
        ),
        { row: initialStored.stored.row },
      );
      await qVerifyAudit(
        draft,
        qa,
        'm5.quote.draft.saved',
        'QUOTE_DRAFT_SAVED',
      );
      await qNoMutation(async () => {
        error(
          await approveQ(draft, manager, draftKey),
          409,
          'IDEMPOTENCY_KEY_REUSED',
        );
        assert.deepEqual(
          checkQ(
            await manager.web.write(
              qpath(first) + '/draft-versions',
              draftBody,
              first.version,
              draftKey,
            ),
            201,
            2,
            'DRAFT',
          ),
          draft,
        );
      }, draft);
      const approvalKey = randomUUID(),
        approved = checkQ(
          await approveQ(draft, manager, approvalKey),
          200,
          3,
          'APPROVED_PRIVATE',
        ),
        detail = await qDetail(approved),
        revision = await qRevision(approved);
      assert.equal(approved.id, draft.id);
      assert.equal(approved.draftVersionId, draft.draftVersionId);
      assert.equal(detail.latestApprovedRevisionId, approved.revisionId);
      assert.equal(detail.currentDraftNo, 2);
      assert.equal(detail.status, 'APPROVED_PRIVATE');
      assert.equal(revision.revisionNo, 1);
      assert.equal(revision.predecessorRevisionId, null);
      assert.deepEqual(detail.projection, revision.projection);
      assert.notEqual(detail.projection.quoteRef, mixed.projection.quoteRef);
      const revisionStored = await qVerifyRevision(
        approved,
        qa,
        draftStored,
        revision,
      );
      await qVerifyAudit(
        approved,
        qa,
        'm5.quote.approved',
        'QUOTE_PRIVATE_APPROVED',
        { revisionId: approved.revisionId },
      );
      await assertCostUnchanged(qa);
      await qNoMutation(async () => {
        assert.deepEqual(
          checkQ(
            await approveQ(draft, manager, approvalKey),
            200,
            3,
            'APPROVED_PRIVATE',
          ),
          approved,
        );
        assert.deepEqual(
          checkQ(await approveQ(approved, manager), 200, 3, 'APPROVED_PRIVATE'),
          approved,
        );
        error(
          await manager.web.write(
            qpath(approved) + '/draft-versions',
            successorQ(qa, approved),
            approved.version,
          ),
          409,
        );
      }, approved);
      mainQuote = {
        first,
        draft,
        approved,
        approvalKey,
        key,
        body,
        draftBody,
        draftKey,
        revision,
        draftStored,
        revisionStored,
      };
      sealCase(
        'private_draft_successor_approval_projection_cross_action_replay',
      );
    });
    it('independent quote permissions and precise present scope, no source read needed for safe readers, no unknown/stale or arbitrary input writes', async () => {
      const m = mainQuote,
        body = qBody(qa),
        header = qHeader(Number(qa.c.inquiry.version));
      await qNoMutation(async () => {
        error(
          await manager.web.request('GET', qpath(m.approved)),
          403,
          'FORBIDDEN',
        );
        error(
          await qReader.web.request(
            'GET',
            qRevisionPath(m.approved, m.approved.revisionId!),
          ),
          403,
          'FORBIDDEN',
        );
        error(
          await qHistoryReader.web.request('GET', qpath(m.approved)),
          403,
          'FORBIDDEN',
        );
        error(
          await qNoScope.web.request('GET', qpath(m.approved)),
          404,
          'NOT_FOUND',
        );
        error(
          await qNoScope.web.request(
            'GET',
            qRevisionPath(m.approved, m.approved.revisionId!),
          ),
          404,
          'NOT_FOUND',
        );
        assert.deepEqual(await qRevision(m.approved), m.revision);
        const list = ok(
          await qReader.web.request(
            'GET',
            qroute + '?inquiryId=' + qa.c.x.f.inquiryId + '&limit=1',
          ),
          200,
        );
        eqKeys(list.body, ['data', 'meta']);
        eqKeys(list.body.meta, ['requestId', 'nextCursor']);
        const rows = data<QMeta[]>(list);
        assert.equal(rows.length, 1);
        eqKeys(rows[0], [
          'id',
          'inquiryId',
          'version',
          'draftVersionId',
          'status',
          'latestApprovedRevisionId',
          'currentDraftNo',
        ]);
        assert.equal(rows[0]!.id, m.approved.id);
        error(
          await qReader.web.write(qroute, body, Number(qa.c.inquiry.version)),
          403,
          'FORBIDDEN',
        );
        error(
          await finance.web.write(qroute, body, Number(qa.c.inquiry.version)),
          403,
          'FORBIDDEN',
        );
        error(
          await qNoSources.web.write(
            qroute,
            body,
            Number(qa.c.inquiry.version),
          ),
          403,
          'FORBIDDEN',
        );
        error(
          await qOther.web.write(qroute, body, Number(qa.c.inquiry.version)),
          403,
        );
        error(
          await manager.web.request('POST', qroute, {
            body,
            headers: header,
            csrf: null,
            cookie: null,
          }),
          401,
        );
        error(
          await manager.web.request('POST', qroute, {
            body,
            headers: header,
            csrf: null,
          }),
          403,
        );
        error(
          await manager.web.request('POST', qroute, {
            body,
            headers: header,
            origin: 'http://127.0.0.1:3999',
          }),
          403,
        );
        error(
          await manager.web.write(
            qroute,
            body,
            Number(qa.c.inquiry.version) + 1,
          ),
          409,
          'VERSION_CONFLICT',
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, costingVersion: body.costingVersion + 1 },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, assessmentVersionRef: randomUUID() },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            qBody(qa, { previous: qa.c.superseded! }),
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, sellerQuoteProfileVersionRef: qb.seller.versionRef },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, technicalWitnessVersionRef: randomUUID() },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, terms: { ...body.terms, evidenceRef: randomUUID() } },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, parts: [body.parts[0]!] },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, totalMinor: '999' },
            Number(qa.c.inquiry.version),
          ),
          400,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, managerRef: manager.id },
            Number(qa.c.inquiry.version),
          ),
          400,
        );
        error(
          await manager.web.write(
            qroute,
            { ...body, expiresAt: recordedAt },
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            qBody(qi),
            Number(qi.c.inquiry.version),
          ),
          409,
        );
        error(
          await manager.web.write(
            qroute,
            qBody(qu),
            Number(qu.c.inquiry.version),
          ),
          409,
        );
      }, m.approved);
      const onlyKey = randomUUID();
      const only = await createQ(qd, {}, managerWithRight, onlyKey);
      await qVerifyDraft(only, qd, qBody(qd), await qDetail(only));
      await qNoMutation(async () => {
        error(await approveQ(only, managerWithRight), 403, 'FORBIDDEN');
        error(await approveQ(only, manager), 403);
      }, only);
      const replay = () =>
        managerWithRight.web.write(
          qroute,
          qBody(qd),
          Number(qd.c.inquiry.version),
          onlyKey,
        );
      const oldHistory = await qHistorical(only);
      let removed = false;
      try {
        await qNoMutation(
          async () =>
            error(
              await qAfterGuardChange(
                managerWithRight,
                qroute,
                replay,
                async () => {
                  await removeQuoteGrant(
                    managerWithRight,
                    'quotes.drafts.write',
                  );
                  removed = true;
                },
              ),
              403,
              'FORBIDDEN',
            ),
          only,
        );
      } finally {
        if (removed)
          await grantQuote(managerWithRight, ['quotes.drafts.write']);
      }
      await qNoMutation(
        async () =>
          assert.deepEqual(checkQ(await replay(), 201, 1, 'DRAFT'), only),
        only,
      );
      seen.qAuthorizationChangeWitnesses++;
      let managerChanged = false;
      try {
        await qNoMutation(
          async () =>
            error(
              await qAfterGuardChange(
                managerWithRight,
                qroute,
                replay,
                async () => {
                  await fixtureAssign(
                    qd,
                    'manager',
                    managerWithRight.id,
                    qOther.id,
                  );
                  managerChanged = true;
                },
              ),
              403,
              'FORBIDDEN',
            ),
          only,
        );
        assert.deepEqual(await inquiryNative(qd.c.x.f.inquiryId), {
          ...qd.c.inquiry,
          manager_id: qOther.id,
        });
      } finally {
        if (managerChanged)
          await fixtureAssign(qd, 'manager', qOther.id, managerWithRight.id);
      }
      await qNoMutation(
        async () =>
          assert.deepEqual(checkQ(await replay(), 201, 1, 'DRAFT'), only),
        only,
      );
      seen.qAuthorizationChangeWitnesses++;
      // This separate fixture manager gained the specific approval grant but
      // the original signed technical witness must still match current engineer.
      await grantQuote(managerWithRight, ['quotes.approve']);
      let engineerChanged = false;
      try {
        await qNoMutation(
          async () =>
            error(
              await qAfterGuardChange(
                managerWithRight,
                qpath(only) + '/approve',
                () => approveQ(only, managerWithRight),
                async () => {
                  await fixtureAssign(qd, 'engineer', engineer.id, qOther.id);
                  engineerChanged = true;
                },
              ),
              409,
            ),
          only,
        );
        assert.deepEqual(await inquiryNative(qd.c.x.f.inquiryId), {
          ...qd.c.inquiry,
          engineer_id: qOther.id,
        });
        // Exact authorized historical replay is not a new business approval.
        await qNoMutation(
          async () =>
            assert.deepEqual(checkQ(await replay(), 201, 1, 'DRAFT'), only),
          only,
        );
      } finally {
        if (engineerChanged)
          await fixtureAssign(qd, 'engineer', qOther.id, engineer.id);
        await removeQuoteGrant(managerWithRight, 'quotes.approve');
      }
      seen.qAuthorizationChangeWitnesses++;
      assert.deepEqual(await qHistorical(only), oldHistory);
      await assertCostUnchanged(qd);
      sealCase('closed_quote_role_scope_and_stale_or_incomplete_sources');
    });
    it('same inquiry distinct seller and costing roots, explicit predecessor revision, immutable earlier approved bytes after retirement', async () => {
      const m = mainQuote,
        prior = await qHistorical(m.approved);
      const nextBody = {
        ...successorQ(qb, m.approved, {
          presentation: 'SUMMARY',
          onePart: true,
        }),
        predecessorRevisionRef: m.approved.revisionId,
      };
      await qNoMutation(async () => {
        error(
          await manager.web.write(
            qpath(m.approved) + '/new-revision',
            { ...nextBody, predecessorRevisionRef: randomUUID() },
            m.approved.version,
          ),
          409,
        );
        error(
          await manager.web.write(
            qpath(m.approved) + '/new-revision',
            { ...nextBody, parentDraftVersionRef: m.first.draftVersionId },
            m.approved.version,
          ),
          409,
        );
      }, m.approved);
      const key = randomUUID(),
        next = checkQ(
          await manager.web.write(
            qpath(m.approved) + '/new-revision',
            nextBody,
            m.approved.version,
            key,
          ),
          201,
          4,
          'DRAFT',
        ),
        newDetail = await qDetail(next),
        stored = await qVerifyDraft(next, qb, nextBody, newDetail);
      assert.equal(next.id, m.approved.id);
      assert.equal(newDetail.inquiryId, qa.c.x.f.inquiryId);
      assert.equal(newDetail.currentDraftNo, 3);
      assert.equal(newDetail.latestApprovedRevisionId, m.approved.revisionId);
      assert.equal(stored.input.predecessorRevisionRef, m.approved.revisionId);
      assert.equal(stored.input.parentDraftRef, m.approved.draftVersionId);
      assert(
        newDetail.projection.sections.every(
          (s) => s.mode === 'SUMMARY' && !Object.hasOwn(s, 'lines'),
        ),
      );
      assert.deepEqual(
        newDetail.projection.totals,
        moneyExpected('8200', '1300', '9500'),
      );
      await qVerifyAudit(
        next,
        qb,
        'm5.quote.revision.draft.created',
        'QUOTE_REVISION_DRAFT_CREATED',
        { predecessorRevisionId: m.approved.revisionId },
      );
      await qNoMutation(async () => {
        error(
          await manager.web.write(
            qpath(next) + '/new-revision',
            { ...nextBody, parentDraftVersionRef: next.draftVersionId },
            next.version,
          ),
          409,
        );
        assert.deepEqual(
          checkQ(
            await manager.web.write(
              qpath(m.approved) + '/new-revision',
              nextBody,
              m.approved.version,
              key,
            ),
            201,
            4,
            'DRAFT',
          ),
          next,
        );
      }, next);
      const approved = checkQ(await approveQ(next), 200, 5, 'APPROVED_PRIVATE'),
        rev = await qRevision(approved);
      assert.equal(rev.revisionNo, 2);
      assert.equal(rev.predecessorRevisionId, m.approved.revisionId);
      assert.notEqual(
        rev.projection.seller.name,
        m.revision.projection.seller.name,
      );
      assert.notDeepEqual(rev.projection.totals, m.revision.projection.totals);
      await qVerifyRevision(approved, qb, stored, rev);
      await qVerifyAudit(
        approved,
        qb,
        'm5.quote.approved',
        'QUOTE_PRIVATE_APPROVED',
        { revisionId: approved.revisionId },
      );
      assert.deepEqual(await qRevision(m.approved), m.revision);
      assert.deepEqual(
        await queryOne(
          owner,
          'SELECT to_jsonb(r) row FROM m5dev.q_revision r WHERE id=$1',
          [m.approved.revisionId],
        ),
        { row: m.revisionStored.row },
      );
      assert.deepEqual(
        await queryOne(
          owner,
          'SELECT to_jsonb(d) row FROM m5dev.q_draft_version d WHERE id=$1',
          [m.draft.draftVersionId],
        ),
        { row: m.draftStored.stored.row },
      );
      const nextHistory = await qHistorical(approved);
      assert.deepEqual(
        (nextHistory.revisions as Obj[]).slice(0, 1),
        prior.revisions,
      );
      await assertCostUnchanged(qa);
      await assertCostUnchanged(qb);
      // Fixture owner retires an old synthetic selected offer, never rewrites immutable price or inquiry status.
      await fixture.query(
        'UPDATE m5dev.fixture_a02_offer_revision SET is_current=false WHERE revision_ref=$1',
        [qa.c.x.f.a02Offers[0].revisionRef],
      );
      const stale = await qHistorical(approved);
      assert.deepEqual(stale, nextHistory);
      assert.deepEqual(await qRevision(m.approved), m.revision);
      await qNoMutation(async () => {
        error(
          await manager.web.write(
            qroute,
            qBody(qa),
            Number(qa.c.inquiry.version),
          ),
          409,
        );
        assert.deepEqual(
          checkQ(
            await manager.web.write(
              qroute,
              m.body,
              Number(qa.c.inquiry.version),
              m.key,
            ),
            201,
            1,
            'DRAFT',
          ),
          m.first,
        );
        assert.deepEqual(
          checkQ(
            await approveQ(m.draft, manager, m.approvalKey),
            200,
            3,
            'APPROVED_PRIVATE',
          ),
          m.approved,
        );
      }, approved);
      await assertCostUnchanged(qa);
      await assertCostUnchanged(qb);
      finalQuote = { approved, revision: rev, history: nextHistory };
      sealCase(
        'explicit_seller_switch_predecessor_and_immutable_retired_history',
      );
    });
    it('standard quote OCC, concurrent approval once, ordinary late quote revision/audit rollback and exact retry', async () => {
      const a = await createQ(qb),
        before = await qState(),
        one = successorQ(qb, a, { presentation: 'MIXED' }),
        two = successorQ(qb, a, { presentation: 'SUMMARY' }),
        responses = await Promise.all([
          manager.web.write(qpath(a) + '/draft-versions', one, a.version),
          manager.web.write(qpath(a) + '/draft-versions', two, a.version),
        ]);
      assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
      const winner = checkQ(
        responses.find((r) => r.status === 201)!,
        201,
        2,
        'DRAFT',
      );
      ok(
        responses.find((r) => r.status === 409)!,
        409,
      );
      seen.raceWitnesses++;
      const after = await qState();
      assert.equal(after.qDraft, before.qDraft! + 1);
      assert.equal(after.qCommands, before.qCommands! + 1);
      assert.equal(after.qAudit, before.qAudit! + 1);
      const winnerBody =
        (await qDetail(winner)).projection.presentation === 'MIXED' ? one : two;
      const winnerStored = await qVerifyDraft(
        winner,
        qb,
        winnerBody,
        await qDetail(winner),
      );
      const ac = await qState(),
        approvals = await Promise.all([approveQ(winner), approveQ(winner)]);
      assert.deepEqual(approvals.map((r) => r.status).sort(), [200, 409]);
      const approved = checkQ(
        approvals.find((r) => r.status === 200)!,
        200,
        3,
        'APPROVED_PRIVATE',
      );
      ok(
        approvals.find((r) => r.status === 409)!,
        409,
      );
      seen.raceWitnesses++;
      const ae = await qState();
      assert.equal(ae.qRevision, ac.qRevision! + 1);
      assert.equal(ae.qCommands, ac.qCommands! + 1);
      assert.equal(ae.qAudit, ac.qAudit! + 1);
      await qVerifyRevision(
        approved,
        qb,
        winnerStored,
        await qRevision(approved),
      );
      for (const table of ['q_revision', 'audit_event'] as const) {
        const d = await createQ(qb),
          stored = await qVerifyDraft(d, qb, qBody(qb), await qDetail(d)),
          key = randomUUID();
        await proveOwner(owner);
        assert.match(d.id, uuid);
        const target =
            table === 'audit_event' ? 'public.audit_event' : 'm5dev.q_revision',
          condition =
            table === 'audit_event'
              ? `NEW.action='m5.quote.approved' AND NEW.outcome='SUCCESS' AND NEW.entity_id::text='${d.id}'`
              : `NEW.package_id::text='${d.id}'`;
        await owner.query(
          `CREATE FUNCTION m5dev.qa_q_ordinary_late_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN IF ${condition} THEN RAISE EXCEPTION 'A04_QA_ORDINARY_LATE_FAILURE'; END IF; RETURN NEW; END$$; CREATE TRIGGER qa_q_ordinary_late_failure BEFORE INSERT ON ${target} FOR EACH ROW EXECUTE FUNCTION m5dev.qa_q_ordinary_late_failure()`,
        );
        try {
          await qNoMutation(
            async () =>
              error(
                await approveQ(d, manager, key),
                503,
                table === 'audit_event'
                  ? 'AUDIT_UNAVAILABLE'
                  : 'DEPENDENCY_UNAVAILABLE',
              ),
            d,
          );
        } finally {
          await proveOwner(owner);
          await owner.query(
            `DROP TRIGGER qa_q_ordinary_late_failure ON ${target}; DROP FUNCTION m5dev.qa_q_ordinary_late_failure()`,
          );
        }
        const retry = checkQ(
          await approveQ(d, manager, key),
          200,
          2,
          'APPROVED_PRIVATE',
        );
        await qVerifyRevision(retry, qb, stored, await qRevision(retry));
        await qNoMutation(
          async () =>
            assert.deepEqual(
              checkQ(
                await approveQ(d, manager, key),
                200,
                2,
                'APPROVED_PRIVATE',
              ),
              retry,
            ),
          retry,
        );
        seen.qLateFailureWitnesses++;
      }
      await assertCostUnchanged(qb);
      sealCase('quote_occ_one_approval_late_rollback_and_retry');
    });
    it('ordinary explicit quote expiry while later fixture row held and restart preserve approved history and inquiry status', async () => {
      const stamp = String(
          (
            await queryOne(
              fixture,
              `SELECT to_char((clock_timestamp()+interval '7 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp`,
            )
          ).stamp,
        ),
        d = await createQ(qb, { expiresAt: stamp }),
        before = await qState(),
        pointer = await rootQNative(d),
        held = await connect(fixtureUri, 'qqa-ordinary-later-display-lock');
      let pending: Promise<Http> | undefined;
      try {
        await qInstaller.assertA04FixtureTarget(held, qReceipt);
        await held.query('BEGIN');
        const pid = Number(
          (await queryOne(held, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await held.query(
          'SELECT id FROM m5dev.fixture_q_display_version WHERE id=$1 FOR UPDATE',
          [qb.display.versionRef],
        );
        const live = async () =>
          (
            await queryOne(
              held,
              'SELECT clock_timestamp()<$1::timestamptz AS live',
              [stamp],
            )
          ).live === true;
        assert.equal(await live(), true);
        pending = approveQ(d);
        let blocked = false;
        const until = Date.now() + 4000;
        while (Date.now() < until) {
          if (
            (
              await owner.query(
                'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))',
                [pid],
              )
            ).rows.length
          ) {
            blocked = true;
            break;
          }
          await sleep(20);
        }
        assert(blocked, 'Actual later Q display row blocking witness missing');
        seen.raceWitnesses++;
        assert.equal(await live(), true);
        const deadline = Date.now() + 8000;
        while ((await live()) && Date.now() < deadline) await sleep(20);
        assert.equal(await live(), false);
        await held.query('COMMIT');
        error(await pending, 409);
        pending = undefined;
      } finally {
        await held.query('ROLLBACK').catch(() => undefined);
        await closeClient(held);
        if (pending) await pending.catch(() => undefined);
      }
      assert.deepEqual(await qState(), before);
      assert.deepEqual(await rootQNative(d), pointer);
      assert.equal((await qDetail(d)).status, 'DRAFT');
      seen.qExpiryWitnesses++;
      const x = finalQuote;
      assert(x);
      const beforeRestart = await qState();
      await closeApp();
      await startApp();
      assert.deepEqual(await qRevision(x.approved), x.revision);
      assert.deepEqual(await qRevision(mainQuote.approved), mainQuote.revision);
      assert.deepEqual(await qHistorical(x.approved), x.history);
      const detail = await qDetail(x.approved);
      assert.equal(detail.status, 'APPROVED_PRIVATE');
      assert.deepEqual(detail.projection, x.revision.projection);
      for (const f of [qa, qb, qi, qu, qd]) await assertCostUnchanged(f);
      assert(qe);
      await assertCostUnchanged(qe);
      assert.deepEqual(await historicalL(oldL.ack), oldL.history);
      assert.deepEqual(await historicalC(oldC.calc), oldC.history);
      assert.deepEqual(await historicalP(oldP.calc), oldP.history);
      assert.deepEqual(
        await historicalA01(predecessor.fixture, predecessor.selected),
        predecessor.history,
      );
      assert.deepEqual(await qState(), beforeRestart);
      sealCase(
        'ordinary_quote_expiry_after_wait_and_restart_history_invariant',
      );
    });
  },
);
