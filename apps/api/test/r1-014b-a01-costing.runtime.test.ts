import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { request as nodeHttp } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fork, type ChildProcess } from 'node:child_process';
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
const seen = { http: 0, negativeHttp: 0, sqlDenials: 0, raceWitnesses: 0 };
const nowISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const enabled = process.env.M5_A01_TEST_ENABLED === 'true';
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
function rebind(
  occurrenceRef: string,
  parentChoiceVersionRef: string,
  reason = 'Deliberately retained',
) {
  return { kind: 'REBIND', occurrenceRef, parentChoiceVersionRef, reason };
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
async function armGate(actor: Actor, path: string) {
  assert(app);
  const gateId = randomUUID();
  const armed = childMessage('ARMED', gateId);
  app.send({ kind: 'ARM', gateId, actorId: actor.id, path });
  await armed;
  const reached = childMessage('REACHED', gateId);
  return {
    reached,
    release: () => {
      assert(app);
      app.send({ kind: 'RELEASE', gateId });
    },
  };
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
async function rawHeaderDuplicate(
  actor: Actor,
  path: string,
  body: unknown,
  key: string,
  version: number,
) {
  const csrf = await actor.web.csrf();
  const payload = JSON.stringify(body);
  return await new Promise<Http>((resolve, reject) => {
    const u = new URL(path, apiBase);
    const req = nodeHttp(
      u,
      {
        method: 'POST',
        headers: [
          'Host',
          u.host,
          'Connection',
          'close',
          'Origin',
          ORIGIN,
          'Cookie',
          actor.web.cookie(),
          'X-CSRF-Token',
          csrf,
          'Content-Type',
          'application/json',
          'Content-Length',
          String(Buffer.byteLength(payload)),
          'If-Match',
          '"' + version + '"',
          'Idempotency-Key',
          key,
          'Idempotency-Key',
          key,
        ],
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (x) => chunks.push(Buffer.from(x)));
        res.on('end', () => {
          seen.http++;
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              body: raw ? obj(JSON.parse(raw)) : {},
              headers: new Headers(),
            });
          } catch {
            reject(Error('Raw HTTP returned malformed JSON'));
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(12000, () => req.destroy(Error('Raw HTTP deadline')));
    req.end(payload);
  });
}
type Installer = typeof import('./m5-development/install/ownership.js');
type Factory = typeof import('./m5-development/app.factory.js');
let installer: Installer;
type InstanceReceipt = Parameters<Factory['createM5DevelopmentApp']>[0];
type RedisProof = Parameters<Factory['createM5DevelopmentApp']>[1];
let receipt: InstanceReceipt,
  redisProof: RedisProof,
  ownerUri: string,
  fixtureUri: string;
let owner: Client, fixture: Client, nativeRuntime: Client;
let manager: Actor,
  manager2: Actor,
  viewer: Actor,
  engineer: Actor,
  actionOnly: Actor,
  readonlyActor: Actor,
  limitedManager: Actor,
  other: Actor,
  revoker: Actor,
  raceActor: Actor,
  secondRaceActor: Actor;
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
async function startApp() {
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
      new URL('./m5-development/a01-native-app-child.ts', import.meta.url),
    ),
    [],
    {
      env: {
        ...env,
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
  app.send({ kind: 'BOOT', receipt, redisProof });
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
async function state() {
  const r = await queryOne(
    owner,
    `SELECT
 (SELECT count(*)::int FROM m5dev.costing_root) roots,
 (SELECT count(*)::int FROM m5dev.draft_version) drafts,
 (SELECT count(*)::int FROM m5dev.occurrence) occurrences,
 (SELECT count(*)::int FROM m5dev.choice_receipt) receipts,
 (SELECT count(*)::int FROM m5dev.choice_binding) bindings,
 (SELECT count(*)::int FROM m5dev.command_receipt) commands,
 (SELECT count(*)::int FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved') AND outcome='SUCCESS') successes`,
  );
  return r as Record<string, number>;
}
async function unchanged(fn: () => Promise<unknown>) {
  const before = await state();
  await fn();
  assert.deepEqual(await state(), before);
}
async function expectDelta(
  before: Record<string, number>,
  delta: Record<string, number>,
) {
  const after = await state();
  for (const key of Object.keys(before))
    assert.equal(after[key], before[key]! + (delta[key] ?? 0), key);
}
async function createFor(f: Fixture, a: Actor = manager) {
  return checkAck(await a.web.write(route, createBody(f), 1), 1);
}
async function version(
  _f: Fixture,
  a: Ack,
  actor: Actor,
  decisions: unknown[],
  key: string = randomUUID(),
) {
  return actor.web.write(
    successorPath(a.id),
    successor(a, decisions),
    a.version,
    key,
  );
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
async function reassign(f: Fixture, to: Actor) {
  await proveOwner(owner);
  const update = await owner.query(
    'UPDATE inquiry SET assigned_manager_user_id=$2,version=version+1 WHERE id=$1',
    [f.inquiryId, to.id],
  );
  assert.equal(update.rowCount, 1);
}
async function revoke(a: Actor) {
  const row = await queryOne(
    owner,
    'SELECT version FROM staff_user WHERE id=$1',
    [a.id],
  );
  return revoker.web.request(
    'POST',
    '/v1/staff/users/' + a.id + '/sessions/revoke',
    { body: { expectedVersion: row.version } },
  );
}
async function blockedBy(holderPid: number, exclude: number[] = []) {
  const until = Date.now() + 6500;
  while (Date.now() < until) {
    const found = await owner.query(
      'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) AND NOT(pid=ANY($2::integer[]))',
      [holderPid, exclude],
    );
    if (found.rows.length) {
      seen.raceWitnesses++;
      return Number(found.rows[0].pid);
    }
    await sleep(20);
  }
  throw Error('Actual PostgreSQL blocking witness missing');
}
async function sqlDenied(c: Client, text: string, args: unknown[] = []) {
  await c.query('BEGIN');
  try {
    let rejected = false;
    try {
      await c.query(text, args);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
    } catch {
      rejected = true;
    }
    assert(rejected, 'SQL mutation should be rejected');
    seen.sqlDenials++;
  } finally {
    await c.query('ROLLBACK');
  }
}
function sealCase(name: string) {
  cases.push(name);
}

describe.skipIf(!enabled)(
  'A01 genuine owned PostgreSQL/Redis/Nest costing runtime',
  () => {
    vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
    beforeAll(async () => {
      assert.equal(process.env.APP_ENV, 'development');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a01-v1');
      assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
      assert.equal(process.env.M5_A01_FIXTURE_DATABASE_URL, undefined);
      const proofFile = uri('M5_A01_RECEIPT_FILE');
      assert.equal(statSync(proofFile).mode & 0o777, 0o600);
      ({ receipt, redisProof, ownerUri, fixtureUri } = JSON.parse(
        readFileSync(proofFile, 'utf8'),
      ));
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
      owner = await connect(ownerUri, 'a01-qa-controlled-owner');
      await proveOwner(owner);
      fixture = await connect(fixtureUri, 'a01-qa-controlled-fixture');
      await installer.assertM5DevFixtureTarget(fixture, receipt);
      nativeRuntime = await connect(
        uri('STAFF_DATABASE_URL'),
        'a01-qa-direct-runtime',
      );
      const role = await queryOne(
        nativeRuntime,
        "SELECT current_user::text role,current_database() db,NOT has_database_privilege(current_user,current_database(),'CREATE') AND NOT has_database_privilege(current_user,current_database(),'TEMP') AS restricted",
      );
      assert.deepEqual(role, {
        role: receipt.runtimeRole,
        db: receipt.databaseName,
        restricted: true,
      });
      await startApp();
      console.log('A01_CHILD_READY_RESTRICTED');
      manager = await actor(all, 'manager-one');
      manager2 = await actor(all, 'manager-two');
      viewer = await actor(
        ['pricing.costings.read', 'inquiries.read_all'],
        'limited-viewer',
      );
      engineer = await actor(
        ['inquiries.read_assigned', 'inquiries.read_all'],
        'engineer',
      );
      actionOnly = await actor(
        [
          'pricing.costings.write',
          'pricing.procurement.select',
          'inquiries.read_all',
          ...financeReads,
        ],
        'action-only',
      );
      readonlyActor = await actor(
        ['pricing.costings.read', 'inquiries.read_all', ...financeReads],
        'read-only',
      );
      limitedManager = await actor(
        [
          'pricing.costings.read',
          'pricing.costings.write',
          'inquiries.read_assigned',
          'sellers.read',
        ],
        'limited-manager',
      );
      other = await actor(all, 'other-manager');
      revoker = await actor(
        ['staff.sessions.revoke', 'staff.users.read'],
        'revoke-administrator',
      );
      raceActor = await actor(all, 'revoked-before');
      secondRaceActor = await actor(all, 'revoked-after');
    });
    afterAll(async () => {
      try {
        await closeApp();
      } finally {
        for (const c of [...clients]) await closeClient(c).catch(() => {});
      }
      console.log(
        'A01_RUNTIME_RECEIPT ' +
          JSON.stringify({ scope: 'OWNED_SYNTHETIC_ONLY', ...seen, cases }),
      );
    });
    it('real cookie, CSRF, scope, strict creation and private projections', async () => {
      const f = await makeFixture();
      const no = new StaffAgent('anonymous');
      await unchanged(async () => {
        error(
          await no.request('POST', route, {
            body: createBody(f),
            csrf: null,
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
          }),
          401,
          'AUTH_REQUIRED',
        );
        error(
          await manager.web.request('POST', route, {
            body: createBody(f),
            csrf: null,
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
          }),
          403,
          'CSRF_INVALID',
        );
        const wrongCsrf = await manager2.web.csrf();
        error(
          await manager.web.request('POST', route, {
            body: createBody(f),
            csrf: wrongCsrf,
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
          }),
          403,
          'CSRF_INVALID',
        );
        error(
          await manager.web.request('POST', route, {
            body: createBody(f),
            origin: 'https://example.invalid',
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
          }),
          403,
          'ORIGIN_FORBIDDEN',
        );
        error(
          await manager.web.request('POST', route, {
            body: createBody(f),
            headers: { 'If-Match': 'W/"1"', 'Idempotency-Key': randomUUID() },
          }),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await manager.web.write(route, createBody(f), 1, 'not-a-uuid'),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await engineer.web.write(route, createBody(f), 1),
          403,
          'FORBIDDEN',
        );
        error(
          await actionOnly.web.write(route, createBody(f), 1),
          403,
          'FORBIDDEN',
        );
        error(
          await readonlyActor.web.write(route, createBody(f), 1),
          403,
          'FORBIDDEN',
        );
        error(await other.web.write(route, createBody(f), 1), 403, 'FORBIDDEN');
        error(
          await limitedManager.web.write(route, createBody(f), 1),
          404,
          'NOT_FOUND',
        );
        error(
          await manager.web.write(
            route,
            { ...createBody(f), ready: true, actorId: manager.id },
            1,
          ),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await rawHeaderDuplicate(
            manager,
            route,
            createBody(f),
            randomUUID(),
            1,
          ),
          400,
          'VALIDATION_ERROR',
        );
        const commandHeaders = {
          'If-Match': '"1"',
          'Idempotency-Key': randomUUID(),
        };
        error(
          await manager.web.request('POST', route, {
            raw: JSON.stringify(createBody(f)),
            headers: { ...commandHeaders, 'Content-Type': 'text/plain' },
          }),
          415,
          'UNSUPPORTED_MEDIA_TYPE',
        );
        error(
          await manager.web.request('POST', route, {
            raw: JSON.stringify(createBody(f)),
            headers: { ...commandHeaders, 'Content-Encoding': 'gzip' },
          }),
          415,
          'UNSUPPORTED_MEDIA_TYPE',
        );
        error(
          await manager.web.request('POST', route, {
            body: { ...createBody(f), padding: 'x'.repeat(65536) },
            headers: commandHeaders,
          }),
          413,
          'FILE_TOO_LARGE',
        );
        const duplicate = JSON.stringify(createBody(f)).replace(
          /}$/,
          `,"inquiryId":"${f.inquiryId}"}`,
        );
        error(
          await manager.web.request('POST', route, {
            raw: duplicate,
            headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() },
          }),
          400,
          'VALIDATION_ERROR',
        );
      });
      const before = await state(),
        creationKey = randomUUID(),
        a = checkAck(
          await manager.web.write(route, createBody(f), 1, creationKey),
          1,
        );
      await unchanged(async () =>
        assert.deepEqual(
          checkAck(
            await manager.web.write(route, createBody(f), 1, creationKey),
            1,
          ),
          a,
        ),
      );
      await unchanged(async () =>
        error(
          await manager.web.write(
            route,
            {
              ...createBody(f),
              sellerFinancialProfileVersionRef: f.wrongProfile,
            },
            1,
            creationKey,
          ),
          409,
          'IDEMPOTENCY_KEY_REUSED',
        ),
      );
      await expectDelta(before, {
        roots: 1,
        drafts: 1,
        occurrences: 2,
        bindings: 2,
        commands: 1,
        successes: 1,
      });
      await nativeAudit(a, manager, [0, 0, 2]);
      const root = ok(
        await manager.web.request('GET', route + '/' + a.id),
        200,
      );
      eqKeys(root.body.data, ['id', 'inquiryId', 'version', 'draftVersionId']);
      assert.equal(root.headers.get('etag'), '"1"');
      const b = await readFull(a);
      assert.deepEqual(
        b.occurrences.map((o) => o.occurrenceRef),
        f.occurrences,
      );
      assert(
        b.occurrences.every(
          (o) =>
            o.kind === 'UNKNOWN' &&
            o.reason === 'NOT_SELECTED' &&
            o.receipt === null &&
            o.productRef === f.productRef &&
            o.productVersionRef === f.productVersionRef,
        ),
      );
      assert.deepEqual(
        b.occurrences.map((o) => o.quantity),
        ['2.125', '7.5'],
      );
      assert.equal(b.technicalBasisDigest, f.basisDigest);
      const red = data<Breakdown>(
        ok(
          await viewer.web.request(
            'GET',
            breakdownPath(a.id, a.draftVersionId),
          ),
          200,
        ),
      );
      assert.equal(red.projection, 'REDUCED');
      eqKeys(red, [
        'id',
        'inquiryId',
        'version',
        'draftVersionId',
        'parentDraftVersionRef',
        'projection',
        'occurrences',
      ]);
      for (const o of red.occurrences)
        eqKeys(o, ['occurrenceRef', 'ordinal', 'kind']);
      error(
        await viewer.web.request(
          'GET',
          route +
            '/' +
            a.id +
            '/procurement-candidates?occurrenceRef=' +
            f.occurrences[0],
        ),
        403,
        'FORBIDDEN',
      );
      error(
        await engineer.web.request('GET', route + '/' + a.id),
        403,
        'FORBIDDEN',
      );
      const c = data<Obj[]>(
        ok(
          await manager.web.request(
            'GET',
            route +
              '/' +
              a.id +
              '/procurement-candidates?occurrenceRef=' +
              f.occurrences[0],
          ),
          200,
        ),
      );
      assert.deepEqual(
        c.map((x) => x.offerRevisionRef).sort(),
        [f.offers[0].revisionRef, f.offers[1].revisionRef].sort(),
      );
      assert(
        c.every(
          (x) => x.requestedQuantity === '2.125' && x.priceUnit === 'PCS',
        ),
      );
      error(
        await manager.web.request(
          'GET',
          route +
            '/' +
            a.id +
            '/procurement-candidates?occurrenceRef=' +
            randomUUID(),
        ),
        404,
        'NOT_FOUND',
      );
      const lf = await makeFixture(limitedManager),
        la = await createFor(lf, limitedManager),
        [l1, l2] = lf.occurrences;
      await unchanged(async () =>
        error(
          await version(lf, la, limitedManager, [
            chosen(l1, lf.offers[0]),
            unknown(l2),
          ]),
          403,
          'FORBIDDEN',
        ),
      );
      const la2 = checkAck(
        await version(lf, la, limitedManager, [unknown(l1), unknown(l2)]),
        2,
      );
      assert.equal(
        data<Breakdown>(
          ok(
            await limitedManager.web.request(
              'GET',
              breakdownPath(la2.id, la2.draftVersionId),
            ),
            200,
          ),
        ).projection,
        'REDUCED',
      );
      error(
        await limitedManager.web.request('GET', route + '/' + a.id),
        404,
        'NOT_FOUND',
      );
      const aNext = await createFor(f);
      assert.notEqual(a.id, aNext.id);
      const list = ok(
        await manager.web.request(
          'GET',
          route + '?inquiryId=' + f.inquiryId + '&limit=1',
        ),
        200,
      );
      assert.equal(data<Ack[]>(list).length, 1);
      const ordered = [a.id, aNext.id].sort();
      assert.equal(data<Ack[]>(list)[0]!.id, ordered[0]);
      assert.equal(obj(list.body.meta).nextCursor, ordered[0]);
      const page2 = ok(
        await manager.web.request(
          'GET',
          route + '?inquiryId=' + f.inquiryId + '&limit=1&cursor=' + ordered[0],
        ),
        200,
      );
      assert.equal(data<Ack[]>(page2).length, 1);
      assert.equal(data<Ack[]>(page2)[0]!.id, ordered[1]);
      assert.equal(obj(page2.body.meta).nextCursor, null);
      const crossDraft = await manager.web.request(
        'GET',
        breakdownPath(a.id, aNext.draftVersionId),
      );
      error(crossDraft, 404, 'NOT_FOUND');
      error(
        await manager.web.request(
          'GET',
          route + '?inquiryId=' + f.inquiryId + '&cursor=' + la.id,
        ),
        404,
        'NOT_FOUND',
      );
      error(
        await manager.web.request(
          'GET',
          route + '?inquiryId=' + f.inquiryId + '&limit=51',
        ),
        400,
        'VALIDATION_ERROR',
      );
      sealCase('COOKIE_CSRF_SCOPE_STRICT_CREATE_TWO_UNKNOWN_PRIVATE_READ');
    });
    it('complete multi-occurrence successors preserve original provenance across explicit reassignment', async () => {
      const f = await makeFixture(),
        a = await createFor(f),
        [o1, o2] = f.occurrences;
      const before = await state(),
        a2 = checkAck(
          await version(f, a, manager, [chosen(o1, f.offers[0]), unknown(o2)]),
          2,
        );
      await expectDelta(before, {
        drafts: 1,
        occurrences: 2,
        receipts: 1,
        bindings: 2,
        commands: 1,
        successes: 1,
      });
      const old = await readFull(a2),
        original = privateReceipt(occ(old, o1));
      assert.equal(original.selectedBy, manager.id);
      assert.equal(original.sourceSnapshot.quotedAmount, '123.456789');
      assert.equal(original.sourceSnapshot.requestedQuantity, '2.125');
      assert.equal(
        original.sourceSnapshot.sourceObservedAt,
        '2020-01-01T00:00:00.123456Z',
      );
      assert.equal(
        original.sourceSnapshot.recordedAt,
        '2020-01-01T00:00:00.654321Z',
      );
      await nativeAudit(a2, manager, [1, 0, 1]);
      await reassign(f, manager2);
      const b1 = occ(old, o1).bindingId!;
      assert.match(b1, uuid);
      await unchanged(async () => {
        const denied = await version(f, a2, manager, [
          rebind(o1, b1),
          chosen(o2, f.offers[0]),
        ]);
        error(denied, 403, 'FORBIDDEN');
      });
      const a3 = checkAck(
        await version(f, a2, manager2, [
          chosen(o2, f.offers[0]),
          rebind(o1, b1),
        ]),
        3,
      );
      const third = await readFull(a3, manager2),
        first = occ(third, o1),
        second = occ(third, o2);
      assert.equal(first.kind, 'REBIND');
      assert.equal(first.parentChoiceVersionRef, b1);
      assert.equal(first.decidedBy, manager2.id);
      assert.notEqual(first.bindingId, b1);
      assert.deepEqual(privateReceipt(first), original);
      const secondOriginal = privateReceipt(second);
      assert.equal(secondOriginal.selectedBy, manager2.id);
      assert.notEqual(secondOriginal.id, original.id);
      assert.equal(
        secondOriginal.sourceSnapshot.offerRevisionRef,
        original.sourceSnapshot.offerRevisionRef,
      );
      assert.equal(secondOriginal.sourceSnapshot.requestedQuantity, '7.5');
      assert.deepEqual(await readFull(a2, manager2), old);
      await nativeAudit(a3, manager2, [1, 1, 0]);
      const a4 = checkAck(
        await version(f, a3, manager2, [
          rebind(o2, second.bindingId!),
          chosen(o1, f.offers[1]),
        ]),
        4,
      );
      const fourth = await readFull(a4, manager2);
      assert.equal(
        privateReceipt(occ(fourth, o1)).sourceSnapshot.quotedAmount,
        '9876543210.000123',
      );
      assert.deepEqual(privateReceipt(occ(fourth, o2)), secondOriginal);
      assert.deepEqual(await readFull(a2, manager2), old);
      assert.deepEqual(await readFull(a3, manager2), third);
      await nativeAudit(a4, manager2, [1, 1, 0]);
      await unchanged(async () =>
        error(
          await version(f, a4, manager2, [rebind(o1, b1), unknown(o2)]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      sealCase(
        'MULTI_OCCURRENCE_EXPLICIT_REBIND_NEW_CHOICE_ORIGINAL_IMMUTABLE_REASSIGN',
      );
    });
    it('missing/foreign/duplicate/mismatched/source-stale and malformed successor fail atomically', async () => {
      const f = await makeFixture(),
        foreign = await makeFixture(other),
        a = await createFor(f),
        [o1, o2] = f.occurrences;
      const valid = chosen(o1, f.offers[0]);
      const badBodies: unknown[] = [
        successor(a, [valid]),
        successor(a, [valid, unknown(o1)]),
        successor(a, [valid, unknown(foreign.occurrences[0])]),
        successor(a, [{ ...valid, quotedAmount: '0.01' }, unknown(o2)]),
        successor(a, [{ ...valid, actorId: manager.id }, unknown(o2)]),
        successor(a, [
          {
            ...valid,
            unitConfirmation: { ...valid.unitConfirmation, priceUnit: 'M' },
          },
          unknown(o2),
        ]),
        successor(a, [{ ...valid, reason: ' trim ' }, unknown(o2)]),
        successor(a, [{ ...valid, reason: 'x'.repeat(161) }, unknown(o2)]),
        successor(a, [{ ...valid, reason: 'contains\u0001' }, unknown(o2)]),
        successor(a, [{ ...valid, ready: true }, unknown(o2)]),
        {
          ...successor(a, [valid, unknown(o2)]),
          technicalBasis: 'forged M4 handoff',
        },
      ];
      for (const body of badBodies)
        await unchanged(async () =>
          error(
            await manager.web.write(successorPath(a.id), body, a.version),
            400,
            'VALIDATION_ERROR',
          ),
        );
      for (const offer of [f.offers[2], f.offers[3]])
        await unchanged(async () =>
          error(
            await version(f, a, manager, [chosen(o1, offer), unknown(o2)]),
            409,
            'VERSION_CONFLICT',
          ),
        );
      await unchanged(async () =>
        error(
          await version(f, a, manager, [
            chosen(o1, foreign.offers[0]),
            unknown(o2),
          ]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      await unchanged(async () =>
        error(
          await version(f, a, manager, [
            { ...valid, offerRevisionRef: randomUUID() },
            unknown(o2),
          ]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      await unchanged(async () =>
        error(
          await version(f, a, manager, [
            {
              ...valid,
              unitConfirmation: {
                ...valid.unitConfirmation,
                evidenceRef: randomUUID(),
              },
            },
            unknown(o2),
          ]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      for (const flag of [
        'supplier_active',
        'offer_active',
        'match_current',
        'is_current',
      ] as const) {
        await fixture.query(
          'UPDATE m5dev.fixture_offer_revision SET ' +
            flag +
            '=false WHERE revision_ref=$1',
          [f.offers[0].revisionRef],
        );
        await unchanged(async () =>
          error(
            await version(f, a, manager, [valid, unknown(o2)]),
            409,
            'VERSION_CONFLICT',
          ),
        );
        await fixture.query(
          'UPDATE m5dev.fixture_offer_revision SET ' +
            flag +
            '=true WHERE revision_ref=$1',
          [f.offers[0].revisionRef],
        );
      }
      await fixture.query(
        'UPDATE m5dev.fixture_basis SET is_current=false WHERE id=$1',
        [f.basisId],
      );
      await unchanged(async () =>
        error(
          await version(f, a, manager, [unknown(o1), unknown(o2)]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      await fixture.query(
        'UPDATE m5dev.fixture_basis SET is_current=true WHERE id=$1',
        [f.basisId],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_seller_profile SET is_current=false WHERE id=$1',
        [f.profileId],
      );
      await unchanged(async () =>
        error(
          await version(f, a, manager, [unknown(o1), unknown(o2)]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      await fixture.query(
        'UPDATE m5dev.fixture_seller_profile SET is_current=true WHERE id=$1',
        [f.profileId],
      );
      const a2 = checkAck(
        await version(f, a, manager, [valid, unknown(o2)]),
        2,
      );
      const firstBinding = occ(await readFull(a2), o1).bindingId!;
      await sqlDenied(
        fixture,
        'UPDATE m5dev.fixture_offer_revision SET expires_at=$2,cutoff_at=$2 WHERE revision_ref=$1',
        [f.offers[0].revisionRef, '2020-01-02T00:00:00.000000Z'],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_offer_revision SET is_current=false WHERE revision_ref=$1',
        [f.offers[0].revisionRef],
      );
      await unchanged(async () =>
        error(
          await version(f, a2, manager, [
            rebind(o1, firstBinding),
            unknown(o2),
          ]),
          409,
          'VERSION_CONFLICT',
        ),
      );
      const a3 = checkAck(
        await version(f, a2, manager, [
          unknown(o1, 'Source no longer current'),
          unknown(o2),
        ]),
        3,
      );
      assert.equal(occ(await readFull(a3), o1).receipt, null);
      assert.equal(
        privateReceipt(occ(await readFull(a2), o1)).sourceSnapshot.quotedAmount,
        '123.456789',
      );
      sealCase('CLOSED_SUCCESSOR_NEGATIVES_STALE_AND_EXPLICIT_UNKNOWN');
    });
    it('competing OCC and canonical idempotency, exact replay and fresh scope', async () => {
      const f = await makeFixture(),
        a = await createFor(f),
        [o1, o2] = f.occurrences;
      const before = await state(),
        same = [unknown(o1, 'First race'), unknown(o2)] as const;
      const raced = await Promise.all([
        version(f, a, manager, [...same]),
        version(f, a, manager, [unknown(o1, 'Second race'), unknown(o2)]),
      ]);
      assert.deepEqual(raced.map((r) => r.status).sort(), [201, 409]);
      seen.negativeHttp++;
      const loser = raced.find((r) => r.status === 409)!;
      assert.equal(loser.body.code, 'VERSION_CONFLICT');
      const a2 = checkAck(
        raced.find((r) => r.status === 201)!,
        2,
      );
      await expectDelta(before, {
        drafts: 1,
        occurrences: 2,
        bindings: 2,
        commands: 1,
        successes: 1,
      });
      const key: string = randomUUID(),
        left = [chosen(o1, f.offers[0]), unknown(o2)],
        right = [...left].reverse(),
        pre = await state();
      const retry = await Promise.all([
        version(f, a2, manager, left, key),
        version(f, a2, manager, right, key),
      ]);
      const a3 = checkAck(retry[0]!, 3);
      assert.deepEqual(checkAck(retry[1]!, 3), a3);
      await expectDelta(pre, {
        drafts: 1,
        occurrences: 2,
        receipts: 1,
        bindings: 2,
        commands: 1,
        successes: 1,
      });
      await unchanged(async () =>
        error(
          await version(
            f,
            a2,
            manager,
            [chosen(o1, f.offers[1]), unknown(o2)],
            key,
          ),
          409,
          'IDEMPOTENCY_KEY_REUSED',
        ),
      );
      const a4 = checkAck(
        await version(f, a3, manager, [unknown(o1), unknown(o2)]),
        4,
      );
      await unchanged(async () =>
        assert.deepEqual(
          checkAck(await version(f, a2, manager, left, key), 3),
          a3,
        ),
      );
      await reassign(f, manager2);
      await unchanged(async () => {
        const deny = await version(f, a2, manager, left, key);
        error(deny, 403, 'FORBIDDEN');
      });
      assert.equal(
        data<Ack>(
          ok(await manager2.web.request('GET', route + '/' + a.id), 200),
        ).draftVersionId,
        a4.draftVersionId,
      );
      sealCase('NATIVE_OCC_AND_CANONICAL_IDEMPOTENCY_REPLAY_REAUTH');
    });
    it('post-guard revocation/reassignment winners and real source/authorization fences', async () => {
      const rf = await makeFixture(raceActor),
        ra = await createFor(rf, raceActor),
        [ro1, ro2] = rf.occurrences;
      const gg = await armGate(raceActor, successorPath(ra.id));
      const pending = version(rf, ra, raceActor, [unknown(ro1), unknown(ro2)]);
      const before = await state();
      try {
        await waitFor(gg.reached, 'guard entered');
        ok(await revoke(raceActor), 200);
      } finally {
        gg.release();
      }
      error(await pending, 401, 'AUTH_REQUIRED');
      assert.deepEqual(await state(), before);
      const af = await makeFixture(manager),
        aa = await createFor(af),
        [ao1, ao2] = af.occurrences;
      const ag = await armGate(manager, successorPath(aa.id));
      const ap = version(af, aa, manager, [unknown(ao1), unknown(ao2)]);
      const apBefore = await state();
      try {
        await waitFor(ag.reached, 'assignment gate');
        await reassign(af, manager2);
      } finally {
        ag.release();
      }
      const ad = await ap;
      error(ad, 403, 'FORBIDDEN');
      assert.deepEqual(await state(), apBefore);
      // Claim the source row before the write, so the real service must wait while
      // holding its actor/inquiry fences. A competing native admin revoke must wait
      // behind that actual PG transaction, not merely behind a queued Promise.
      const lf = await makeFixture(secondRaceActor),
        la = await createFor(lf, secondRaceActor),
        [lo1, lo2] = lf.occurrences;
      const hold = await connect(fixtureUri, 'a01-qa-held-source');
      try {
        await installer.assertM5DevFixtureTarget(hold, receipt);
        await hold.query('BEGIN');
        const pid = Number(
          (await queryOne(hold, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await hold.query(
          'SELECT revision_ref FROM m5dev.fixture_offer_revision WHERE revision_ref=$1 FOR UPDATE',
          [lf.offers[0].revisionRef],
        );
        const w = version(lf, la, secondRaceActor, [
          chosen(lo1, lf.offers[0]),
          unknown(lo2),
        ]);
        const writer = await blockedBy(pid);
        const rev = revoke(secondRaceActor);
        try {
          await blockedBy(writer);
        } finally {
          await hold.query('COMMIT');
        }
        checkAck(await w, 2);
        ok(await rev, 200);
      } finally {
        await hold.query('ROLLBACK').catch(() => undefined);
        await closeClient(hold);
      }
      // Inverse assignment race: current writer holds actor/inquiry/source fence;
      // controlled native reassign is provably blocked behind the same SQL writer.
      const wf = await makeFixture(manager),
        wa = await createFor(wf),
        [wo1, wo2] = wf.occurrences;
      const sourceHold = await connect(fixtureUri, 'a01-qa-assignment-source');
      const assignConn = await connect(ownerUri, 'a01-qa-assignment-contender');
      try {
        await installer.assertM5DevFixtureTarget(sourceHold, receipt);
        await proveOwner(assignConn);
        await sourceHold.query('BEGIN');
        const sourcePid = Number(
          (await queryOne(sourceHold, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        const assignmentPid = Number(
          (await queryOne(assignConn, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await sourceHold.query(
          'SELECT revision_ref FROM m5dev.fixture_offer_revision WHERE revision_ref=$1 FOR UPDATE',
          [wf.offers[0].revisionRef],
        );
        const writeKey = randomUUID(),
          decision = [chosen(wo1, wf.offers[0]), unknown(wo2)];
        const writing = version(wf, wa, manager, decision, writeKey);
        const writer = await blockedBy(sourcePid);
        const assignment = assignConn.query(
          'UPDATE inquiry SET assigned_manager_user_id=$2,version=version+1 WHERE id=$1',
          [wf.inquiryId, manager2.id],
        );
        try {
          assert.equal(await blockedBy(writer), assignmentPid);
        } finally {
          await sourceHold.query('COMMIT');
        }
        const won = checkAck(await writing, 2);
        assert.equal((await assignment).rowCount, 1);
        await unchanged(async () =>
          error(
            await version(wf, wa, manager, decision, writeKey),
            403,
            'FORBIDDEN',
          ),
        );
        assert.equal((await readFull(won, manager2)).version, 2);
      } finally {
        await sourceHold.query('ROLLBACK').catch(() => undefined);
        await closeClient(sourceHold);
        await closeClient(assignConn);
      }
      const expiry = String(
        (
          await queryOne(
            fixture,
            `SELECT to_char((clock_timestamp()+interval '3 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') expiry`,
          )
        ).expiry,
      );
      const expired = await makeFixture(manager2, engineer, expiry),
        ea = await createFor(expired, manager2),
        [eo1, eo2] = expired.occurrences;
      const clockHold = await connect(fixtureUri, 'a01-qa-held-expiry');
      try {
        await installer.assertM5DevFixtureTarget(clockHold, receipt);
        await clockHold.query('BEGIN');
        const pid = Number(
          (await queryOne(clockHold, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await clockHold.query(
          'SELECT revision_ref FROM m5dev.fixture_offer_revision WHERE revision_ref=$1 FOR UPDATE',
          [expired.offers[0].revisionRef],
        );
        const pre = await state(),
          w = version(expired, ea, manager2, [
            chosen(eo1, expired.offers[0]),
            unknown(eo2),
          ]);
        await blockedBy(pid);
        assert.equal(
          (
            await queryOne(
              clockHold,
              'SELECT clock_timestamp()<expires_at AS still_live FROM m5dev.fixture_offer_revision WHERE revision_ref=$1',
              [expired.offers[0].revisionRef],
            )
          ).still_live,
          true,
          'writer blocked before immutable expiry',
        );
        let crossed = false;
        for (let i = 0; i < 200; i++) {
          const row = await queryOne(
            clockHold,
            'SELECT clock_timestamp()>=expires_at AS crossed FROM m5dev.fixture_offer_revision WHERE revision_ref=$1',
            [expired.offers[0].revisionRef],
          );
          if (row.crossed === true) {
            crossed = true;
            break;
          }
          await sleep(20);
        }
        assert(crossed, 'native expiry boundary crossed while handler blocked');
        await clockHold.query('COMMIT');
        error(await w, 409, 'VERSION_CONFLICT');
        assert.deepEqual(await state(), pre);
      } finally {
        await clockHold.query('ROLLBACK').catch(() => undefined);
        await closeClient(clockHold);
      }
      sealCase('POST_GUARD_REAL_REVOKE_REASSIGN_AND_SOURCE_EXPIRY_AFTER_LOCK');
    });
    it('late transaction/audit failure rolls back every immutable row and exact retry; native grants and restart', async () => {
      const f = await makeFixture(manager2),
        a = await createFor(f, manager2),
        [o1, o2] = f.occurrences,
        decisions = [chosen(o1, f.offers[0]), unknown(o2)],
        k = randomUUID();
      await proveOwner(owner);
      await owner.query(
        "CREATE FUNCTION m5dev.qa_late_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION 'A01_QA_LATE_FAILURE'; END$$; CREATE TRIGGER qa_late_failure BEFORE INSERT ON m5dev.command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.qa_late_failure()",
      );
      try {
        await unchanged(async () => {
          const r = await version(f, a, manager2, decisions, k);
          assert([409, 503].includes(r.status));
          seen.negativeHttp++;
        });
      } finally {
        await owner.query(
          'DROP TRIGGER qa_late_failure ON m5dev.command_receipt; DROP FUNCTION m5dev.qa_late_failure()',
        );
      }
      const a2 = checkAck(await version(f, a, manager2, decisions, k), 2);
      await nativeAudit(a2, manager2, [1, 0, 1]);
      await owner.query(
        "CREATE FUNCTION m5dev.qa_audit_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN IF NEW.action='m5.costing.draft.saved' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'A01_QA_AUDIT_FAILURE'; END IF; RETURN NEW; END$$; CREATE TRIGGER qa_audit_failure BEFORE INSERT ON public.audit_event FOR EACH ROW EXECUTE FUNCTION m5dev.qa_audit_failure()",
      );
      const k2 = randomUUID();
      try {
        await unchanged(async () =>
          error(
            await version(f, a2, manager2, [unknown(o1), unknown(o2)], k2),
            503,
            'AUDIT_UNAVAILABLE',
          ),
        );
      } finally {
        await owner.query(
          'DROP TRIGGER qa_audit_failure ON public.audit_event; DROP FUNCTION m5dev.qa_audit_failure()',
        );
      }
      const a3 = checkAck(
        await version(f, a2, manager2, [unknown(o1), unknown(o2)], k2),
        3,
      );
      const historical = await readFull(a2, manager2);
      const pre = await state();
      await sqlDenied(
        nativeRuntime,
        'UPDATE m5dev.draft_version SET input_digest=input_digest WHERE id=$1',
        [a2.draftVersionId],
      );
      await sqlDenied(
        nativeRuntime,
        'DELETE FROM m5dev.choice_binding WHERE draft_id=$1',
        [a2.draftVersionId],
      );
      await sqlDenied(nativeRuntime, 'TRUNCATE m5dev.choice_receipt');
      await sqlDenied(
        nativeRuntime,
        'UPDATE m5dev.fixture_offer_revision SET is_current=false WHERE revision_ref=$1',
        [f.offers[0].revisionRef],
      );
      await sqlDenied(
        nativeRuntime,
        'CREATE TEMP TABLE a01_qa_no_privilege(id int)',
      );
      await sqlDenied(
        nativeRuntime,
        'CREATE TABLE m5dev.a01_qa_no_privilege(id int)',
      );
      assert.deepEqual(await state(), pre);
      const root = data<Ack>(
        ok(await manager2.web.request('GET', route + '/' + a.id), 200),
      );
      assert.equal(root.draftVersionId, a3.draftVersionId);
      // Process-level route composition and stored state: rebuild the isolated app,
      // retain native cookies/sessions and exact private historical projection.
      await closeApp();
      await startApp();
      assert.deepEqual(await readFull(a2, manager2), historical);
      assert.equal(
        data<Ack>(
          ok(await manager2.web.request('GET', route + '/' + a.id), 200),
        ).draftVersionId,
        a3.draftVersionId,
      );
      assert.deepEqual(await state(), pre);
      sealCase(
        'ATOMIC_LATE_FAILURE_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
      );
    });
  },
);
