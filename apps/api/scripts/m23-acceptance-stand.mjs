import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer as httpsServer } from 'node:https';
import { request as upstreamRequest } from 'node:http';
import selfsigned from 'selfsigned';
import { createRequire } from 'node:module';
import { createServer, connect } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { root } from '../../../scripts/lib.mjs';
import { withProcesses } from '../../../scripts/process-lifecycle.mjs';

// withProcesses merges child overrides into its environment. Explicitly unset
// everything outside the executable/OS allowlist, including arbitrary unknown
// connector/provider variables. Windows Job's child inherits the filtered env.
export function m23CleanEnv(extra = {}) {
  const allowed = new Set([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TMP',
    'TEMP',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'RAYON_NUM_THREADS',
    'UV_THREADPOOL_SIZE',
    'XDG_RUNTIME_DIR',
    'XDG_CACHE_HOME',
    'LD_LIBRARY_PATH',
  ]);
  return {
    ...Object.fromEntries(
      Object.entries(process.env).map(([k, v]) => [
        k,
        allowed.has(k.toUpperCase()) ? v : undefined,
      ]),
    ),
    ...extra,
  };
}
export function m23CleanDirectEnv(extra = {}) {
  return Object.fromEntries(
    Object.entries(m23CleanEnv(extra)).filter(([, v]) => v !== undefined),
  );
}

