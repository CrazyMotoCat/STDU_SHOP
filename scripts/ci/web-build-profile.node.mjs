import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  validWebBuildProfile,
  validWebRuntimeProfile,
} from '../../apps/web/scripts/web-build-profile.mjs';

test('container build profiles accept only local loopback or exact same-origin HTTPS', () => {
  for (const [profile, base] of [
    ['loopback', 'http://127.0.0.1:3001'],
    ['loopback', 'http://127.0.0.1:38001'],
    ['https', '/'],
  ])
    assert.equal(validWebBuildProfile(profile, base), true);
  for (const [profile, base] of [
    ['https', 'http://127.0.0.1:3001'],
    ['https', '//other.example'],
    ['https', 'https://other.example'],
    ['https', '/api'],
    ['https', ''],
    ['loopback', 'http://localhost:3001'],
    ['loopback', 'http://127.0.0.1:65536'],
    ['loopback', 'http://user:secret@127.0.0.1:3001'],
    ['loopback', '/'],
    ['unknown', '/'],
    [undefined, '/'],
  ])
    assert.equal(validWebBuildProfile(profile, base), false, String(profile));
});

test('runtime refuses a different profile or public base from the built client', () => {
  assert.equal(
    validWebRuntimeProfile(
      'loopback',
      'http://127.0.0.1:3001',
      '',
      'http://127.0.0.1:3001',
    ),
    true,
  );
  assert.equal(validWebRuntimeProfile('https', '/', 'https', '/'), true);
  for (const args of [
    ['loopback', 'http://127.0.0.1:3001', 'https', 'http://127.0.0.1:3001'],
    ['https', '/', '', '/'],
    ['https', '/', 'https', 'http://127.0.0.1:3001'],
    ['https', '/', 'https', undefined],
    ['unknown', '/', 'unknown', '/'],
  ])
    assert.equal(validWebRuntimeProfile(...args), false);
});

test('the Docker image validates before build and startup, and Compose binds both profiles', () => {
  const docker = readFileSync(
    new URL('../../apps/web/Dockerfile', import.meta.url),
    'utf8',
  );
  const compose = readFileSync(
    new URL('../../infra/compose/compose.yaml', import.meta.url),
    'utf8',
  );
  const build = docker.indexOf('web-build-profile.mjs --build');
  const next = docker.indexOf('pnpm --filter @stdu/web build');
  assert.ok(build >= 0 && next > build);
  assert.match(docker, /web-build-profile\.mjs --runtime/);
  const web = compose.slice(
    compose.indexOf('  web:\n'),
    compose.indexOf('\nnetworks:'),
  );
  assert.match(web, /STDU_WEB_COOKIE_PROFILE: \$\{COOKIE_PROFILE:/);
  assert.match(
    web,
    /NEXT_PUBLIC_API_BASE_URL: \$\{NEXT_PUBLIC_API_BASE_URL:-http:\/\/127\.0\.0\.1:3001\}/,
  );
  assert.match(web, /COOKIE_PROFILE: \$\{COOKIE_PROFILE:/);
  const runtime = web.slice(web.indexOf('    environment:'));
  assert.match(
    runtime,
    /NEXT_PUBLIC_API_BASE_URL: \$\{NEXT_PUBLIC_API_BASE_URL:-http:\/\/127\.0\.0\.1:3001\}/,
  );
});

test('runtime reads the root-owned build receipt, not mutable built-profile env', async (t) => {
  const { mkdtempSync, rmSync, statSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'stdu-web-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'receipt.json');
  const script = new URL(
    '../../apps/web/scripts/web-build-profile.mjs',
    import.meta.url,
  );
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [script.pathname, ...args], {
      env,
      encoding: 'utf8',
    });
  assert.equal(
    run(['--write-receipt', 'loopback', 'http://127.0.0.1:3001', file]).status,
    0,
  );
  assert.equal(statSync(file).mode & 0o222, 0);
  assert.equal(run(['--write-receipt', 'https', '/', file]).status, 1);
  assert.equal(
    run(['--runtime', file], {
      COOKIE_PROFILE: 'loopback',
      NEXT_PUBLIC_API_BASE_URL: 'http://127.0.0.1:3001',
    }).status,
    0,
  );
  const tampered = run(['--runtime', file], {
    COOKIE_PROFILE: 'https',
    NEXT_PUBLIC_API_BASE_URL: '/',
    STDU_WEB_BUILT_PROFILE: 'https',
    STDU_WEB_BUILT_API_BASE_URL: '/',
  });
  assert.equal(tampered.status, 1);
  assert.doesNotMatch(tampered.stderr, /38961/);
  assert.equal(run(['--runtime', join(dir, 'missing')]).status, 1);
});
