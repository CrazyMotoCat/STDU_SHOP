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
const enabled = process.env.M5_A02_TEST_ENABLED === 'true';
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
type A02Installer = typeof import('./m5-development/a02/install/ownership.js');
let a02Installer: A02Installer;
type A02Receipt = Parameters<A02Installer['installA02Profile']>[1];
let a02Receipt: A02Receipt;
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
  limitedManager: Actor,
  other: Actor,
  revoker: Actor,
  raceActor: Actor,
  secondRaceActor: Actor,
  legacyManager: Actor,
  calcActionOnly: Actor;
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
async function startApp(stage: 'a01' | 'a02' = 'a02') {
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
          : './m5-development/a02/a02-native-app-child.ts',
        import.meta.url,
      ),
    ),
    [],
    {
      env: {
        ...env,
        M5_DEVELOPMENT_ISOLATED: stage === 'a01' ? 'a01-v1' : 'a02-v1',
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
    receipt: stage === 'a01' ? receipt : a02Receipt,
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
 (SELECT count(*)::int FROM audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved','m5.costing.calculated') AND outcome='SUCCESS') successes,
 (SELECT count(*)::int FROM m5dev.a02_choice_receipt) AS "a02Receipts",
 (SELECT count(*)::int FROM m5dev.a02_choice_binding) AS "a02Bindings",
 (SELECT count(*)::int FROM m5dev.calculation_version) calculations,
 (SELECT count(*)::int FROM m5dev.calculation_line) AS "calcLines",
 (SELECT count(*)::int FROM m5dev.calculation_scope) AS "calcScopes",
 (SELECT count(*)::int FROM m5dev.calculation_command_receipt) AS "calcCommands"`,
  );
  return r as Record<string, number>;
}
async function expectDelta(
  before: Record<string, number>,
  delta: Record<string, number>,
) {
  const after = await state();
  for (const key of Object.keys(before))
    assert.equal(after[key], before[key]! + (delta[key] ?? 0), key);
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
  await a02Installer.assertA02FixtureTarget(fixture, a02Receipt);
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
async function setupChosen(
  assigned: Actor = manager,
  options: { sourceExpiry?: string; fxExpiry?: string } = {},
) {
  const f = await makeA02(assigned, options),
    a = await createA02(f, assigned),
    b = checkAck(await saveA02(f, a, assigned, bothChoices(f)), 2);
  return { f, a, b };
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
async function verifyCalculationNative(
  a: CalcAck,
  c: Calculation,
  actor: Actor,
  counts: [number, number],
) {
  const r = await queryOne(
    owner,
    'SELECT id::text,root_generation,no,input_digest,input_snapshot,result_snapshot,state,created_by::text FROM m5dev.calculation_version WHERE id=$1',
    [a.calculationVersionId],
  );
  assert.equal(r.id, a.calculationVersionId);
  assert.equal(r.root_generation, a.version);
  assert.equal(r.no, c.calculationOrdinal);
  assert.equal(r.input_digest, c.inputDigest);
  assert.deepEqual(r.input_snapshot, c.input);
  assert.deepEqual(r.result_snapshot, c.result);
  assert.equal(r.state, c.result!.state);
  assert.equal(r.created_by, actor.id);
  const lines = await owner.query(
    'SELECT line_snapshot FROM m5dev.calculation_line WHERE calculation_id=$1 ORDER BY ordinal',
    [a.calculationVersionId],
  );
  assert.deepEqual(
    lines.rows.map((x) => x.line_snapshot),
    c.result!.lines,
  );
  const s = await queryOne(
    owner,
    'SELECT exact_numerator,exact_denominator,scope_snapshot FROM m5dev.calculation_scope WHERE calculation_id=$1',
    [a.calculationVersionId],
  );
  assert.deepEqual(s.scope_snapshot, c.result!.scope);
  assert.equal(s.exact_numerator, c.result!.scope.exactCost?.numerator ?? null);
  assert.equal(
    s.exact_denominator,
    c.result!.scope.exactCost?.denominator ?? null,
  );
  const audit = await owner.query(
    "SELECT actor_user_id::text actor,entity_id::text entity,entity_type,reason_code,changes FROM public.audit_event WHERE action='m5.costing.calculated' AND outcome='SUCCESS' AND entity_id=$1 AND changes->>'calculationVersionId'=$2",
    [a.id, a.calculationVersionId],
  );
  assert.equal(audit.rows.length, 1);
  const e = audit.rows[0];
  assert.equal(e.actor, actor.id);
  assert.equal(e.entity, a.id);
  assert.equal(e.entity_type, 'Costing');
  assert.equal(e.reason_code, 'PROCUREMENT_CALCULATED');
  eqKeys(e.changes, [
    'inquiryId',
    'draftVersionId',
    'calculationVersionId',
    'version',
    'occurrenceCount',
    'calculatedCount',
    'incompleteCount',
    'state',
  ]);
  assert.equal(e.changes.calculationVersionId, a.calculationVersionId);
  assert.equal(e.changes.draftVersionId, a.draftVersionId);
  assert.equal(e.changes.version, a.version);
  assert.equal(e.changes.occurrenceCount, counts[0] + counts[1]);
  assert.equal(e.changes.calculatedCount, counts[0]);
  assert.equal(e.changes.incompleteCount, counts[1]);
  assert.equal(e.changes.state, c.result!.state);
  assert(!JSON.stringify(e.changes).includes('10.125'));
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
function verifySealedInput(c: Calculation, f: A02Fixture) {
  const input = c.input!,
    result = c.result!;
  assert.equal(input.costingRef, c.id);
  assert.equal(input.draftVersionRef, c.draftVersionId);
  assert.equal(input.costBasisPolicyVersionRef, f.policyId);
  assert.equal(input.technicalBasisRef, f.basisId);
  assert.equal(input.sellerFinancialProfileVersionRef, f.profileId);
  assert.equal(input.occurrences.length, 2);
  const ids = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const o = input.occurrences[i]!,
      source = f.a02Offers[i]!;
    assert.equal(o.occurrenceRef, f.occurrences[i]);
    assert(o.choice.kind === 'A02_CHOICE');
    const r = o.choice.receipt;
    assert.deepEqual(r.source, source.source);
    assert.equal(r.requestedQuantity, i === 0 ? '2.125' : '7.5');
    assert.equal(r.requestedUnit, 'PCS');
    assert.equal(r.receiptRef, result.lines[i]!.receiptRef);
    assert.equal(o.bindingRef, result.lines[i]!.bindingRef);
    for (const [field, template] of [
      ['unitConfirmation', source.unitConfirmation],
      ['billingConfirmation', source.billingConfirmation],
      ['amountBasisConfirmation', source.amountBasisConfirmation],
      ['fxConfirmation', source.fxConfirmation],
    ] as const) {
      const { receiptRef, ...actual } = r[field];
      assert.match(receiptRef, uuid);
      assert(!ids.has(receiptRef));
      ids.add(receiptRef);
      assert.deepEqual(actual, template);
    }
  }
}
async function currentStampAfter(seconds: number) {
  return String(
    (
      await queryOne(
        fixture,
        `SELECT to_char((clock_timestamp()+make_interval(secs=>$1)) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp`,
        [seconds],
      )
    ).stamp,
  );
}

describe.skipIf(!enabled)(
  'A02-P genuine A01 upgrade + owned PostgreSQL/Redis/Nest procurement HTTP',
  () => {
    vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
    beforeAll(async () => {
      assert.equal(process.env.APP_ENV, 'development');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.M5_DEVELOPMENT_ISOLATED, 'a01-v1');
      assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
      assert.equal(process.env.M5_A01_RECEIPT_FILE, undefined);
      const proofFile = uri('M5_A02_RECEIPT_FILE');
      assert.equal(statSync(proofFile).mode & 0o777, 0o600);
      const proof = JSON.parse(readFileSync(proofFile, 'utf8'));
      ({ receipt, redisProof, ownerUri, fixtureUri } = proof);
      a02Receipt = { a01: receipt, a02Nonce: proof.a02Nonce };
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
      owner = await connect(ownerUri, 'a02-qa-owner-before');
      await proveOwner(owner);
      fixture = await connect(fixtureUri, 'a02-qa-fixture-before');
      await installer.assertM5DevFixtureTarget(fixture, receipt);
      nativeRuntime = await connect(
        uri('STAFF_DATABASE_URL'),
        'a02-qa-runtime-before',
      );
      assert.equal(
        (await queryOne(nativeRuntime, 'SELECT current_user::text role')).role,
        receipt.runtimeRole,
      );
      await startApp('a01');
      legacyManager = await actor(all, 'old-manager');
      engineer = await actor(
        ['inquiries.read_assigned', 'inquiries.read_all'],
        'engineer',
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
      // The actual 03 installer explicitly refuses any other client backend.
      // Close the predecessor app and every owner/fixture/runtime QA session;
      // no mixed writer or withdrawn-profile process accesses the upgraded DB.
      await closeApp();
      await closeAllClients();
      process.env.M5_DEVELOPMENT_ISOLATED = 'a02-v1';
      owner = await connect(ownerUri, 'a02-qa-sole-upgrade-owner');
      await proveOwner(owner);
      await a02Installer.installA02Profile(owner, a02Receipt);
      await assert.rejects(
        startApp('a01'),
        /A01 Nest child (?:failed|exited|READY deadline)/,
      );
      await closeApp();
      assert.deepEqual(await historicalA01(f, selected), predecessor.history);
      fixture = await connect(fixtureUri, 'a02-qa-fixture-after');
      await a02Installer.assertA02FixtureTarget(fixture, a02Receipt);
      nativeRuntime = await connect(
        uri('STAFF_DATABASE_URL'),
        'a02-qa-runtime-after',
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
      await sqlDenied(nativeRuntime, 'SELECT * FROM m5dev.instance_marker');
      await startApp();
      console.log('A02_CHILD_READY_RESTRICTED');
      manager = await actor(allA02, 'manager-one');
      manager2 = await actor(allA02, 'manager-two');
      viewer = await actor(
        ['pricing.costings.read', 'inquiries.read_all'],
        'viewer',
      );
      other = await actor(allA02, 'other-manager');
      limitedManager = await actor(
        [
          'pricing.costings.read',
          'pricing.costings.write',
          'inquiries.read_assigned',
          'sellers.read',
        ],
        'limited-manager',
      );
      calcActionOnly = await actor(
        [
          'pricing.costings.read',
          'pricing.costings.write',
          calcPermission,
          'inquiries.read_assigned',
          'sellers.read',
        ],
        'calc-missing-source',
      );
      revoker = await actor(
        ['staff.sessions.revoke', 'staff.users.read'],
        'revoker',
      );
      raceActor = await actor(allA02, 'revoked-before');
      secondRaceActor = await actor(allA02, 'revoked-after');
    });
    afterAll(async () => {
      try {
        await closeApp();
      } finally {
        for (const c of [...clients]) await closeClient(c).catch(() => {});
      }
      console.log(
        'A02_RUNTIME_RECEIPT ' +
          JSON.stringify({
            scope: 'OWNED_SYNTHETIC_PROCUREMENT_ONLY',
            ...seen,
            cases,
          }),
      );
    });
    it('genuine A01 history survives isolated 03 upgrade, exact authorized legacy replays and explicit new policy adoption', async () => {
      const p = predecessor;
      assert.deepEqual(await readFull(p.selected, legacyManager), p.breakdown);
      const initial = await root(p.selected, legacyManager);
      assert.equal(initial.version, 2);
      assert.equal(initial.draftVersionId, p.selected.draftVersionId);
      assert.equal(initial.currentCalculationVersionId, null);
      await noMutation(p.selected, async () => {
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
              successorPath(p.selected.id),
              p.successorInput,
              1,
              p.successorKey,
            ),
            2,
          ),
          p.selected,
        );
        error(await legacyManager.web.write(route, p.createInput, 1), 409);
        error(
          await legacyManager.web.write(
            successorPath(p.selected.id),
            p.successorInput,
            1,
          ),
          409,
        );
      });
      assert.deepEqual(await historicalA01(p.fixture, p.selected), p.history);
      // Native controlled fixture assignment, not the R1-010 business command.
      await reassign(p.fixture, manager);
      const f = await seedA02(p.fixture);
      await noMutation(p.selected, async () => {
        error(
          await calculate(p.selected, manager),
          409,
          'INVALID_STATE_TRANSITION',
        );
        const oldBinding = occ(
          p.breakdown,
          p.fixture.occurrences[0],
        ).bindingId!;
        error(
          await saveA02(f, p.selected, manager, [
            rebind(f.occurrences[0], oldBinding),
            unknown(f.occurrences[1]),
          ]),
          409,
        );
        error(
          await legacyManager.web.write(
            successorPath(p.selected.id),
            p.successorInput,
            1,
            p.successorKey,
          ),
          403,
          'FORBIDDEN',
        );
      });
      const adopted = checkAck(
        await saveA02(f, p.selected, manager, bothChoices(f)),
        3,
      );
      const r = checkCalc(await calculate(adopted), 4, adopted.draftVersionId);
      const calc = await calculation(r);
      golden(calc);
      verifySealedInput(calc, f);
      await verifyCalculationNative(r, calc, manager, [2, 0]);
      assert.deepEqual(await historicalA01(p.fixture, p.selected), p.history);
      assert.deepEqual(await readFull(p.selected, manager), p.breakdown);
      sealCase('GENUINE_A01_UPGRADE_LEGACY_REPLAY_EXPLICIT_NEW_POLICY_HISTORY');
    });
    it('exact fractional procurement, partial UNKNOWN, root generation split, immutable result/current pointer and private views', async () => {
      const f = await makeA02(),
        [o1, o2] = f.occurrences,
        a = await createA02(f);
      const c = data<Obj[]>(
        ok(await manager.web.request('GET', candidatesPath(f, a)), 200),
      );
      assert.equal(c.length, 2);
      assert.deepEqual(
        c.map((x) => x.offerRevisionRef).sort(),
        f.a02Offers.map((x) => x.revisionRef).sort(),
      );
      for (const x of c) {
        const offered = f.a02Offers.find(
          (y) => y.revisionRef === x.offerRevisionRef,
        )!;
        eqKeys(x, [
          'offerRef',
          'offerRevisionRef',
          'source',
          'unitConfirmation',
          'billingConfirmation',
          'amountBasisConfirmation',
          'fxConfirmation',
        ]);
        assert.deepEqual(x.source, offered.source);
        assert.deepEqual(x.unitConfirmation, offered.unitConfirmation);
        assert.deepEqual(x.billingConfirmation, offered.billingConfirmation);
        assert.deepEqual(
          x.amountBasisConfirmation,
          offered.amountBasisConfirmation,
        );
        assert.deepEqual(x.fxConfirmation, offered.fxConfirmation);
      }
      error(
        await viewer.web.request('GET', candidatesPath(f, a)),
        403,
        'FORBIDDEN',
      );
      const unknownCalc = checkCalc(await calculate(a), 2, a.draftVersionId),
        unknownResult = await calculation(unknownCalc);
      assert.equal(unknownResult.result!.state, 'INCOMPLETE');
      assert.equal(unknownResult.result!.scope.exactCost, null);
      assert.deepEqual(
        unknownResult.result!.issues.map((x) => x.code),
        ['PROCUREMENT_CHOICE_REQUIRED', 'PROCUREMENT_CHOICE_REQUIRED'],
      );
      await verifyCalculationNative(
        unknownCalc,
        unknownResult,
        manager,
        [0, 2],
      );
      const b = checkAck(
        await saveA02(f, unknownCalc, manager, bothChoices(f)),
        3,
      );
      assert.equal((await root(b)).currentCalculationVersionId, null);
      assert.equal((await readFull(b)).version, 2);
      const key = randomUUID(),
        r = checkCalc(await calculate(b, manager, key), 4, b.draftVersionId),
        first = await calculation(r);
      assert.equal(first.calculationOrdinal, 2);
      golden(first);
      verifySealedInput(first, f);
      await verifyCalculationNative(r, first, manager, [2, 0]);
      const reduced = data<Obj>(
        ok(await viewer.web.request('GET', resultPath(r)), 200),
      );
      assert.equal(reduced.projection, 'REDUCED');
      eqKeys(reduced, [
        'id',
        'calculationVersionId',
        'draftVersionId',
        'version',
        'calculationOrdinal',
        'projection',
        'fullDomainState',
      ]);
      assert.equal(reduced.fullDomainState, 'INCOMPLETE');
      for (const key of [
        'input',
        'result',
        'inputDigest',
        'state',
        'currency',
        'createdBy',
        'createdAt',
        'exactCost',
      ])
        assert(!Object.hasOwn(reduced, key));
      const r2 = checkCalc(await calculate(r), 5, r.draftVersionId),
        again = await calculation(r2);
      assert.notEqual(r2.calculationVersionId, r.calculationVersionId);
      assert.deepEqual(again.input, first.input);
      assert.deepEqual(again.result, first.result);
      assert.equal(again.inputDigest, first.inputDigest);
      assert.equal(again.calculationOrdinal, 3);
      await verifyCalculationNative(r2, again, manager, [2, 0]);
      await noMutation(r2, async () =>
        assert.deepEqual(
          checkCalc(await calculate(b, manager, key), 4, b.draftVersionId),
          r,
        ),
      );
      assert.equal(
        (await root(r2)).currentCalculationVersionId,
        r2.calculationVersionId,
      );
      assert.deepEqual(await calculation(r), first);
      const bFull = await readFull(b),
        oldBinding = occ(bFull, o1).bindingId!,
        next = checkAck(
          await saveA02(f, r2, manager, [rebind(o1, oldBinding), unknown(o2)]),
          6,
        );
      assert.equal((await root(next)).currentCalculationVersionId, null);
      assert.equal((await readFull(next)).version, 3);
      const n = checkCalc(await calculate(next), 7, next.draftVersionId),
        partial = await calculation(n);
      assert.equal(partial.result!.state, 'INCOMPLETE');
      assert.deepEqual(
        partial.result!.lines[0]!.result!.targetExtension,
        exactPair('315', '44'),
      );
      assert.equal(partial.result!.lines[1]!.result, null);
      assert.equal(partial.result!.scope.exactCost, null);
      assert.equal(
        partial.result!.lines[0]!.receiptRef,
        first.result!.lines[0]!.receiptRef,
      );
      await verifyCalculationNative(n, partial, manager, [1, 1]);
      assert.deepEqual(await calculation(r), first);
      assert.deepEqual(await calculation(r2), again);
      sealCase(
        'EXACT_FRACTION_PARTIAL_POINTER_GENERATION_HISTORY_PRIVATE_PROJECTIONS',
      );
    });
    it('closed native auth, malformed input, evidence mismatch, synthetic currentness and stale source denial', async () => {
      const { f, b } = await setupChosen(),
        anon = new StaffAgent('anonymous'),
        body = { draftVersionRef: b.draftVersionId };
      await noMutation(b, async () => {
        error(
          await anon.request('POST', calcPath(b.id), {
            body,
            csrf: null,
            headers: { 'If-Match': '"2"', 'Idempotency-Key': randomUUID() },
          }),
          401,
          'AUTH_REQUIRED',
        );
        error(
          await manager.web.request('POST', calcPath(b.id), {
            body,
            csrf: null,
            headers: { 'If-Match': '"2"', 'Idempotency-Key': randomUUID() },
          }),
          403,
          'CSRF_INVALID',
        );
        error(
          await manager.web.request('POST', calcPath(b.id), {
            body,
            origin: 'https://example.invalid',
            headers: { 'If-Match': '"2"', 'Idempotency-Key': randomUUID() },
          }),
          403,
          'ORIGIN_FORBIDDEN',
        );
        error(
          await manager.web.request('POST', calcPath(b.id), {
            body,
            headers: { 'If-Match': 'W/"2"', 'Idempotency-Key': randomUUID() },
          }),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await manager.web.write(calcPath(b.id), body, 2, 'not-a-uuid'),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await rawHeaderDuplicate(
            manager,
            calcPath(b.id),
            body,
            randomUUID(),
            2,
          ),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await manager.web.request('POST', calcPath(b.id), {
            raw:
              '{"draftVersionRef":"' +
              b.draftVersionId +
              '","draftVersionRef":"' +
              b.draftVersionId +
              '"}',
            headers: { 'If-Match': '"2"', 'Idempotency-Key': randomUUID() },
          }),
          400,
          'VALIDATION_ERROR',
        );
        for (const bad of [
          { ...body, amount: '1' },
          { ...body, actorId: manager.id },
          { ...body, state: 'CALCULATED' },
          { ...body, algorithmVersion: 'forged' },
          { ...body, ready: true },
        ])
          error(
            await calculate(b, manager, randomUUID(), bad),
            400,
            'VALIDATION_ERROR',
          );
        error(await calculate(b, viewer), 403, 'FORBIDDEN');
        error(await calculate(b, other), 403, 'FORBIDDEN');
        error(
          await limitedManager.web.request('GET', route + '/' + b.id),
          404,
          'NOT_FOUND',
        );
        error(
          await calculate(b, manager, randomUUID(), {
            draftVersionRef: randomUUID(),
          }),
          409,
          'VERSION_CONFLICT',
        );
        error(await calculate({ ...b, version: 1 }), 409, 'VERSION_CONFLICT');
        error(
          await manager.web.request('GET', calcPath(b.id)),
          404,
          'NOT_FOUND',
        );
      });
      const lf = await makeA02(legacyManager),
        la = await createA02(lf, legacyManager),
        lb = checkAck(await saveA02(lf, la, legacyManager, bothChoices(lf)), 2);
      await noMutation(lb, async () =>
        error(await calculate(lb, legacyManager), 403, 'FORBIDDEN'),
      );
      const mf = await makeA02(calcActionOnly),
        ma = await createA02(mf, calcActionOnly);
      await noMutation(ma, async () =>
        error(await calculate(ma, calcActionOnly), 403, 'FORBIDDEN'),
      );
      const fresh = await makeA02(),
        a = await createA02(fresh),
        [o1, o2] = fresh.occurrences,
        c = choiceA02(o1, fresh.a02Offers[0]);
      await noMutation(a, async () => {
        for (const field of [
          'unitEvidenceRef',
          'billingEvidenceRef',
          'amountBasisEvidenceRef',
          'fxEvidenceRef',
          'offerRef',
          'offerRevisionRef',
        ])
          error(
            await saveA02(fresh, a, manager, [
              { ...c, [field]: randomUUID() },
              unknown(o2),
            ]),
            409,
            'VERSION_CONFLICT',
          );
        error(
          await saveA02(fresh, a, manager, [
            { ...c, quotedAmount: '99999' },
            unknown(o2),
          ]),
          400,
          'VALIDATION_ERROR',
        );
        error(
          await saveA02(fresh, a, manager, [c, c]),
          400,
          'VALIDATION_ERROR',
        );
        error(await saveA02(fresh, a, manager, [c]), 400, 'VALIDATION_ERROR');
      });
      // Source/current basis/profile/policy flags change without rewriting raw dates.
      for (const field of [
        'is_current',
        'supplier_active',
        'offer_active',
        'match_current',
      ]) {
        await fixture.query(
          'UPDATE m5dev.fixture_a02_offer_revision SET ' +
            field +
            '=false WHERE revision_ref=$1',
          [f.a02Offers[0].revisionRef],
        );
        await noMutation(b, async () =>
          error(await calculate(b), 409, 'VERSION_CONFLICT'),
        );
        await fixture.query(
          'UPDATE m5dev.fixture_a02_offer_revision SET ' +
            field +
            '=true WHERE revision_ref=$1',
          [f.a02Offers[0].revisionRef],
        );
      }
      for (const [table, id] of [
        ['fixture_a02_policy', f.policyId],
        ['fixture_basis', f.basisId],
        ['fixture_seller_profile', f.profileId],
      ]) {
        await fixture.query(
          'UPDATE m5dev.' + table + ' SET is_current=false WHERE id=$1',
          [id],
        );
        await noMutation(b, async () =>
          error(await calculate(b), 409, 'VERSION_CONFLICT'),
        );
        await fixture.query(
          'UPDATE m5dev.' + table + ' SET is_current=true WHERE id=$1',
          [id],
        );
      }
      await sqlDenied(
        fixture,
        'UPDATE m5dev.fixture_a02_offer_revision SET expires_at=clock_timestamp(),cutoff_at=clock_timestamp() WHERE revision_ref=$1',
        [f.a02Offers[0].revisionRef],
      );
      await sqlDenied(
        fixture,
        'UPDATE m5dev.fixture_a02_offer_revision SET fx_valid_until=clock_timestamp() WHERE revision_ref=$1',
        [f.a02Offers[0].revisionRef],
      );
      const good = checkCalc(await calculate(b), 3, b.draftVersionId);
      golden(await calculation(good));
      sealCase('AUTH_CSRF_CLOSED_DTO_SEALED_EVIDENCE_AND_STALE_SOURCE_DENIAL');
    });
    it('native concurrent calculate OCC, exact idempotency, same-draft new intent, stale history and fresh replay scope', async () => {
      const { f, b } = await setupChosen(),
        k1 = randomUUID(),
        k2 = randomUUID(),
        before = await state();
      const raced = await Promise.all([
        calculate(b, manager, k1),
        calculate(b, manager, k2),
      ]);
      assert.deepEqual(raced.map((r) => r.status).sort(), [200, 409]);
      error(
        raced.find((r) => r.status === 409)!,
        409,
        'VERSION_CONFLICT',
      );
      const first = checkCalc(
        raced.find((r) => r.status === 200)!,
        3,
        b.draftVersionId,
      );
      await expectDelta(before, {
        calculations: 1,
        calcLines: 2,
        calcScopes: 1,
        calcCommands: 1,
        successes: 1,
      });
      const key = randomUUID(),
        pre = await state(),
        same = await Promise.all([
          calculate(first, manager, key),
          calculate(first, manager, key),
        ]),
        next = checkCalc(same[0]!, 4, first.draftVersionId);
      assert.deepEqual(checkCalc(same[1]!, 4, first.draftVersionId), next);
      await expectDelta(pre, {
        calculations: 1,
        calcLines: 2,
        calcScopes: 1,
        calcCommands: 1,
        successes: 1,
      });
      const history = await calculation(next);
      await noMutation(next, async () =>
        error(
          await calculate(first, manager, key, {
            draftVersionRef: randomUUID(),
          }),
          409,
          'IDEMPOTENCY_KEY_REUSED',
        ),
      );
      await fixture.query(
        'UPDATE m5dev.fixture_a02_offer_revision SET is_current=false WHERE revision_ref=$1',
        [f.a02Offers[0].revisionRef],
      );
      await noMutation(next, async () => {
        assert.deepEqual(
          checkCalc(
            await calculate(first, manager, key),
            4,
            first.draftVersionId,
          ),
          next,
        );
        error(await calculate(next), 409, 'VERSION_CONFLICT');
      });
      assert.deepEqual(await calculation(next), history);
      await reassign(f, manager2);
      await noMutation(next, async () =>
        error(await calculate(first, manager, key), 403, 'FORBIDDEN'),
      );
      assert.deepEqual(await calculation(next, manager2), history);
      sealCase('NATIVE_CALC_OCC_EXACT_IDEMPOTENCY_STALE_AND_FRESH_REPLAY_AUTH');
    });
    it('post-guard revocation/reassignment winners, inverse native fences and source/FX expiry after held locks', async () => {
      const rev = await setupChosen(raceActor),
        rg = await armGate(raceActor, calcPath(rev.b.id)),
        before = await state(),
        pending = calculate(rev.b, raceActor);
      try {
        await waitFor(rg.reached, 'A02 guard reached');
        ok(await revoke(raceActor), 200);
      } finally {
        rg.release();
      }
      error(await pending, 401, 'AUTH_REQUIRED');
      assert.deepEqual(await state(), before);
      const assignment = await setupChosen(),
        ag = await armGate(manager, calcPath(assignment.b.id)),
        pre = await state(),
        ap = calculate(assignment.b);
      try {
        await waitFor(ag.reached, 'A02 assignment guard reached');
        await reassign(assignment.f, manager2);
      } finally {
        ag.release();
      }
      error(await ap, 403, 'FORBIDDEN');
      assert.deepEqual(await state(), pre);
      const inverse = await setupChosen(secondRaceActor),
        hold = await connect(fixtureUri, 'a02-qa-held-revoke');
      try {
        await a02Installer.assertA02FixtureTarget(hold, a02Receipt);
        await hold.query('BEGIN');
        const pid = Number(
          (await queryOne(hold, 'SELECT pg_backend_pid() AS pid')).pid,
        );
        await hold.query(
          'SELECT revision_ref FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1 FOR UPDATE',
          [inverse.f.a02Offers[0].revisionRef],
        );
        const w = calculate(inverse.b, secondRaceActor),
          writer = await blockedBy(pid),
          r = revoke(secondRaceActor);
        try {
          await blockedBy(writer);
        } finally {
          await hold.query('COMMIT');
        }
        checkCalc(await w, 3, inverse.b.draftVersionId);
        ok(await r, 200);
      } finally {
        await hold.query('ROLLBACK').catch(() => undefined);
        await closeClient(hold);
      }
      const wf = await setupChosen(),
        sourceHold = await connect(fixtureUri, 'a02-qa-assignment-source'),
        assignConn = await connect(ownerUri, 'a02-qa-assignment-contender');
      try {
        await a02Installer.assertA02FixtureTarget(sourceHold, a02Receipt);
        await proveOwner(assignConn);
        await sourceHold.query('BEGIN');
        const sp = Number(
            (await queryOne(sourceHold, 'SELECT pg_backend_pid() AS pid')).pid,
          ),
          ap = Number(
            (await queryOne(assignConn, 'SELECT pg_backend_pid() AS pid')).pid,
          );
        await sourceHold.query(
          'SELECT revision_ref FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1 FOR UPDATE',
          [wf.f.a02Offers[0].revisionRef],
        );
        const key = randomUUID(),
          writing = calculate(wf.b, manager, key),
          writer = await blockedBy(sp),
          reassigning = assignConn.query(
            'UPDATE inquiry SET assigned_manager_user_id=$2,version=version+1 WHERE id=$1',
            [wf.f.inquiryId, manager2.id],
          );
        try {
          assert.equal(await blockedBy(writer), ap);
        } finally {
          await sourceHold.query('COMMIT');
        }
        const winner = checkCalc(await writing, 3, wf.b.draftVersionId);
        assert.equal((await reassigning).rowCount, 1);
        await noMutation(winner, async () =>
          error(await calculate(wf.b, manager, key), 403, 'FORBIDDEN'),
        );
        golden(await calculation(winner, manager2));
      } finally {
        await sourceHold.query('ROLLBACK').catch(() => undefined);
        await closeClient(sourceHold);
        await closeClient(assignConn);
      }
      // Independent immutable source and FX validity crossings: the real handler
      // blocks on the source row before the sole native decision sample.
      for (const which of ['source', 'fx'] as const) {
        const expiry = await currentStampAfter(4),
          x = await setupChosen(
            manager2,
            which === 'source'
              ? { sourceExpiry: expiry }
              : { fxExpiry: expiry },
          ),
          held = await connect(fixtureUri, 'a02-qa-held-' + which),
          column = which === 'source' ? 'expires_at' : 'fx_valid_until';
        try {
          await a02Installer.assertA02FixtureTarget(held, a02Receipt);
          await held.query('BEGIN');
          const p = Number(
            (await queryOne(held, 'SELECT pg_backend_pid() AS pid')).pid,
          );
          await held.query(
            'SELECT revision_ref FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1 FOR UPDATE',
            [x.f.a02Offers[0].revisionRef],
          );
          const pre = await state(),
            w = calculate(x.b, manager2);
          await blockedBy(p);
          assert.equal(
            (
              await queryOne(
                held,
                'SELECT clock_timestamp()<' +
                  column +
                  ' AS live FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1',
                [x.f.a02Offers[0].revisionRef],
              )
            ).live,
            true,
          );
          let crossed = false;
          for (let i = 0; i < 300; i++) {
            if (
              (
                await queryOne(
                  held,
                  'SELECT clock_timestamp()>=' +
                    column +
                    ' AS crossed FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=$1',
                  [x.f.a02Offers[0].revisionRef],
                )
              ).crossed === true
            ) {
              crossed = true;
              break;
            }
            await sleep(20);
          }
          assert(crossed, 'native expiry crossed while handler blocked');
          await held.query('COMMIT');
          error(await w, 409, 'VERSION_CONFLICT');
          assert.deepEqual(await state(), pre);
        } finally {
          await held.query('ROLLBACK').catch(() => undefined);
          await closeClient(held);
        }
      }
      sealCase(
        'REAL_POST_GUARD_REVOKE_REASSIGN_NATIVE_FENCES_SOURCE_AND_FX_EXPIRY',
      );
    });
    it('late calculation-line/scope/command/audit rollback, immutable native grants, actual process restart', async () => {
      const { b } = await setupChosen(manager2);
      let prior: Ack = b;
      let historical: Calculation | undefined,
        historicalAck: CalcAck | undefined;
      for (const table of [
        'calculation_line',
        'calculation_scope',
        'calculation_command_receipt',
        'audit_event',
      ] as const) {
        await proveOwner(owner);
        const target =
            table === 'audit_event' ? 'public.audit_event' : 'm5dev.' + table,
          condition =
            table === 'audit_event'
              ? "IF NEW.action='m5.costing.calculated' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'A02_QA_LATE_FAILURE'; END IF; RETURN NEW;"
              : "RAISE EXCEPTION 'A02_QA_LATE_FAILURE';";
        await owner.query(
          'CREATE FUNCTION m5dev.qa_a02_late_failure() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN ' +
            condition +
            ' END$$; CREATE TRIGGER qa_a02_late_failure BEFORE INSERT ON ' +
            target +
            ' FOR EACH ROW EXECUTE FUNCTION m5dev.qa_a02_late_failure()',
        );
        const key = randomUUID();
        try {
          await noMutation(prior, async () => {
            const r = await calculate(prior, manager2, key);
            if (table === 'audit_event') error(r, 503, 'AUDIT_UNAVAILABLE');
            else {
              assert([409, 503].includes(r.status));
              seen.negativeHttp++;
            }
          });
        } finally {
          await owner.query(
            'DROP TRIGGER qa_a02_late_failure ON ' +
              target +
              '; DROP FUNCTION m5dev.qa_a02_late_failure()',
          );
        }
        const a = checkCalc(
            await calculate(prior, manager2, key),
            prior.version + 1,
            prior.draftVersionId,
          ),
          r = await calculation(a, manager2);
        golden(r);
        await verifyCalculationNative(a, r, manager2, [2, 0]);
        if (!historical) {
          historical = r;
          historicalAck = a;
        }
        prior = a;
      }
      assert(historical && historicalAck);
      const pre = await state(),
        rootBefore = await rootNative(prior);
      for (const [table, column] of [
        ['calculation_version', 'input_digest'],
        ['calculation_line', 'line_snapshot'],
        ['calculation_scope', 'scope_snapshot'],
        ['calculation_command_receipt', 'request_digest'],
        ['a02_choice_receipt', 'receipt_snapshot'],
      ]) {
        await sqlDenied(
          nativeRuntime,
          'UPDATE m5dev.' + table + ' SET ' + column + '=' + column,
        );
        await sqlDenied(nativeRuntime, 'DELETE FROM m5dev.' + table);
      }
      await sqlDenied(nativeRuntime, 'TRUNCATE m5dev.calculation_version');
      await sqlDenied(
        nativeRuntime,
        'CREATE TEMP TABLE a02_qa_no_privilege(id int)',
      );
      await sqlDenied(
        nativeRuntime,
        'CREATE TABLE m5dev.a02_qa_no_privilege(id int)',
      );
      assert.deepEqual(await state(), pre);
      assert.deepEqual(await rootNative(prior), rootBefore);
      await closeApp();
      await startApp();
      assert.deepEqual(await calculation(historicalAck, manager2), historical);
      assert.equal(
        (await root(prior, manager2)).currentCalculationVersionId,
        (prior as CalcAck).calculationVersionId,
      );
      assert.deepEqual(await rootNative(prior), rootBefore);
      assert.deepEqual(await state(), pre);
      assert.deepEqual(
        await historicalA01(predecessor.fixture, predecessor.selected),
        predecessor.history,
      );
      sealCase(
        'LATE_LINE_SCOPE_COMMAND_AUDIT_ROLLBACK_RETRY_IMMUTABLE_GRANTS_RESTART',
      );
    });
  },
);
