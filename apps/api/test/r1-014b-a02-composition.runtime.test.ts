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
  cLateFailureWitnesses: 0,
  cPlanExpiryWitnesses: 0,
};
const nowISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const enabled = process.env.M5_A02_C_TEST_ENABLED === 'true';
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
let a02Receipt: A02Receipt;
type InstanceReceipt = Parameters<Factory['createM5DevelopmentApp']>[0];
type RedisProof = Parameters<Factory['createM5DevelopmentApp']>[1];
let receipt: InstanceReceipt,
  redisProof: RedisProof,
  ownerUri: string,
  fixtureUri: string;
let owner: Client, fixture: Client, nativeRuntime: Client;
let manager: Actor,
  viewer: Actor,
  engineer: Actor,
  limitedManager: Actor,
  other: Actor,
  legacyManager: Actor;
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
async function startApp(stage: 'a01' | 'a02' | 'a02-c' = 'a02-c') {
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
            : './m5-development/a02/c-native-app-child.ts',
        import.meta.url,
      ),
    ),
    [],
    {
      env: {
        ...env,
        M5_DEVELOPMENT_ISOLATED:
          stage === 'a01' ? 'a01-v1' : stage === 'a02' ? 'a02-v1' : 'a02-c-v1',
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
      stage === 'a01' ? receipt : stage === 'a02' ? a02Receipt : cReceipt,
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
const candidatesPath = (
  f: A02Fixture,
  a: Ack,
  occurrenceRef = f.occurrences[0],
) =>
  route +
  '/' +
  a.id +
  '/procurement-candidates?occurrenceRef=' +
  occurrenceRef +
  '&costBasisPolicyVersionRef=' +
  f.policyId;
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
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-c-v1')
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
    'SELECT version,current_draft_id::text draft,current_calculation_id::text calc FROM m5dev.costing_root WHERE id=$1',
    [a.id],
  );
}
async function noMutation(a: Ack, work: () => Promise<unknown>) {
  const before = await state(),
    rows = await rootNative(a);
  await work();
  assert.deepEqual(await rootNative(a), rows);
  assert.deepEqual(await state(), before);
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
  await cInstaller.assertA02CFixtureTarget(fixture, cReceipt);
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
const compositionCandidatesPath = (f: A02Fixture, a: Ack) =>
  route +
  '/' +
  a.id +
  '/composition-candidates?costBasisPolicyVersionRef=' +
  f.policyId;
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
async function setupC(
  options: { unknownCoverage?: boolean; unknownProcurement?: boolean } = {},
) {
  const f = await makeA02(),
    p = await seedCPlan(f, options),
    a = await createC(f),
    body = successorC(
      p,
      a,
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
  return { p, a, b, body, key };
}
async function state() {
  const rows = await owner.query(
    `SELECT 'roots' name,count(*)::int count FROM m5dev.costing_root UNION ALL SELECT 'drafts',count(*) FROM m5dev.draft_version UNION ALL SELECT 'cInputs',count(*) FROM m5dev.c_draft_input UNION ALL SELECT 'pReceipts',count(*) FROM m5dev.a02_choice_receipt UNION ALL SELECT 'pBindings',count(*) FROM m5dev.a02_choice_binding UNION ALL SELECT 'calc',count(*) FROM m5dev.calculation_version UNION ALL SELECT 'cResults',count(*) FROM m5dev.c_calculation_result UNION ALL SELECT 'cCosts',count(*) FROM m5dev.c_calculation_cost_result UNION ALL SELECT 'cRecipients',count(*) FROM m5dev.c_calculation_recipient_result UNION ALL SELECT 'cScopes',count(*) FROM m5dev.c_calculation_scope UNION ALL SELECT 'cCoverage',count(*) FROM m5dev.c_calculation_coverage UNION ALL SELECT 'cViews',count(*) FROM m5dev.c_calculation_view UNION ALL SELECT 'pLines',count(*) FROM m5dev.calculation_line UNION ALL SELECT 'pScopes',count(*) FROM m5dev.calculation_scope UNION ALL SELECT 'command',count(*) FROM m5dev.command_receipt UNION ALL SELECT 'calcCommand',count(*) FROM m5dev.calculation_command_receipt UNION ALL SELECT 'audit',count(*) FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated','m5.costing.composition.calculated') AND outcome='SUCCESS'`,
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
    `SELECT (SELECT to_jsonb(v)-'composition_profile' FROM m5dev.calculation_version v WHERE id=$1) calc,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.ordinal) FROM m5dev.calculation_line l WHERE calculation_id=$1) lines,(SELECT to_jsonb(s) FROM m5dev.calculation_scope s WHERE calculation_id=$1) scope,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.calculation_command_receipt c WHERE result_calculation_id=$1) commands,(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM m5dev.a02_choice_receipt r WHERE draft_id=$2) receipts,(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.occurrence_ref) FROM m5dev.a02_choice_binding b WHERE draft_id=$2) bindings,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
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
let lastC: { p: CPlan; ack: CalcAck; view: CCalculation };
const childFailed = /A01 Nest child (?:failed|exited|READY deadline)/;
const proofAbsent = async (stage: 'a01' | 'a02') => {
  await assert.rejects(startApp(stage), childFailed);
  await closeApp();
};

describe.skipIf(!enabled)(
  'A02-C owned native application composition and coverage (genuine A01 and P history)',
  () => {
    vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });
    beforeAll(async () => {
      assert.equal(process.env.APP_ENV, 'development');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a01-v1');
      assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
      assert.equal(process.env.M5_A02_RECEIPT_FILE, undefined);
      const proofFile = uri('M5_A02_C_RECEIPT_FILE');
      assert.equal(statSync(proofFile).mode & 0o777, 0o600);
      const proof = JSON.parse(readFileSync(proofFile, 'utf8'));
      ({ receipt, redisProof, ownerUri, fixtureUri } = proof);
      a02Receipt = { a01: receipt, a02Nonce: proof.a02Nonce };
      cReceipt = { a02: a02Receipt, cNonce: proof.cNonce };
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
      await startApp();
      console.log('A02_C_CHILD_READY_RESTRICTED');
      viewer = await actor(
        ['pricing.costings.read', 'inquiries.read_all'],
        'cqa-viewer',
      );
      other = await actor(allA02, 'cqa-unassigned');
      limitedManager = await actor(
        [
          'pricing.costings.read',
          'pricing.costings.write',
          'pricing.costings.calculate',
          'inquiries.read_assigned',
          'sellers.read',
        ],
        'cqa-limited',
      );
    });
    afterAll(async () => {
      try {
        await closeApp();
      } finally {
        for (const c of [...clients]) await closeClient(c).catch(() => {});
      }
      console.log(
        'A02_C_RUNTIME_RECEIPT ' +
          JSON.stringify({
            scope: 'OWNED_SYNTHETIC_COMPOSITION_ONLY',
            ...seen,
            cases,
          }),
      );
    });
    it('genuine A01 and P HTTP histories remain byte-identical across 04 upgrade and exact authorized historical replay', async () => {
      const p = predecessor;
      assert.deepEqual(await readFull(p.selected, legacyManager), p.breakdown);
      assert.deepEqual(await historicalA01(p.fixture, p.selected), p.history);
      const t = oldP;
      assert.deepEqual(await readFull(t.selected), t.breakdown);
      assert.deepEqual(await calculation(t.calc), t.view);
      assert.deepEqual(await historicalP(t.calc), t.history);
      const before = await state();
      assert.deepEqual(
        checkAck(
          await legacyManager.web.write(route, p.createInput, 1, p.createKey),
          1,
        ),
        p.first,
      );
      assert.deepEqual(
        checkAck(
          await legacyManager.web.write(
            successorPath(p.first.id),
            p.successorInput,
            1,
            p.successorKey,
          ),
          2,
        ),
        p.selected,
      );
      assert.deepEqual(
        checkAck(
          await manager.web.write(route, bodyA02(t.f), 1, t.createKey),
          1,
        ),
        t.first,
      );
      assert.deepEqual(
        checkAck(
          await manager.web.write(
            successorPath(t.first.id),
            successorA02(t.f, t.first, bothChoices(t.f)),
            1,
            t.saveKey,
          ),
          2,
        ),
        t.selected,
      );
      assert.deepEqual(
        checkCalc(
          await manager.web.write(
            calcPath(t.calc.id),
            { draftVersionRef: t.calc.draftVersionId },
            2,
            t.calcKey,
          ),
          3,
          t.calc.draftVersionId,
        ),
        t.calc,
      );
      error(await calculate(t.calc), 409);
      assert.deepEqual(await state(), before);
      sealCase('legacy_history_replay');
    });
    it('actual sealed plan adoption with every slot, fractional procurement + labor + delivery, exact C1/C2 result and immutable source receipt', async () => {
      const f = await makeA02(),
        p = await seedCPlan(f),
        alternate = await seedCPlan(f, { unknownCoverage: true }),
        a = await createC(f),
        menu = data<Obj[]>(
          ok(
            await manager.web.request('GET', compositionCandidatesPath(f, a)),
            200,
          ),
        );
      assert.equal(
        data<Obj[]>(
          ok(await manager.web.request('GET', candidatesPath(f, a)), 200),
        ).length,
        2,
      );
      assert.equal(menu.length, 2);
      assert.deepEqual(
        menu.map((x) => x.planVersionRef),
        [p.planId, alternate.planId].sort(),
      );
      const m = menu.find((x) => x.planVersionRef === p.planId)!;
      const otherCandidate = menu.find(
        (x) => x.planVersionRef === alternate.planId,
      )!;
      eqKeys(m, [
        'planVersionRef',
        'economicBasisVersionRef',
        'sellableBasisVersionRef',
        'planSnapshot',
      ]);
      eqKeys(otherCandidate, [
        'planVersionRef',
        'economicBasisVersionRef',
        'sellableBasisVersionRef',
        'planSnapshot',
      ]);
      assert.equal(
        otherCandidate.economicBasisVersionRef,
        alternate.economicBasisId,
      );
      assert.equal(
        otherCandidate.sellableBasisVersionRef,
        alternate.sellableBasisId,
      );
      assert.deepEqual(
        obj(otherCandidate.planSnapshot).template,
        alternate.template,
      );
      assert.equal(m.planVersionRef, p.planId);
      assert.equal(m.economicBasisVersionRef, p.economicBasisId);
      assert.equal(m.sellableBasisVersionRef, p.sellableBasisId);
      const plan = obj(m.planSnapshot);
      assert.deepEqual(plan.template, p.template);
      assert.deepEqual(plan.confirmationSlots, p.confirmationSlots);
      assert.equal(plan.templateDigest, p.templateDigest);
      assert.deepEqual(plan.economicBasis, p.economicBasis);
      assert.deepEqual(plan.sellableBasis, p.sellableBasis);
      const body = successorC(p, a),
        key = randomUUID(),
        b = checkAck(
          await manager.web.write(successorPath(a.id), body, a.version, key),
          2,
        );
      const breakdown = await readFull(b);
      const comp = obj((breakdown as unknown as Obj).composition);
      eqKeys(comp, [
        'kind',
        'reason',
        'planSnapshot',
        'confirmationReceipt',
        'inputDigest',
        'actorId',
        'createdAt',
      ]);
      assert.equal(comp.kind, 'SELECT_PLAN');
      assert.equal(comp.reason, p.decision.reason);
      assert.equal(comp.actorId, manager.id);
      assert.match(String(comp.createdAt), nowISO);
      assert.deepEqual(comp.planSnapshot, plan);
      const cr = obj(comp.confirmationReceipt);
      assert.match(String(cr.planAdoptionRef), uuid);
      assert.equal(
        (cr.confirmations as unknown[]).length,
        p.confirmationSlots.length,
      );
      assert.equal((cr.costVersions as unknown[]).length, p.costRefs.length);
      assert.equal(
        new Set((cr.confirmations as Obj[]).map((x) => x.receiptRef)).size,
        p.confirmationSlots.length,
      );
      const stored = await queryOne(
        owner,
        'SELECT kind,plan_id::text,plan_snapshot,confirmation_receipt,input_digest,input_snapshot,actor_id::text,m5dev.utc_text(created_at) AS created_at FROM m5dev.c_draft_input WHERE draft_id=$1',
        [b.draftVersionId],
      );
      assert.equal(stored.kind, 'SELECT_PLAN');
      assert.equal(stored.plan_id, p.planId);
      assert.deepEqual(stored.plan_snapshot, plan);
      assert.deepEqual(stored.confirmation_receipt, cr);
      assert.equal(stored.actor_id, manager.id);
      assert.equal(stored.actor_id, comp.actorId);
      assert.equal(stored.created_at, comp.createdAt);
      assert.equal(stored.input_digest, comp.inputDigest);
      const ack = checkCalc(await calculate(b), 3, b.draftVersionId),
        v = await calcC(ack);
      goldenC(v, p);
      await verifyCNative(ack, v, p);
      assert.deepEqual(v.input, stored.input_snapshot);
      assert.equal(v.result.coverage?.projections[0]?.kind, 'NON_ADDITIVE');
      assert.deepEqual(
        v.result.coverage?.projections[0]?.exactCost,
        v.result.scope.exactCost,
      );
      assert.deepEqual(
        v.result.coverage?.projections[1]?.exactCost,
        exactPair('11037', '440'),
      );
      assert.equal(
        (await root(ack)).currentCalculationVersionId,
        ack.calculationVersionId,
      );
      lastC = { p, ack, view: v };
      sealCase('exact_adopted_composition');
    });
    it('explicit UNKNOWN composition cannot calculate; explicit UNKNOWN coverage and unresolved procurement preserve honest partial results', async () => {
      const f = await makeA02(),
        p = await seedCPlan(f),
        a = await createC(f);
      await noMutation(a, async () => {
        error(await calculate(a), 409);
      });
      const b = checkAck(
        await manager.web.write(
          successorPath(a.id),
          successorC(
            p,
            a,
            bothChoices(f),
            unknownComposition('Deliberate not selected'),
          ),
          a.version,
        ),
        2,
      );
      await noMutation(b, async () => {
        error(await calculate(b), 409);
      });
      const u = await setupC({ unknownCoverage: true }),
        ua = checkCalc(await calculate(u.b), 3, u.b.draftVersionId),
        uv = await calcC(ua);
      assert.equal(uv.result.state, 'INCOMPLETE');
      assert.equal(uv.result.coverageState, 'UNKNOWN');
      assert.equal(uv.result.coverage, null);
      assert.equal(uv.result.scope.exactCost, null);
      assert.deepEqual(
        uv.result.costResult.scope.exactCost,
        exactPair('303277', '9240'),
      );
      await verifyCNative(ua, uv, u.p);
      const q = await setupC({ unknownProcurement: true }),
        qa = checkCalc(await calculate(q.b), 3, q.b.draftVersionId),
        qv = await calcC(qa);
      assert.equal(qv.result.state, 'INCOMPLETE');
      assert.equal(qv.result.coverageState, 'VALIDATED');
      assert.equal(qv.result.scope.exactCost, null);
      assert.deepEqual(qv.result.costResult.costLines[0]?.exactCost, null);
      assert.deepEqual(
        qv.result.costResult.recipientCosts.find(
          (x) => x.salesLineRef === q.p.lines[1],
        )?.exactCost,
        exactPair('325', '42'),
      );
      await verifyCNative(qa, qv, q.p);
      sealCase('explicit_unknown_composition_and_coverage');
    });
    it('ordinary closed request shape, explicit slots, assigned manager and scope; reduced views reveal no composition economics', async () => {
      const f = await makeA02(),
        p = await seedCPlan(f),
        a = await createC(f);
      const write = (d: unknown, actor: Actor = manager) =>
        actor.web.write(
          successorPath(a.id),
          successorC(p, a, bothChoices(f), d),
          a.version,
        );
      await noMutation(a, async () => {
        error(
          await new StaffAgent('anonymous').request(
            'GET',
            compositionCandidatesPath(f, a),
            { cookie: null },
          ),
          401,
        );
        error(
          await viewer.web.request('GET', compositionCandidatesPath(f, a)),
          403,
        );
        error(
          await other.web.write(
            successorPath(a.id),
            successorC(p, a),
            a.version,
          ),
          403,
        );
        error(
          await limitedManager.web.request(
            'GET',
            compositionCandidatesPath(f, a),
          ),
          403,
        );
        error(
          await manager.web.request('POST', successorPath(a.id), {
            body: successorC(p, a),
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
            csrf: null,
          }),
          403,
        );
        error(await write({ ...p.decision, amount: '1' }), 400);
        const missing = {
          ...p.decision,
          confirmations: p.confirmationSlots.slice(1),
        };
        const wrong = {
          ...p.decision,
          confirmations: p.confirmationSlots.map((x, i) =>
            i === 0 ? { ...x, evidenceRef: randomUUID() } : x,
          ),
        };
        error(
          await write({
            ...p.decision,
            confirmations: [...p.confirmationSlots, p.confirmationSlots[0]],
          }),
          400,
        );
        error(await write(missing), 409);
        error(await write(wrong), 409);
        error(
          await write({ ...p.decision, planVersionRef: randomUUID() }),
          409,
        );
      });
      const b = checkAck(await write(p.decision), 2),
        ack = checkCalc(await calculate(b), 3, b.draftVersionId),
        v = await calcC(ack);
      goldenC(v, p);
      const reduced = data<Obj>(
        ok(await viewer.web.request('GET', resultPath(ack)), 200),
      );
      assert.equal(reduced.projection, 'REDUCED');
      for (const k of [
        'input',
        'result',
        'inputDigest',
        'procurementProof',
        'planSnapshot',
        'createdBy',
      ])
        assert(!Object.hasOwn(reduced, k));
      const draft = data<Obj>(
        ok(
          await viewer.web.request(
            'GET',
            breakdownPath(b.id, b.draftVersionId),
          ),
          200,
        ),
      );
      assert.equal(draft.projection, 'REDUCED');
      for (const k of [
        'composition',
        'inputDigest',
        'sellerRef',
        'technicalBasisDigest',
      ])
        assert(!Object.hasOwn(draft, k));
      sealCase('rbac_and_closed_slots');
    });
    it('native concurrent root OCC, exact idempotent retry, current calculation pointer and stale plan rejection', async () => {
      const { p, b } = await setupC(),
        key1 = randomUUID(),
        key2 = randomUUID(),
        responses = await Promise.all([
          calculate(b, manager, key1),
          calculate(b, manager, key2),
        ]);
      assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
      seen.raceWitnesses++;
      const i = responses.findIndex((x) => x.status === 200);
      const ack = checkCalc(responses[i]!, 3, b.draftVersionId);
      error(responses[1 - i]!, 409);
      const key = i === 0 ? key1 : key2;
      const v = await calcC(ack);
      goldenC(v, p);
      const before = await state();
      assert.deepEqual(
        checkCalc(await calculate(b, manager, key), 3, b.draftVersionId),
        ack,
      );
      assert.deepEqual(await state(), before);
      const next = checkCalc(await calculate(ack), 4, b.draftVersionId);
      assert.notEqual(next.calculationVersionId, ack.calculationVersionId);
      assert.deepEqual((await calcC(next)).result, v.result);
      assert.deepEqual(await calcC(ack), v);
      await fixture.query(
        'UPDATE m5dev.fixture_c_plan_version SET is_current=false WHERE id=$1',
        [p.planId],
      );
      await noMutation(next, async () => {
        error(await calculate(next), 409);
      });
      assert.deepEqual(await calcC(ack), v);
      const unknownDraft = checkAck(
        await manager.web.write(
          successorPath(next.id),
          successorC(
            p,
            next,
            [unknown(p.f.occurrences[0]), unknown(p.f.occurrences[1])],
            unknownComposition('No current plan'),
          ),
          next.version,
        ),
        5,
      );
      assert.equal(
        (await root(unknownDraft)).currentCalculationVersionId,
        null,
      );
      assert.deepEqual(await calcC(ack), v);
      // Independently witness rollback of the newly persisted C result and the
      // composition SUCCESS audit. Both faults are narrowly scoped to this
      // freshly owned synthetic root; remove only our own temporary guard.
      const late = await setupC();
      let prior: Ack = late.b;
      for (const table of ['c_calculation_result', 'audit_event'] as const) {
        await proveOwner(owner);
        assert.match(prior.id, uuid);
        const target =
          table === 'audit_event'
            ? 'public.audit_event'
            : 'm5dev.c_calculation_result';
        const condition =
          table === 'audit_event'
            ? `NEW.action='m5.costing.composition.calculated' AND NEW.outcome='SUCCESS' AND NEW.entity_id::text='${prior.id}'`
            : `NEW.costing_id::text='${prior.id}'`;
        await owner.query(
          `CREATE FUNCTION m5dev.qa_c_ordinary_late_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN IF ${condition} THEN RAISE EXCEPTION 'A02_C_QA_ORDINARY_LATE_FAILURE'; END IF; RETURN NEW; END$$; CREATE TRIGGER qa_c_ordinary_late_failure BEFORE INSERT ON ${target} FOR EACH ROW EXECUTE FUNCTION m5dev.qa_c_ordinary_late_failure()`,
        );
        const retryKey = randomUUID();
        try {
          await noMutation(prior, async () => {
            error(
              await calculate(prior, manager, retryKey),
              503,
              table === 'audit_event'
                ? 'AUDIT_UNAVAILABLE'
                : 'DEPENDENCY_UNAVAILABLE',
            );
          });
        } finally {
          await proveOwner(owner);
          await owner.query(
            `DROP TRIGGER qa_c_ordinary_late_failure ON ${target}; DROP FUNCTION m5dev.qa_c_ordinary_late_failure()`,
          );
        }
        const retry = checkCalc(
          await calculate(prior, manager, retryKey),
          prior.version + 1,
          prior.draftVersionId,
        );
        const result = await calcC(retry);
        goldenC(result, late.p);
        await verifyCNative(retry, result, late.p);
        const retryCounts = await state();
        assert.deepEqual(
          checkCalc(
            await calculate(prior, manager, retryKey),
            retry.version,
            retry.draftVersionId,
          ),
          retry,
        );
        assert.deepEqual(await state(), retryCounts);
        prior = retry;
        seen.cLateFailureWitnesses++;
      }
      // Actual immutable plan validity crossing: lock the exact sealed plan
      // while it is still live, observe the native waiting HTTP transaction,
      // wait for PostgreSQL own clock to reach its existing cutoff, then release.
      // No source timestamp update or artificial server clock is performed.
      const expF = await makeA02();
      const expiry = String(
        (
          await queryOne(
            fixture,
            `SELECT to_char((clock_timestamp()+interval '5 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp`,
          )
        ).stamp,
      );
      assert.match(expiry, nowISO);
      const expP = await seedCPlan(expF, { validUntil: expiry });
      const expRoot = await createC(expF);
      const expDraft = checkAck(
        await manager.web.write(
          successorPath(expRoot.id),
          successorC(expP, expRoot),
          expRoot.version,
        ),
        2,
      );
      const expState = await state(),
        expPointer = await rootNative(expDraft);
      const held = await connect(fixtureUri, 'cqa-ordinary-plan-validity-hold');
      let pending: Promise<Http> | undefined;
      try {
        await cInstaller.assertA02CFixtureTarget(held, cReceipt);
        await held.query('BEGIN');
        const pid = Number(
          (await queryOne(held, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await held.query(
          'SELECT id FROM m5dev.fixture_c_plan_version WHERE id=$1 FOR UPDATE',
          [expP.planId],
        );
        const live = async () =>
          (
            await queryOne(
              held,
              'SELECT clock_timestamp()<valid_until AS live FROM m5dev.fixture_c_plan_version WHERE id=$1',
              [expP.planId],
            )
          ).live === true;
        assert.equal(await live(), true);
        pending = calculate(expDraft);
        const until = Date.now() + 4000;
        let blocked = false;
        while (Date.now() < until) {
          const r = await owner.query(
            'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))',
            [pid],
          );
          if (r.rows.length) {
            blocked = true;
            break;
          }
          await sleep(20);
        }
        assert(blocked, 'Actual PostgreSQL plan row blocking witness missing');
        seen.raceWitnesses++;
        assert.equal(await live(), true);
        const clockDeadline = Date.now() + 6500;
        while ((await live()) && Date.now() < clockDeadline) await sleep(20);
        assert.equal(await live(), false);
        await held.query('COMMIT');
        error(await pending, 409, 'VERSION_CONFLICT');
        pending = undefined;
      } finally {
        await held.query('ROLLBACK').catch(() => undefined);
        await closeClient(held);
        if (pending) await pending.catch(() => undefined);
      }
      assert.deepEqual(await state(), expState);
      assert.deepEqual(await rootNative(expDraft), expPointer);
      seen.cPlanExpiryWitnesses++;
      sealCase('occ_replay_stale_pointer');
    });
    it('normal process restart retains exact stored immutable history plus old authenticated session and reduced projection', async () => {
      const old = lastC;
      assert(old);
      const before = await state();
      await closeApp();
      await startApp();
      assert.deepEqual(await calcC(old.ack), old.view);
      await verifyCNative(old.ack, old.view, old.p);
      assert.deepEqual(await historicalP(oldP.calc), oldP.history);
      assert.deepEqual(await calculation(oldP.calc), oldP.view);
      assert.deepEqual(
        await historicalA01(predecessor.fixture, predecessor.selected),
        predecessor.history,
      );
      assert.deepEqual(
        await readFull(predecessor.selected, legacyManager),
        predecessor.breakdown,
      );
      assert.deepEqual(await state(), before);
      assert.equal(
        (await root(old.ack)).currentCalculationVersionId,
        old.ack.calculationVersionId,
      );
      sealCase('restart_immutable_history');
    });
  },
);
