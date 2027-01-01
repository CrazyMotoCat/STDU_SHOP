import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

// All writes are confined to the process-owned ephemeral lab. Product data is
// authored, submitted and published through the real staff HTTP boundary.
export const WEB = 'http://127.0.0.1:3000';
export const API = 'http://127.0.0.1:3001';
const legacyRead = ['catalog.references.read', 'catalog.products.read'];
const doc = 'catalog.products.documents.v2.';
export async function makeActor(db, labId, kind, isFull, hashPassword) {
  assert.match(labId, /^[0-9a-f]{16}$/);
  const marker = await db.query(
    'SELECT id,current_user AS owner,current_database() AS name FROM cat03_test_guard.lab_identity',
  );
  assert.deepEqual(marker.rows, [
    { id: labId, owner: 'lab_owner', name: 'stdu_cat03_test_' + labId },
  ]);
  const codes = {
    author: [
      ...legacyRead,
      'catalog.brands.write',
      'catalog.categories.write',
      'catalog.attributes.write',
      'catalog.products.write',
      'catalog.products.submit',
      ...(isFull ? [doc + 'read', doc + 'write'] : []),
    ],
    publisher: [
      ...legacyRead,
      'catalog.products.publish',
      ...(isFull ? [doc + 'read', doc + 'approve'] : []),
    ],
    staff: [...legacyRead, 'catalog.products.archive'],
    // Created only after a successful C in the optional terminal-proof profile.
    revoker: isFull
      ? ['catalog.products.read', doc + 'read', doc + 'revoke']
      : undefined,
  }[kind];
  const id = randomUUID(),
    role = randomUUID(),
    email = 'journey-' + kind + '-' + id + '@example.invalid',
    password = 'Journey ' + randomBytes(20).toString('hex') + '!';
  const hash = await hashPassword(password, email);
  await db.query('BEGIN');
  try {
    await db.query(
      "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state,password_change_required) VALUES($1,$2,$2,'M2 synthetic',$3,'ACTIVE',false)",
      [id, email, hash],
    );
    await db.query(
      "INSERT INTO role(id,code,name,state) VALUES($1,$2,'M2 synthetic','ACTIVE')",
      [role, 'journey-' + role.slice(0, 8)],
    );
    const grants = await db.query(
      'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
      [role, codes],
    );
    assert.equal(
      grants.rowCount,
      codes.length,
      'Expected built-in permissions missing: ' + kind,
    );
    await db.query(
      'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$2)',
      [id, role],
    );
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }
  return { id, email, password };
}

