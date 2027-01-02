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
  lLateFailureWitnesses: 0,
  lSourceExpiryWitnesses: 0,
};
const nowISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const enabled = process.env.M5_A02_L_TEST_ENABLED === 'true';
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
async function startApp(stage: 'a01' | 'a02' | 'a02-c' | 'a02-l' = 'a02-l') {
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
              : './m5-development/a02/l-native-app-child.ts',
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
                : 'a02-l-v1',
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
            : lReceipt,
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
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-l-v1')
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
  if (process.env.M5_DEVELOPMENT_ISOLATED === 'a02-l-v1')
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
    `SELECT 'roots' name,count(*)::int count FROM m5dev.costing_root UNION ALL SELECT 'drafts',count(*) FROM m5dev.draft_version UNION ALL SELECT 'cInputs',count(*) FROM m5dev.c_draft_input UNION ALL SELECT 'pReceipts',count(*) FROM m5dev.a02_choice_receipt UNION ALL SELECT 'pBindings',count(*) FROM m5dev.a02_choice_binding UNION ALL SELECT 'calc',count(*) FROM m5dev.calculation_version UNION ALL SELECT 'cResults',count(*) FROM m5dev.c_calculation_result UNION ALL SELECT 'cCosts',count(*) FROM m5dev.c_calculation_cost_result UNION ALL SELECT 'cRecipients',count(*) FROM m5dev.c_calculation_recipient_result UNION ALL SELECT 'cScopes',count(*) FROM m5dev.c_calculation_scope UNION ALL SELECT 'cCoverage',count(*) FROM m5dev.c_calculation_coverage UNION ALL SELECT 'cViews',count(*) FROM m5dev.c_calculation_view UNION ALL SELECT 'lDraft',count(*) FROM m5dev.l_draft_input UNION ALL SELECT 'lReceipts',count(*) FROM m5dev.l_receipt_identity UNION ALL SELECT 'lIdentity',count(*) FROM m5dev.l_pricing_identity UNION ALL SELECT 'lDecisions',count(*) FROM m5dev.l_line_decision UNION ALL SELECT 'lCandidates',count(*) FROM m5dev.l_candidate_rule UNION ALL SELECT 'lDiscounts',count(*) FROM m5dev.l_discount_selection UNION ALL SELECT 'lStages',count(*) FROM m5dev.l_discount_stage UNION ALL SELECT 'lTargets',count(*) FROM m5dev.l_discount_target UNION ALL SELECT 'lResults',count(*) FROM m5dev.l_calculation_result UNION ALL SELECT 'lLines',count(*) FROM m5dev.l_calculation_line UNION ALL SELECT 'lTrace',count(*) FROM m5dev.l_calculation_discount_trace UNION ALL SELECT 'lScope',count(*) FROM m5dev.l_calculation_scope UNION ALL SELECT 'lViews',count(*) FROM m5dev.l_calculation_view UNION ALL SELECT 'lBreakdown',count(*) FROM m5dev.l_calculation_treatment_breakdown UNION ALL SELECT 'pLines',count(*) FROM m5dev.calculation_line UNION ALL SELECT 'pScopes',count(*) FROM m5dev.calculation_scope UNION ALL SELECT 'command',count(*) FROM m5dev.command_receipt UNION ALL SELECT 'calcCommand',count(*) FROM m5dev.calculation_command_receipt UNION ALL SELECT 'audit',count(*) FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated') AND outcome='SUCCESS'`,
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
    `SELECT (SELECT to_jsonb(v)-'composition_profile'-'sales_profile' FROM m5dev.calculation_version v WHERE id=$1) calc,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.ordinal) FROM m5dev.calculation_line l WHERE calculation_id=$1) lines,(SELECT to_jsonb(s) FROM m5dev.calculation_scope s WHERE calculation_id=$1) scope,(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM m5dev.calculation_command_receipt c WHERE result_calculation_id=$1) commands,(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM m5dev.a02_choice_receipt r WHERE draft_id=$2) receipts,(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.occurrence_ref) FROM m5dev.a02_choice_binding b WHERE draft_id=$2) bindings,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM audit_event e WHERE entity_id=$3 AND changes->>'calculationVersionId'=$1::text AND outcome='SUCCESS') audits`,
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
const proofAbsent = async (stage: 'a01' | 'a02' | 'a02-c') => {
  await assert.rejects(startApp(stage), childFailed);
  await closeApp();
};

async function historicalC(a: CalcAck) {
  return queryOne(
    owner,
    `SELECT
    (SELECT to_jsonb(v)-'sales_profile' FROM m5dev.calculation_version v WHERE id=$1) pVersion,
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
  kind?: 'ROUNDING' | 'DISCOUNTS' | 'METHODS';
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
    kind === 'DISCOUNTS'
      ? [
          {
            treatment: { kind: 'TAX_ADDED', rateFraction: exactPair('1', '5') },
            rule: lFixed('10.035', 'BASE'),
          },
          {
            treatment: { kind: 'TAX_ADDED', rateFraction: exactPair('1', '5') },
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
  await lInstaller.assertA02LFixtureTarget(fixture, lReceipt);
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
    a = await createL(f);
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
  return { p, sales, a, b, body, key };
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
let lastL: { f: LFixture; ack: CalcAck; view: LCalculation };
describe.skipIf(!enabled)(
  'A02-L owned native sales arithmetic (genuine A01, P and C04 history)',
  () => {
    vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });
    beforeAll(async () => {
      assert.equal(process.env.APP_ENV, 'development');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a01-v1');
      assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
      assert.equal(process.env.M5_A02_RECEIPT_FILE, undefined);
      const proofFile = uri('M5_A02_L_RECEIPT_FILE');
      assert.equal(statSync(proofFile).mode & 0o777, 0o600);
      const proof = JSON.parse(readFileSync(proofFile, 'utf8'));
      ({ receipt, redisProof, ownerUri, fixtureUri } = proof);
      a02Receipt = { a01: receipt, a02Nonce: proof.a02Nonce };
      cReceipt = { a02: a02Receipt, cNonce: proof.cNonce };
      lReceipt = { c: cReceipt, lNonce: proof.lNonce };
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
      await startApp();
      console.log('A02_L_CHILD_READY_RESTRICTED');
      viewer = await actor(
        ['pricing.costings.read', 'inquiries.read_all'],
        'lqa-viewer',
      );
      other = await actor(allA02, 'lqa-unassigned');
      limitedManager = await actor(
        [
          'pricing.costings.read',
          'pricing.costings.write',
          'pricing.costings.calculate',
          'inquiries.read_assigned',
          'sellers.read',
        ],
        'lqa-limited',
      );
    });
    afterAll(async () => {
      try {
        await closeApp();
      } finally {
        for (const c of [...clients]) await closeClient(c).catch(() => {});
      }
      console.log(
        'A02_L_RUNTIME_RECEIPT ' +
          JSON.stringify({
            scope: 'OWNED_SYNTHETIC_SALES_ARITHMETIC_ONLY',
            ...seen,
            cases,
          }),
      );
    });
    it('genuine A01, P and C04 HTTP histories remain exact across 05 and exact authorized historical replay', async () => {
      const p = predecessor,
        t = oldP,
        c = oldC;
      assert.deepEqual(await readFull(p.selected, legacyManager), p.breakdown);
      assert.deepEqual(await historicalA01(p.fixture, p.selected), p.history);
      assert.deepEqual(await readFull(t.selected), t.breakdown);
      assert.deepEqual(await calculation(t.calc), t.view);
      assert.deepEqual(await historicalP(t.calc), t.history);
      assert.deepEqual(await readFull(c.selected), c.breakdown);
      assert.deepEqual(await calcC(c.calc), c.view);
      assert.deepEqual(await historicalC(c.calc), c.history);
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
      assert.deepEqual(
        checkAck(
          await manager.web.write(route, bodyC(c.p.f), 1, c.createKey),
          1,
        ),
        c.first,
      );
      assert.deepEqual(
        checkAck(
          await manager.web.write(
            successorPath(c.first.id),
            successorC(c.p, c.first),
            1,
            c.saveKey,
          ),
          2,
        ),
        c.selected,
      );
      assert.deepEqual(
        checkCalc(
          await manager.web.write(
            calcPath(c.calc.id),
            { draftVersionRef: c.calc.draftVersionId },
            2,
            c.calcKey,
          ),
          3,
          c.calc.draftVersionId,
        ),
        c.calc,
      );
      error(await calculate(c.calc), 409);
      assert.deepEqual(await state(), before);
      sealCase('legacy_a01_p_c_history_replay');
    });
    it('exact sealed pricing candidate and selected authority, rounded component first-authority and immutable adoption, both rounding modes', async () => {
      const f = await makeA02(),
        p = await seedCPlan(f),
        sales = await seedLFixture(p),
        a = await createL(f);
      const menu = data<Obj[]>(
        ok(await manager.web.request('GET', lCandidatesPath(sales, a)), 200),
      );
      const plan = verifyPricingCandidate(menu, sales);
      const decision = pricingDecision(sales),
        body = successorL(sales, a, decision),
        key = randomUUID(),
        b = checkAck(
          await manager.web.write(successorPath(a.id), body, a.version, key),
          2,
        );
      const breakdown = await readFull(b),
        sv = obj((breakdown as unknown as Obj).sales);
      eqKeys(sv, [
        'kind',
        'reason',
        'planSnapshot',
        'adoptionReceipt',
        'inputDigest',
        'actorId',
        'createdAt',
      ]);
      assert.equal(sv.kind, 'SELECT_PRICING');
      assert.equal(sv.reason, decision.reason);
      assert.deepEqual(sv.planSnapshot, plan);
      assert.equal(sv.actorId, manager.id);
      assert.match(String(sv.createdAt), nowISO);
      const receiptRow = obj(sv.adoptionReceipt);
      assert.match(String(receiptRow.planAdoptionRef), uuid);
      const adopted = receiptRow.lineDecisions as Obj[];
      assert.equal(adopted.length, decision.lineDecisions.length);
      const ids = new Set<string>();
      for (const row of adopted) {
        const expected = decision.lineDecisions.find(
          (x) => x.salesLineRef === row.salesLineRef,
        )!;
        assert(expected);
        const t = obj(row.treatmentChoice),
          r = obj(row.ruleChoice);
        const { receiptRef, ...tc } = t;
        const { choiceVersionRef, ...rc } = r;
        assert.match(String(receiptRef), uuid);
        assert.match(String(choiceVersionRef), uuid);
        ids.add(String(receiptRef));
        ids.add(String(choiceVersionRef));
        assert.deepEqual(tc, expected.treatmentChoice);
        assert.deepEqual(rc, expected.ruleChoice);
      }
      assert.equal(ids.size, 6);
      const { receiptRef: discountRef, ...dc } = obj(receiptRow.discountChoice);
      assert.match(String(discountRef), uuid);
      assert.deepEqual(dc, decision.discountChoice);
      const stored = await queryOne(
        owner,
        'SELECT kind,pricing_plan_id::text,plan_snapshot,adoption_receipt,input_digest,input_snapshot,actor_id::text,m5dev.utc_text(created_at) AS created_at FROM m5dev.l_draft_input WHERE draft_id=$1',
        [b.draftVersionId],
      );
      assert.equal(stored.kind, 'SELECT_PRICING');
      assert.equal(stored.pricing_plan_id, sales.pricingPlanVersionRef);
      assert.deepEqual(stored.plan_snapshot, plan);
      assert.deepEqual(stored.adoption_receipt, receiptRow);
      assert.equal(stored.actor_id, sv.actorId);
      assert.equal(stored.created_at, sv.createdAt);
      assert.equal(stored.input_digest, sv.inputDigest);
      const ack = checkCalc(await calculate(b), 3, b.draftVersionId),
        v = await calcL(ack);
      goldenL(v, sales);
      await verifyLNative(ack, v, sales.pricingPlanVersionRef);
      assert.deepEqual(v.input, stored.input_snapshot);
      assert.equal(
        (await root(ack)).currentCalculationVersionId,
        ack.calculationVersionId,
      );
      lastL = { f: sales, ack, view: v };
      const up = await setupL({ roundingMode: 'HALF_UP' }),
        upAck = checkCalc(await calculate(up.b), 3, up.b.draftVersionId),
        upView = await calcL(upAck);
      goldenL(upView, up.sales);
      await verifyLNative(upAck, upView, up.sales.pricingPlanVersionRef);
      assert.notDeepEqual(v.result.scope.money, upView.result.scope.money);
      for (const kind of ['DISCOUNTS', 'METHODS'] as const) {
        const x = await setupL({ kind }),
          ack = checkCalc(await calculate(x.b), 3, x.b.draftVersionId),
          v = await calcL(ack);
        goldenL(v, x.sales);
        await verifyLNative(ack, v, x.sales.pricingPlanVersionRef);
        assert.equal(v.result.scope.treatmentBreakdown?.length, 3);
        assert.deepEqual(v.result.scope.exactCost, exactPair('303277', '9240'));
        assert.equal(v.fullDomainState, 'INCOMPLETE');
        assert(!Object.hasOwn(v.result, 'actualMargin'));
        assert(!Object.hasOwn(v.result, 'readyForQuote'));
      }
      sealCase('exact_sales_authority_rounding_discounts_methods');
    });
    it('explicit UNKNOWN adoption, treatment, price, discounts, coverage and unresolved procurement preserve truthful partial arithmetic', async () => {
      const f = await makeA02(),
        a = await createL(f);
      await noMutation(a, async () => {
        error(await calculate(a), 409);
      });
      const unresolved = await setupL({ unknownSales: true }),
        ua = checkCalc(
          await calculate(unresolved.b),
          3,
          unresolved.b.draftVersionId,
        ),
        uv = await calcL(ua);
      assert.equal(uv.result.state, 'INCOMPLETE');
      assert.equal(uv.result.scope.money, null);
      assert.equal(uv.result.scope.moneyScale, null);
      assert(uv.result.lines.every((l) => l.pricing === null));
      assert.deepEqual(uv.result.scope.exactCost, exactPair('303277', '9240'));
      await verifyLNative(ua, uv, null);
      const shared = await setupL({ kind: 'DISCOUNTS', unknownTreatment: 0 }),
        sa = checkCalc(await calculate(shared.b), 3, shared.b.draftVersionId),
        sv = await calcL(sa);
      assert.equal(sv.result.state, 'INCOMPLETE');
      assert.equal(sv.result.scope.money, null);
      assert.equal(
        sv.result.lines.find((x) => x.salesLineRef === shared.p.lines[0])
          ?.pricing,
        null,
      );
      assert.equal(
        sv.result.lines.find((x) => x.salesLineRef === shared.p.lines[1])
          ?.pricing,
        null,
      );
      assert.deepEqual(
        sv.result.lines.find((x) => x.salesLineRef === shared.p.lines[2])
          ?.pricing?.money,
        moneyExpected('225', '75', '300'),
      );
      assert.deepEqual(sv.result.scope.exactCost, exactPair('303277', '9240'));
      await verifyLNative(sa, sv, shared.sales.pricingPlanVersionRef);
      const rule = await setupL({ unknownRule: 1 }),
        ra = checkCalc(await calculate(rule.b), 3, rule.b.draftVersionId),
        rv = await calcL(ra);
      assert.equal(rv.result.scope.money, null);
      assert.equal(
        rv.result.lines.find((x) => x.salesLineRef === rule.p.lines[1])
          ?.pricing,
        null,
      );
      assert(
        rv.result.lines.find((x) => x.salesLineRef === rule.p.lines[0])
          ?.pricing,
      );
      await verifyLNative(ra, rv, rule.sales.pricingPlanVersionRef);
      const discount = await setupL({ unknownDiscount: true }),
        da = checkCalc(
          await calculate(discount.b),
          3,
          discount.b.draftVersionId,
        ),
        dv = await calcL(da);
      assert.equal(dv.result.scope.money, null);
      assert(dv.result.lines.every((x) => x.pricing === null));
      assert.deepEqual(dv.result.scope.exactCost, exactPair('303277', '9240'));
      await verifyLNative(da, dv, discount.sales.pricingPlanVersionRef);
      const partial = await setupL({ unknownProcurement: true }),
        pa = checkCalc(await calculate(partial.b), 3, partial.b.draftVersionId),
        pv = await calcL(pa);
      assert.equal(pv.result.scope.money, null);
      assert.equal(pv.result.scope.exactCost, null);
      assert.equal(
        pv.result.lines.find((x) => x.salesLineRef === partial.p.lines[0])
          ?.exactCost,
        null,
      );
      assert.equal(
        pv.result.lines.find((x) => x.salesLineRef === partial.p.lines[0])
          ?.pricing,
        null,
      );
      assert(
        pv.result.lines.find((x) => x.salesLineRef === partial.p.lines[1])
          ?.pricing,
      );
      await verifyLNative(pa, pv, partial.sales.pricingPlanVersionRef);
      const cf = await makeA02(),
        cp = await seedCPlan(cf, { unknownCoverage: true }),
        cr = await createL(cf),
        cb = checkAck(
          await manager.web.write(
            successorPath(cr.id),
            {
              ...successorC(cp, cr),
              salesDecision: lUnknown('Unknown fictional sellable coverage'),
            },
            cr.version,
          ),
          2,
        ),
        ca = checkCalc(await calculate(cb), 3, cb.draftVersionId),
        cv = await calcL(ca);
      assert.equal(cv.result.state, 'INCOMPLETE');
      assert.equal(cv.result.scope.money, null);
      assert.equal(cv.result.scope.exactCost, null);
      assert.equal(cv.result.lines.length, 0);
      assert.equal(cv.result.compositionResult.coverageState, 'UNKNOWN');
      assert.deepEqual(
        cv.result.compositionResult.costResult.scope.exactCost,
        exactPair('303277', '9240'),
      );
      await verifyLNative(ca, cv, null);
      sealCase('explicit_unknown_sales_and_cost_coverage');
    });
    it('ordinary closed sales request, exact applicable candidate set, explicit evidence, assigned manager and reduced private projection', async () => {
      const f = await makeA02(),
        p = await seedCPlan(f),
        sales = await seedLFixture(p),
        a = await createL(f),
        decision = pricingDecision(sales);
      const write = (d: unknown, actor: Actor = manager) =>
        actor.web.write(
          successorPath(a.id),
          successorL(sales, a, d),
          a.version,
        );
      await noMutation(a, async () => {
        error(
          await new StaffAgent('anonymous').request(
            'GET',
            lCandidatesPath(sales, a),
            { cookie: null },
          ),
          401,
        );
        error(await viewer.web.request('GET', lCandidatesPath(sales, a)), 403);
        error(
          await limitedManager.web.request('GET', lCandidatesPath(sales, a)),
          403,
        );
        error(await write(decision, other), 403);
        error(
          await manager.web.request('POST', successorPath(a.id), {
            body: successorL(sales, a),
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
            csrf: null,
          }),
          403,
        );
        error(await write({ ...decision, amount: '1' }), 400);
        error(
          await write({
            ...decision,
            lineDecisions: [
              ...decision.lineDecisions,
              decision.lineDecisions[0],
            ],
          }),
          400,
        );
        error(
          await write({
            ...decision,
            lineDecisions: decision.lineDecisions.slice(1),
          }),
          409,
        );
        const first = decision.lineDecisions[0]!;
        const rc = obj(first.ruleChoice);
        const falseInclusion = {
          ...decision,
          lineDecisions: [
            {
              ...first,
              ruleChoice: {
                ...rc,
                candidateRuleVersionRefs: [
                  ...(rc.candidateRuleVersionRefs as string[]),
                  sales.priceRules.at(-1)!.versionRef,
                ].sort(),
              },
            },
            ...decision.lineDecisions.slice(1),
          ],
        };
        error(await write(falseInclusion), 409);
        error(
          await write({
            ...decision,
            lineDecisions: [
              {
                ...first,
                treatmentChoice: {
                  ...first.treatmentChoice,
                  evidenceRef: randomUUID(),
                },
              },
              ...decision.lineDecisions.slice(1),
            ],
          }),
          409,
        );
        error(
          await write({
            ...decision,
            discountChoice: {
              ...decision.discountChoice,
              evidenceRef: randomUUID(),
            },
          }),
          409,
        );
        error(
          await write({ ...decision, pricingPlanVersionRef: randomUUID() }),
          409,
        );
      });
      const b = checkAck(await write(decision), 2),
        ack = checkCalc(await calculate(b), 3, b.draftVersionId),
        v = await calcL(ack);
      goldenL(v, sales);
      await verifyLNative(ack, v, sales.pricingPlanVersionRef);
      const reduced = data<Obj>(
        ok(await viewer.web.request('GET', resultPath(ack)), 200),
      );
      assert.equal(reduced.projection, 'REDUCED');
      assert.equal(reduced.profile, 'A02_L');
      assert.equal(reduced.fullDomainState, 'INCOMPLETE');
      for (const k of [
        'input',
        'result',
        'inputDigest',
        'procurementProof',
        'compositionProof',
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
        'sales',
        'composition',
        'inputDigest',
        'sellerRef',
        'technicalBasisDigest',
      ])
        assert(!Object.hasOwn(draft, k));
      sealCase('rbac_and_closed_applicable_sales_choices');
    });
    it('native concurrent root OCC, exact idempotent retry, current pointer, ordinary late storage/audit rollback, and earlier P expiry through held L row', async () => {
      const x = await setupL(),
        { b, sales } = x,
        key1 = randomUUID(),
        key2 = randomUUID(),
        rs = await Promise.all([
          calculate(b, manager, key1),
          calculate(b, manager, key2),
        ]);
      assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
      seen.raceWitnesses++;
      const i = rs.findIndex((r) => r.status === 200),
        ack = checkCalc(rs[i]!, 3, b.draftVersionId);
      error(rs[1 - i]!, 409);
      const key = i === 0 ? key1 : key2,
        v = await calcL(ack);
      goldenL(v, sales);
      const before = await state();
      assert.deepEqual(
        checkCalc(await calculate(b, manager, key), 3, b.draftVersionId),
        ack,
      );
      assert.deepEqual(await state(), before);
      const next = checkCalc(await calculate(ack), 4, b.draftVersionId);
      assert.notEqual(next.calculationVersionId, ack.calculationVersionId);
      assert.deepEqual((await calcL(next)).result, v.result);
      assert.deepEqual(await calcL(ack), v);
      await fixture.query(
        'UPDATE m5dev.fixture_l_pricing_plan_version SET is_current=false WHERE id=$1',
        [sales.pricingPlanVersionRef],
      );
      await noMutation(next, async () => {
        error(await calculate(next), 409);
      });
      assert.deepEqual(await calcL(ack), v);
      const unknownDraft = checkAck(
        await manager.web.write(
          successorPath(next.id),
          successorL(sales, next, lUnknown('No current sales plan'), [
            unknown(sales.p.f.occurrences[0]),
            unknown(sales.p.f.occurrences[1]),
          ]),
          next.version,
        ),
        5,
      );
      assert.equal(
        (await root(unknownDraft)).currentCalculationVersionId,
        null,
      );
      assert.deepEqual(await calcL(ack), v);
      const late = await setupL();
      let prior: Ack = late.b;
      for (const table of ['l_calculation_result', 'audit_event'] as const) {
        await proveOwner(owner);
        assert.match(prior.id, uuid);
        const target =
          table === 'audit_event'
            ? 'public.audit_event'
            : 'm5dev.l_calculation_result';
        const condition =
          table === 'audit_event'
            ? `NEW.action='m5.costing.sales.calculated' AND NEW.outcome='SUCCESS' AND NEW.entity_id::text='${prior.id}'`
            : `NEW.costing_id::text='${prior.id}'`;
        await owner.query(
          `CREATE FUNCTION m5dev.qa_l_ordinary_late_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN IF ${condition} THEN RAISE EXCEPTION 'A02_L_QA_ORDINARY_LATE_FAILURE'; END IF; RETURN NEW; END$$; CREATE TRIGGER qa_l_ordinary_late_failure BEFORE INSERT ON ${target} FOR EACH ROW EXECUTE FUNCTION m5dev.qa_l_ordinary_late_failure()`,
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
            `DROP TRIGGER qa_l_ordinary_late_failure ON ${target}; DROP FUNCTION m5dev.qa_l_ordinary_late_failure()`,
          );
        }
        const retry = checkCalc(
            await calculate(prior, manager, retryKey),
            prior.version + 1,
            prior.draftVersionId,
          ),
          result = await calcL(retry);
        goldenL(result, late.sales);
        await verifyLNative(retry, result, late.sales.pricingPlanVersionRef);
        const retryState = await state();
        assert.deepEqual(
          checkCalc(
            await calculate(prior, manager, retryKey),
            retry.version,
            retry.draftVersionId,
          ),
          retry,
        );
        assert.deepEqual(await state(), retryState);
        prior = retry;
        seen.lLateFailureWitnesses++;
      }
      const expiry = String(
        (
          await queryOne(
            fixture,
            `SELECT to_char((clock_timestamp()+interval '6 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp`,
          )
        ).stamp,
      );
      assert.match(expiry, nowISO);
      const exp = await setupL({ sourceExpiry: expiry }),
        expState = await state(),
        expPointer = await rootNative(exp.b),
        held = await connect(fixtureUri, 'lqa-ordinary-later-price-row-hold');
      let pending: Promise<Http> | undefined;
      try {
        await lInstaller.assertA02LFixtureTarget(held, lReceipt);
        await held.query('BEGIN');
        const pid = Number(
          (await queryOne(held, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await held.query(
          'SELECT id FROM m5dev.fixture_l_pricing_plan_version WHERE id=$1 FOR UPDATE',
          [exp.sales.pricingPlanVersionRef],
        );
        const live = async () =>
          (
            await queryOne(
              held,
              'SELECT clock_timestamp()<expires_at AS live FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1',
              [exp.p.f.a02Offers[0].revisionRef],
            )
          ).live === true;
        assert.equal(await live(), true);
        pending = calculate(exp.b);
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
        assert(
          blocked,
          'Actual native later L plan row blocking witness missing',
        );
        seen.raceWitnesses++;
        assert.equal(await live(), true);
        const deadline = Date.now() + 7500;
        while ((await live()) && Date.now() < deadline) await sleep(20);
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
      assert.deepEqual(await rootNative(exp.b), expPointer);
      seen.lSourceExpiryWitnesses++;
      sealCase('native_occ_rollback_retry_and_common_source_expiry');
    });
    it('normal process restart retains exact stored sales calculation, all older historical snapshots and authenticated session', async () => {
      const x = lastL;
      assert(x);
      const before = await state();
      await closeApp();
      await startApp();
      assert.deepEqual(await calcL(x.ack), x.view);
      await verifyLNative(x.ack, x.view, x.f.pricingPlanVersionRef);
      assert.deepEqual(await historicalC(oldC.calc), oldC.history);
      assert.deepEqual(await calcC(oldC.calc), oldC.view);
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
        (await root(x.ack)).currentCalculationVersionId,
        x.ack.calculationVersionId,
      );
      sealCase('restart_all_immutable_histories');
    });
  },
);
