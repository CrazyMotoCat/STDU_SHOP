// Run only on the separately isolated scanner sidecar (no private volume or
// database credentials). The parser's own syscall/resource cage is mandatory.
// This client never exposes a public URL and performs one bounded lease cycle.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
const stop = new AbortController();
let cancelChild;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stop.abort();
    cancelChild?.();
  });
const timeoutSignal = (milliseconds) =>
  AbortSignal.any([stop.signal, AbortSignal.timeout(milliseconds)]);
const maxBytes = 20 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;
const marker = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const err = (reason) => ({
  verdict: 'ERROR',
  reason,
  parserVersion: null,
  qpdfVersion: null,
  avVersion: null,
  signatureSetFingerprint: null,
  signatureDbDate: null,
});
const forbidden = [
  'DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'STAFF_DATABASE_URL',
  'CAT03_SCANNER_DATABASE_URL',
  'FILE_STORAGE_ROOT',
  'STDU_RUNTIME_PASSWORD',
];
const sha = (data) => createHash('sha256').update(data).digest('hex');
async function child(args, input, timeout = 180_000) {
  return await new Promise((resolve, reject) => {
    const p = spawn(
      process.env.CAT03_SCANNER_PYTHON ?? 'python3',
      ['-m', 'catalog_document_scanner', ...args],
      {
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          PYTHONPATH: process.env.CAT03_SCANNER_PYTHONPATH ?? '',
          TZ: 'UTC',
          PYTHONUNBUFFERED: '1',
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    const chunks = [];
    let total = 0;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      p.kill('SIGKILL');
    };
    cancelChild = cancel;
    const timer = setTimeout(cancel, timeout);
    timer.unref();
    p.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2048) cancel();
      else chunks.push(chunk);
    });
    p.stdin.on('error', () => {});
    p.on('error', (e) => {
      clearTimeout(timer);
      if (cancelChild === cancel) cancelChild = undefined;
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (cancelChild === cancel) cancelChild = undefined;
      if (cancelled) {
        reject(new Error('SCANNER_INCOMPLETE'));
        return;
      }
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve({ code, result });
      } catch {
        reject(new Error('SCANNER_INCOMPLETE'));
      }
    });
    p.stdin.end(input);
  });
}
async function bounded(response, max) {
  const items = [];
  let total = 0;
  for await (const c of response.body ?? []) {
    const bytes = Buffer.from(c);
    total += bytes.length;
    if (total > max) throw new Error('BOUND');
    items.push(bytes);
  }
  return Buffer.concat(items);
}
async function cycle() {
  if (forbidden.some((name) => process.env[name]))
    throw new Error('SCANNER_ENV_FORBIDDEN');
  const token = process.env.CAT03_WORKER_TOKEN ?? '';
  const broker = Number(process.env.CAT03_PRIVATE_BROKER_PORT);
  const clamd = Number(process.env.CAT03_CLAMD_PORT);
  if (
    !hex.test(token) ||
    !Number.isInteger(broker) ||
    broker < 1024 ||
    broker > 65535 ||
    !Number.isInteger(clamd) ||
    clamd < 1 ||
    clamd > 65535 ||
    !process.env.CAT03_SCANNER_PYTHONPATH
  )
    throw new Error('SCANNER_CONFIG');
  const base = `http://127.0.0.1:${broker}/private/cat03`;
  const headers = { 'x-cat03-worker-token': token };
  const send = async (path, value, lease) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        ...(lease ? { 'x-cat03-lease-token': lease } : {}),
      },
      body: JSON.stringify(value),
      signal: timeoutSignal(190_000),
      redirect: 'error',
    });
  let probe;
  try {
    const result = await child(
      ['readiness', '--clamd-port', String(clamd)],
      undefined,
      15_000,
    );
    probe = result.code === 0 ? result.result : null;
  } catch {
    probe = null;
  }
  if (
    !probe ||
    !hex.test(probe.signatureSetFingerprint ?? '') ||
    typeof probe.signatureDbDate !== 'string'
  )
    probe = { signatureSetFingerprint: null, signatureDbDate: null };
  const ready = await send('/readiness', probe);
  if (!ready.ok) throw new Error('READINESS_UNAVAILABLE');
  const readyResult = JSON.parse((await bounded(ready, 2048)).toString());
  if (!readyResult.ready) {
    // Still ask the fenced DB claim procedure to recover an expired lease.
    // It cannot issue new work without fresh readiness.
    console.log('CAT03 readiness unavailable; recovery only');
  }
  const claim = await send('/claim', {});
  if (claim.status === 204) {
    console.log('CAT03 no eligible work claim');
    return;
  }
  if (!claim.ok) throw new Error('CLAIM_UNAVAILABLE');
  const job = JSON.parse((await bounded(claim, 2048)).toString());
  if (
    !marker.test(job.jobId ?? '') ||
    !hex.test(job.leaseToken ?? '') ||
    !hex.test(job.sha256 ?? '') ||
    !Number.isSafeInteger(job.sizeBytes) ||
    job.sizeBytes < 1 ||
    job.sizeBytes > maxBytes
  )
    throw new Error('CLAIM_INVALID');
  const leaseStarted = performance.now();
  const remaining = () =>
    Math.max(1, 180_000 - (performance.now() - leaseStarted));
  let result;
  try {
    const content = await fetch(`${base}/leases/${job.jobId}/content`, {
      headers: { ...headers, 'x-cat03-lease-token': job.leaseToken },
      redirect: 'error',
      signal: timeoutSignal(Math.min(30_000, remaining())),
    });
    if (
      !content.ok ||
      content.headers.get('content-type') !== 'application/octet-stream'
    )
      throw new Error('PRIVATE_CONTENT_UNAVAILABLE');
    const bytes = await bounded(content, maxBytes);
    if (bytes.length !== job.sizeBytes || sha(bytes) !== job.sha256) {
      result = err('BYTE_INTEGRITY_MISMATCH');
    } else {
      try {
        const scanned = await child(
          [
            'scan',
            '--size',
            String(bytes.length),
            '--sha256',
            job.sha256,
            '--clamd-port',
            String(clamd),
          ],
          bytes,
          remaining(),
        );
        result = scanned.code === 0 ? scanned.result : err('AV_INCOMPLETE');
      } catch {
        result = err('AV_INCOMPLETE');
      }
      if (bytes.length !== job.sizeBytes || sha(bytes) !== job.sha256)
        result = err('BYTE_INTEGRITY_MISMATCH');
    }
  } catch {
    result = err('BYTE_INTEGRITY_MISMATCH');
  }
  if (stop.signal.aborted) return;
  const finalized = await send(
    `/leases/${job.jobId}/finalize`,
    result,
    job.leaseToken,
  );
  if (finalized.status === 409) {
    console.log('CAT03 stale lease denied');
    return;
  }
  if (!finalized.ok) throw new Error('FINALIZE_UNAVAILABLE');
  console.log('CAT03 exact lease finalized');
}
async function main() {
  const args = process.argv.slice(2);
  if (
    args.length > 1 ||
    (args.length === 1 && !['--once', '--watch'].includes(args[0]))
  )
    throw new Error('SCANNER_CONFIG');
  const watch = args[0] === '--watch';
  do {
    try {
      await cycle();
    } catch (error) {
      if (stop.signal.aborted) break;
      if (!watch) throw error;
      console.error('CAT03 worker cycle unavailable; bounded retry poll');
    }
    if (!watch || stop.signal.aborted) break;
    try {
      await delay(30_000, undefined, { signal: stop.signal });
    } catch {
      break;
    }
  } while (!stop.signal.aborted);
}
main().catch(() => {
  console.error('CAT03 isolated worker cycle failed');
  process.exitCode = 1;
});