export async function login(credentials) {
  const cookies = new Map();
  const client = {
    ...credentials,
    async request(method, path, body, headers = {}) {
      assert.match(path, /^\/v[12]\/staff\//);
      const h = new Headers({ Origin: WEB, ...headers });
      if (cookies.size)
        h.set('Cookie', [...cookies].map(([k, v]) => k + '=' + v).join('; '));
      const r = await fetch(API + path, {
        method,
        headers: h,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      for (const cookie of r.headers.getSetCookie()) {
        const pair = cookie.split(';')[0];
        const ix = pair.indexOf('=');
        if (ix > 0) {
          const k = pair.slice(0, ix),
            v = pair.slice(ix + 1);
          if (v) cookies.set(k, v);
          else cookies.delete(k);
        }
      }
      return r;
    },
    async json(method, path, body, mutate = false) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (mutate) headers['X-CSRF-Token'] = await this.csrf();
      const r = await this.request(
        method,
        path,
        body === undefined ? undefined : JSON.stringify(body),
        headers,
      );
      const text = await r.text();
      return {
        status: r.status,
        headers: r.headers,
        body: text ? JSON.parse(text) : {},
      };
    },
    async csrf() {
      const r = await this.json('GET', '/v1/staff/auth/csrf');
      assert.equal(r.status, 200);
      assert.match(r.body.data.token, /^[A-Za-z0-9_-]{43}$/);
      return r.body.data.token;
    },
  };
  const result = await client.json(
    'POST',
    '/v1/staff/auth/login',
    { email: credentials.email, password: credentials.password },
    true,
  );
  assert.equal(result.status, 200, 'Staff login: ' + result.body.code);
  return client;
}

export async function seedCatalog({
  labId,
  author,
  publisher,
  includeC = true,
}) {
  assert.match(labId, /^[0-9a-f]{16}$/);
  const prefix = 'journey-' + labId;
  async function write(client, path, body, status) {
    const r = await client.json(
      'POST',
      '/v1/staff/catalog/' + path,
      body,
      true,
    );
    assert.equal(
      r.status,
      status,
      path + ' ' + r.body.code + ' ' + JSON.stringify(r.body.errors ?? []),
    );
    return r.body.data;
  }
  const category = await write(
    author,
    'categories',
    { slug: prefix + '-category', name: 'Оборудование M2 ' + labId },
    201,
  );
  const brand = await write(
    author,
    'brands',
    { slug: prefix + '-brand', name: 'Марка M2 ' + labId },
    201,
  );
  const attribute = (code, label, unitCode, unitLabel) =>
    write(
      author,
      'attributes',
      {
        categoryId: category.id,
        code,
        label,
        unitCode,
        unitLabel,
        valueType: 'INTEGER',
        filterable: true,
        searchable: false,
        comparable: true,
      },
      201,
    );
  const current = await attribute(
    'rated_current',
    'Номинальный ток',
    'ampere',
    'А',
  );
  const frequency = await attribute(
    'rated_frequency',
    'Частота',
    'hertz',
    'Гц',
  );
  async function product(series, n, amps, hz) {
    const key = String(n).padStart(2, '0'),
      slug = prefix + '-' + series.toLowerCase() + '-' + key,
      sku = series === 'M2C' && n >= 25 ? '00017' : series + '-' + key,
      name = series + ' модификация ' + key;
    const attributes = [
      { attributeDefinitionId: current.id, valueType: 'INTEGER', value: amps },
    ];
    if (hz)
      attributes.push({
        attributeDefinitionId: frequency.id,
        valueType: 'INTEGER',
        value: hz,
      });
    const p = await write(
      author,
      'products',
      {
        slug,
        categoryId: category.id,
        brandId: brand.id,
        originalPartNumber: sku,
        displayName: name,
        manufacturerName: 'Synthetic M2',
        modification: key,
        attributes,
      },
      201,
    );
    await write(
      author,
      'products/' + p.id + '/submit',
      { expectedVersion: p.version },
      200,
    );
    const fresh = await publisher.json(
      'GET',
      '/v1/staff/catalog/products/' + p.id,
    );
    assert.equal(fresh.status, 200);
    const head = fresh.body.data;
    assert.ok(
      head.pendingRevisionId && head.publicationState === 'PENDING_REVIEW',
    );
    await write(
      publisher,
      'products/' + p.id + '/review',
      {
        expectedVersion: head.version,
        revisionId: head.pendingRevisionId,
        decision: 'PUBLISH',
      },
      200,
    );
    return { id: p.id, slug, sku, name, modification: key, amps, hz };
  }
  const b = {
    query: 'M2B',
    target: await product('M2B', 1, 100, null),
    survivor: await product('M2B', 2, 32, 50),
    replacement: await product('M2B', 3, 80, null),
  };
  let c;
  if (includeC) {
    const series = 'M2C';
    // Native UI minimum page size is 24. Ensure both exact target variants are on page 2.
    for (let i = 1; i <= 24; i++) await product(series, i, 50, null);
    c = {
      query: series,
      target: await product(series, 25, 100, null),
      survivor: await product(series, 26, 32, 50),
    };
  }
  return {
    category: {
      id: category.id,
      slug: prefix + '-category',
      name: 'Оборудование M2 ' + labId,
    },
    brand,
    b,
    c,
  };
}