// Two disjoint browser contexts on one real HTTPS origin. Forward application
// traffic only to this stand's loopback Next/Nest processes; no response mocks.
export async function withM23Browsers(api, cookies, visit) {
  const web = resolve(root, 'apps/web');
  if (
    (await readdir(web)).some((n) =>
      /^\.env(?:\.(?:local|development|production|test)(?:\.local)?)?$/.test(n),
    )
  )
    throw new Error(
      'Refusing to load a local Next environment file; use a clean test worktree.',
    );
  const next = createRequire(resolve(web, 'package.json')).resolve(
    'next/dist/bin/next',
  );
  const port = await reservePort();
  const nextOrigin = 'http://127.0.0.1:' + port;
  const origin = process.env.R1_009A_WEB_ORIGIN;
  if (
    !/^https:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(api)
  )
    throw new Error('Expected only disposable loopback HTTP(S) origins');
  const cert = await selfsigned.generate(
    [{ name: 'commonName', value: '127.0.0.1' }],
    { days: 1, keySize: 2048 },
  );
  const proxy = httpsServer(
    { key: cert.private, cert: cert.cert },
    (req, res) => {
      const path = req.url ?? '/';
      // Never let an absolute request URL select an upstream host.
      if (!path.startsWith('/') || path.startsWith('//')) {
        res.writeHead(400);
        res.end();
        return;
      }
      const upstream = new URL(
        path.startsWith('/v1/') || path.startsWith('/v2/') ? api : nextOrigin,
      );
      const forwarded = upstreamRequest(
        {
          hostname: upstream.hostname,
          port: upstream.port,
          path,
          method: req.method,
          headers: { ...req.headers, 'x-forwarded-proto': 'https' },
        },
        (reply) => {
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
        },
      );
      forwarded.once('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(forwarded);
    },
  );
  const upgrades = new Set();
  proxy.on('upgrade', (req, socket, head) => {
    // Only Next dev's own HMR channel; never forward to an arbitrary host.
    if (!req.url?.startsWith('/_next/')) {
      socket.destroy();
      return;
    }
    const upstream = connect(port, '127.0.0.1');
    for (const conn of [socket, upstream]) {
      upgrades.add(conn);
      conn.on('error', () => {
        upstream.destroy();
        socket.destroy();
      });
      conn.on('close', () => {
        upgrades.delete(conn);
        upstream.destroy();
        socket.destroy();
      });
    }
    upstream.once('connect', () => {
      upstream.write(
        `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
          req.rawHeaders.reduce(
            (out, v, i) => out + (i % 2 === 0 ? v + ': ' : v + '\r\n'),
            '',
          ) +
          '\r\n',
      );
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  });
  await new Promise((ok, fail) => {
    proxy.once('error', fail);
    proxy.listen(Number(new URL(origin).port), '127.0.0.1', ok);
  });
  try {
    await withProcesses(
      [
        {
          name: 'm23-web',
          command: process.execPath,
          args: [
            next,
            'dev',
            '--hostname',
            '127.0.0.1',
            '--port',
            String(port),
          ],
          cwd: web,
          capture: true,
          env: m23CleanEnv({
            APP_ENV: 'production',
            API_INTERNAL_URL: api,
            NEXT_PUBLIC_API_BASE_URL: '/',
            NEXT_TELEMETRY_DISABLED: '1',
            CATALOG_TEST_SITE_ENABLED: 'false',
          }),
        },
      ],
      async () => {
        const deadline = Date.now() + 90_000;
        for (;;) {
          if (
            await fetch(nextOrigin + '/catalog', {
              signal: AbortSignal.timeout(10_000),
            }).then(
              (r) => r.ok,
              () => false,
            )
          )
            break;
          if (Date.now() >= deadline)
            throw new Error('Owned guest storefront was not ready');
          await delay(200);
        }
        const browser = await chromium.launch({
          headless: true,
          env: m23CleanDirectEnv(),
        });
        try {
          const opts = {
            baseURL: origin,
            ignoreHTTPSErrors: true,
            viewport: { width: 1280, height: 900 },
          };
          const guest = await browser.newContext(opts),
            staff = await browser.newContext(opts);
          try {
            await staff.addCookies(
              cookies.map(([name, value]) => ({
                name,
                value,
                url: origin,
                httpOnly: true,
                secure: true,
                sameSite: 'Lax',
              })),
            );
            await visit(await guest.newPage(), await staff.newPage());
          } finally {
            await staff.close();
            await guest.close();
          }
        } finally {
          await browser.close();
        }
      },
    );
  } finally {
    for (const socket of upgrades) socket.destroy();
    proxy.closeAllConnections();
    await new Promise((ok) => proxy.close(ok));
  }
}

async function reservePort() {
  const reservation = createServer();
  await new Promise((ok, fail) => {
    reservation.once('error', fail);
    reservation.listen(0, '127.0.0.1', ok);
  });
  const port = reservation.address().port;
  await new Promise((ok, fail) =>
    reservation.close((e) => (e ? fail(e) : ok())),
  );
  return port;
}

// Both shipped fixtures contain only two valid rows. Exercise a third independent
// pending row without editing a shipped fixture, adding a source/adapter, or
// fabricating HTTP/worker/database output. A private copy of the exact extractor
// runs unmodified with only its synthetic input bytes changed. The worker's
// persisted raw bytes must match this input exactly, not just its row count.
export async function withThreeRowExtractor(directory, stage) {
  const ingestion = resolve(root, 'services/ingestion');
  const source = resolve(ingestion, 'src/ingestion');
  const relative = 'fixtures/supplier-offers.json';
  const shipped = await readFile(resolve(source, relative));
  const copied = resolve(directory, 'adapter', 'ingestion');
  await cp(source, copied, {
    recursive: true,
    filter: (path) => !path.endsWith('__pycache__'),
  });
  const rows = JSON.parse(shipped);
  if (rows.length !== 2)
    throw new Error(
      'Review the pinned two-row source before extending the synthetic corpus.',
    );
  rows.push({
    supplier_part_number: 'TEST-M23-0003',
    offer_name: 'TEST M23 undecided interface',
    manufacturer_name: 'TEST Instruments',
    original_part_number: 'TEST-CTRL-002',
    modification: 'B',
  });
  const bytes = Buffer.from(JSON.stringify(rows, null, 2) + '\n');
  await writeFile(resolve(copied, relative), bytes);
  const sourceHash = createHash('sha256').update(bytes).digest('hex');
  const port = await reservePort();
  const url = 'http://127.0.0.1:' + port;
  const python = resolve(
    ingestion,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  await withProcesses(
    [
      {
        name: 'm23-three-row-fastapi',
        command: python,
        env: m23CleanEnv({
          APP_ENV: 'production',
          SUPPLIER_INGESTION_TOKEN: process.env.SUPPLIER_INGESTION_TOKEN,
        }),
        args: [
          '-B',
          '-m',
          'uvicorn',
          'ingestion.main:app',
          '--app-dir',
          resolve(directory, 'adapter'),
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
          '--log-level',
          'warning',
        ],
        cwd: directory,
        capture: true,
      },
    ],
    async () => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        if (
          await fetch(url + '/health/live', {
            signal: AbortSignal.timeout(1000),
          }).then(
            (r) => r.ok,
            () => false,
          )
        )
          break;
        if (Date.now() >= deadline)
          throw new Error('Isolated three-row FastAPI did not start');
        await delay(100);
      }
      await stage(url, sourceHash);
    },
  );
  if (!(await readFile(resolve(source, relative))).equals(shipped))
    throw new Error('Shipped supplier fixture changed during synthetic run.');
}
