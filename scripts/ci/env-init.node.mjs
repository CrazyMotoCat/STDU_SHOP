import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import test from 'node:test';

const root = new URL('../../', import.meta.url);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stdu-env-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  for (const name of ['env-init.mjs', 'lib.mjs'])
    copyFileSync(new URL('scripts/' + name, root), join(dir, 'scripts', name));
  copyFileSync(new URL('toolchain.json', root), join(dir, 'toolchain.json'));
  const file = join(dir, '.env.local');
  const run = () =>
    spawnSync(process.execPath, [join(dir, 'scripts/env-init.mjs')], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
  return { file, run };
}

test('existing quoted dotenv values are parsed without rewriting a complete file', (t) => {
  const { file, run } = fixture(t);
  const initial = [
    '# operator formatting is retained',
    'DATABASE_URL="postgresql://db.local/example"',
    'MIGRATION_DATABASE_URL="postgresql://db.local/example"',
    'STDU_RUNTIME_PASSWORD="test#password"',
    'STAFF_DATABASE_URL="postgresql://stdu_runtime:test%23password@127.0.0.1:5432/example"',
    'STAFF_COMPOSE_DATABASE_URL="postgresql://stdu_runtime:test%23password@postgres:5432/example"',
    'SESSION_HMAC_KEY=fixture',
    'RATE_LIMIT_KEY=fixture',
    'STAFF_ORIGINS="http://127.0.0.1:3000"',
    'COOKIE_PROFILE=loopback',
  ].join('\r\n'); // no trailing newline
  writeFileSync(file, initial);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(file, 'utf8'), initial);
  assert.doesNotMatch(result.stdout + result.stderr, /test#password/);
});

test('missing settings use parsed values and preserve original bytes', (t) => {
  const { file, run } = fixture(t);
  const initial =
    'DATABASE_URL="postgresql://db.local:15432/example"\r\nSTDU_RUNTIME_PASSWORD="test#password"\r\nSTAFF_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"';
  writeFileSync(file, initial);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const content = readFileSync(file, 'utf8');
  assert.ok(content.startsWith(initial + '\n'));
  const env = parseEnv(content);
  assert.equal(
    env.MIGRATION_DATABASE_URL,
    'postgresql://db.local:15432/example',
  );
  assert.equal(
    env.STAFF_DATABASE_URL,
    'postgresql://stdu_runtime:test%23password@127.0.0.1:15432/example',
  );
  assert.equal(env.STAFF_ORIGINS, 'http://127.0.0.1:3000');
  assert.equal(run().status, 0);
  assert.equal(readFileSync(file, 'utf8'), content);
});

test('invalid DSN fails without printing credentials or modifying the file', (t) => {
  const { file, run } = fixture(t);
  const initial = 'DATABASE_URL="secret-sentinel not a URL"\n';
  writeFileSync(file, initial);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid DATABASE_URL/);
  assert.doesNotMatch(result.stdout + result.stderr, /secret-sentinel/);
  assert.equal(readFileSync(file, 'utf8'), initial);
});

test('a legacy file without a database URL is not partially rewritten', (t) => {
  const { file, run } = fixture(t);
  const initial = 'POSTGRES_DB=example\n';
  writeFileSync(file, initial);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid DATABASE_URL/);
  assert.equal(readFileSync(file, 'utf8'), initial);
});
