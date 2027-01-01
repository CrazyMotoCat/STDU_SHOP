import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyM1WebBrowser } from './m1-web-browser-proof.mjs';
import { verifyM1RealWebBrowser } from './m1-web-real-proof.mjs';
import {
  publishM1RealReceipt,
  verifiedRunnerReceiptPath,
  verifyM1RealImageReceipt,
} from './m1-web-real-receipt.mjs';
import {
  proof,
  proofLabel,
  runLabel,
  validContainerIdentity,
  validImageIdentity,
  unconfirmedCreation,
} from './m1-web-resource-identity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const endpoint = 'unix:///var/run/docker.sock';
const run = randomUUID();
const tag = 'stdu-m1-web-proof:' + run;
const name = 'stdu-m1-web-proof-' + run;
const commit = process.env.GITHUB_SHA ?? '';
const controller = new AbortController();
let buildChild;
let directory;
let daemon;
let intent = false;
let ledger = { run, tag, name, endpoint, commit, state: 'NEW' };

function invoke(args) {
  const result = spawnSync('docker', ['--host', endpoint, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: 'pipe',
    timeout: 30000,
  });
  if (result.error || result.signal || result.status === null)
    throw new Error('Docker command did not finish: ' + args[0]);
  return result;
}
function command(args) {
  const result = invoke(args);
  if (result.status !== 0)
    throw new Error('Docker command failed: ' + args[0] + ' ' + args[1]);
  return result.stdout.trim();
}
function inspect(kind, id) {
  const result = invoke([kind, 'inspect', id]);
  if (result.status !== 0) {
    const absent = [
      'Error response from daemon: No such ' + kind + ': ' + id,
      'Error: No such ' + kind + ': ' + id,
      'Error: No such object: ' + id,
      'Error response from daemon: No such object: ' + id,
    ];
    if (absent.includes(result.stderr.trim())) return null;
    throw new Error('Cannot inspect owned ' + kind + '.');
  }
  const parsed = JSON.parse(result.stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error('Ambiguous Docker identity.');
  return parsed[0];
}
function daemonId() {
  const id = command(['info', '--format', '{{.ID}}']);
  if (!id) throw new Error('Cannot identify the local Docker daemon.');
  return id;
}
function sameDaemon() {
  if (daemonId() !== daemon)
    throw new Error('Docker daemon changed; resources retained.');
}
function checkpoint(state, extra = {}) {
  ledger = { ...ledger, ...extra, state };
  const path = join(directory, 'ledger.json');
  writeFileSync(path + '.tmp', JSON.stringify(ledger, null, 2), {
    mode: 0o600,
  });
  renameSync(path + '.tmp', path);
}
function recordedFile(name, pattern) {
  const value = readFileSync(join(directory, name), 'utf8').trim();
  if (!pattern.test(value))
    throw new Error('Invalid Docker creation receipt; resources retained.');
  return value;
}
function imageByLedger() {
  const tagged = inspect('image', tag);
  if (!ledger.image) {
    if (
      tagged ||
      (existsSync(join(directory, 'image.iid')) &&
        inspect('image', recordedFile('image.iid', /^sha256:[0-9a-f]{64}$/)))
    )
      throw new Error('Image creation unconfirmed; retained.');
    return null;
  }
  const image = inspect('image', ledger.image);
  if (!image && !tagged) return null;
  if (!validImageIdentity(image, ledger) || tagged?.Id !== ledger.image)
    throw new Error('Image identity is not exclusive; retained.');
  return image;
}
function containerByLedger() {
  const named = inspect('container', name);
  if (!ledger.container) {
    if (
      named ||
      (existsSync(join(directory, 'container.cid')) &&
        inspect('container', recordedFile('container.cid', /^[0-9a-f]{64}$/)))
    )
      throw new Error('Container creation unconfirmed; retained.');
    return null;
  }
  const container = inspect('container', ledger.container);
  if (!container && !named) return null;
  if (
    !validContainerIdentity(container, ledger) ||
    named?.Id !== ledger.container
  )
    throw new Error('Container identity is not exclusive; retained.');
  return container;
}
function cleanup() {
  sameDaemon();
  if (unconfirmedCreation(ledger))
    throw new Error('Creation intent has no confirmed receipt; retained.');
  // Check BOTH identities before removing either. Never adopt a resource
  // solely because its name or labels match an unconfirmed creation.
  const image = imageByLedger();
  const container = containerByLedger();
  if (container && !image)
    throw new Error('Container image is unconfirmed; retained.');
  if (container) {
    sameDaemon();
    if (!containerByLedger()) throw new Error('Container changed; retained.');
    if (container.State.Running)
      command(['container', 'stop', '--time', '10', ledger.container]);
    sameDaemon();
    if (!containerByLedger()) throw new Error('Container changed; retained.');
    command(['container', 'rm', ledger.container]);
    if (inspect('container', ledger.container) || inspect('container', name))
      throw new Error('Container cleanup not confirmed.');
  }
  if (image) {
    const users = command([
      'container',
      'ls',
      '-aq',
      '--no-trunc',
      '--filter',
      'ancestor=' + ledger.image,
    ]);
    if (users) throw new Error('Image still used by a container; retained.');
    sameDaemon();
    if (!imageByLedger()) throw new Error('Image changed; retained.');
    command(['image', 'rm', '--no-prune', ledger.image]);
    if (inspect('image', tag) || inspect('image', ledger.image))
      throw new Error(
        'Image cleanup not confirmed; remaining identity retained.',
      );
  }
  sameDaemon();
  if (
    inspect('container', name) ||
    inspect('image', tag) ||
    (ledger.container && inspect('container', ledger.container)) ||
    (ledger.image && inspect('image', ledger.image))
  )
    throw new Error('Final resource absence not confirmed.');
  sameDaemon();
  checkpoint('CLEANUP_CONFIRMED');
  console.log('M1_WEB_IMAGE_CLEANUP_CONFIRMED');
  // The sanitized receipt remains in RUNNER_TEMP and in the hosted log.
  console.log('M1_WEB_IMAGE_LEDGER ' + JSON.stringify(ledger));
}
function interrupt(signal) {
  if (controller.signal.aborted) return;
  controller.abort(new Error('Web proof interrupted: ' + signal));
  if (buildChild) {
    buildChild.kill('SIGTERM');
    const timer = setTimeout(() => buildChild?.kill('SIGKILL'), 10000);
    timer.unref();
  }
}
process.on('SIGINT', () => interrupt('SIGINT'));
process.on('SIGTERM', () => interrupt('SIGTERM'));
function active() {
  controller.signal.throwIfAborted();
}

async function buildImage() {
  active();
  const args = [
    '--host',
    endpoint,
    'build',
    '--file',
    'apps/web/Dockerfile',
    '--iidfile',
    join(directory, 'image.iid'),
    '--tag',
    tag,
    '--label',
    runLabel + '=' + run,
    '--label',
    proofLabel + '=' + proof,
    '--build-arg',
    'STDU_WEB_COOKIE_PROFILE=https',
    '--build-arg',
    'NEXT_PUBLIC_API_BASE_URL=/',
    '.',
  ];
  await new Promise((resolve, reject) => {
    buildChild = spawn('docker', args, { cwd: root, stdio: 'inherit' });
    const timer = setTimeout(() => interrupt('build deadline'), 35 * 60 * 1000);
    buildChild.once('error', (error) => {
      clearTimeout(timer);
      buildChild = null;
      reject(error);
    });
    buildChild.once('close', (code) => {
      clearTimeout(timer);
      buildChild = null;
      if (code === 0 && !controller.signal.aborted) resolve();
      else reject(new Error('Owned web image build did not complete.'));
    });
  });
}

if (
  process.platform !== 'linux' ||
  process.env.GITHUB_ACTIONS !== 'true' ||
  process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  !process.env.RUNNER_TEMP ||
  !/^[0-9a-f]{40}$/.test(commit)
)
  throw new Error(
    'Web image proof requires an exact SHA on a GitHub-hosted Linux runner.',
  );
const git = (args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  }).trim();
if (git(['rev-parse', 'HEAD']) !== commit || git(['status', '--porcelain']))
  throw new Error('Web image proof requires the clean exact checked-out SHA.');

const [receiptMode, receiptPath, ...extraArgs] = process.argv.slice(2);
if (receiptMode !== '--real-receipt' || extraArgs.length || !receiptPath)
  throw Error('Missing private real HTTPS receipt path');
verifiedRunnerReceiptPath(receiptPath, process.env.RUNNER_TEMP);
const tree = git(['rev-parse', 'HEAD^{tree}']);
let failure, realProof;
try {
  daemon = daemonId();
  if (inspect('image', tag) || inspect('container', name))
    throw new Error('The one-time proof names already exist.');
  directory = mkdtempSync(join(process.env.RUNNER_TEMP, 'stdu-m1-web-'));
  checkpoint('IMAGE_INTENT', { daemon });
  intent = true;
  sameDaemon();
  await buildImage();
  active();
  const imageId = recordedFile('image.iid', /^sha256:[0-9a-f]{64}$/);
  if (
    !validImageIdentity(inspect('image', imageId), {
      ...ledger,
      image: imageId,
    }) ||
    inspect('image', tag)?.Id !== imageId
  )
    throw new Error('Built image receipt does not match the exclusive tag.');
  checkpoint('IMAGE_CONFIRMED', { image: imageId });
  sameDaemon();
  checkpoint('CONTAINER_INTENT');
  command([
    'container',
    'create',
    '--cidfile',
    join(directory, 'container.cid'),
    '--name',
    name,
    '--label',
    runLabel + '=' + run,
    '--label',
    proofLabel + '=' + proof,
    '--publish',
    '127.0.0.1::3000',
    '--env',
    'COOKIE_PROFILE=https',
    '--env',
    'NEXT_PUBLIC_API_BASE_URL=/',
    '--env',
    'API_INTERNAL_URL=http://127.0.0.1:3001',
    imageId,
  ]);
  const containerId = recordedFile('container.cid', /^[0-9a-f]{64}$/);
  if (
    !validContainerIdentity(inspect('container', containerId), {
      ...ledger,
      container: containerId,
    }) ||
    inspect('container', name)?.Id !== containerId
  )
    throw new Error(
      'Created container receipt does not match the exclusive name.',
    );
  checkpoint('CONTAINER_CONFIRMED', { container: containerId });
  active();
  sameDaemon();
  command(['container', 'start', containerId]);
  const container = containerByLedger();
  const binding = container?.NetworkSettings?.Ports?.['3000/tcp'];
  if (
    !container?.State?.Running ||
    binding?.length !== 1 ||
    binding[0].HostIp !== '127.0.0.1' ||
    !/^\d+$/.test(binding[0].HostPort)
  )
    throw new Error('Expected one loopback-only web binding.');
  const port = Number(binding[0].HostPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid owned web binding');
  checkpoint('CONTAINER_RUNNING', { webPort: port });
  const verifyLiveWeb = () => {
    sameDaemon();
    if (!imageByLedger()) throw Error('Owned web image no longer confirmed');
    const current = containerByLedger();
    const bound = current?.NetworkSettings?.Ports?.['3000/tcp'];
    if (
      !current?.State?.Running ||
      bound?.length !== 1 ||
      bound[0].HostIp !== '127.0.0.1' ||
      Number(bound[0].HostPort) !== port
    )
      throw Error('Owned web binding changed');
  };
  const invalid = invoke([
    'container',
    'exec',
    '--env',
    'COOKIE_PROFILE=loopback',
    '--env',
    'NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3001',
    containerId,
    'node',
    '/app/web-build-profile.mjs',
    '--runtime',
    '/app/web-build-profile.json',
  ]);
  if (
    invalid.status !== 1 ||
    !invalid.stderr.includes('Invalid web API build/runtime profile')
  )
    throw new Error('Runtime profile mismatch was not rejected.');
  const deadline = Date.now() + 90000;
  let ready = false;
  while (Date.now() < deadline) {
    active();
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/staff', {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      /* bounded startup polling */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('Owned web container did not become ready.');
  await verifyM1WebBrowser(port, { signal: controller.signal });
  active();
  checkpoint('BROWSER_VERIFIED');
  console.log(
    'M1_WEB_HTTPS_PROOF PASS built image and synthetic same-origin staff browser flow',
  );
  verifyLiveWeb();
  realProof = await verifyM1RealWebBrowser(port, {
    sha: commit,
    tree,
    daemon,
    signal: controller.signal,
  });
  active();
  verifyLiveWeb();
  checkpoint('REAL_BROWSER_VERIFIED');
} catch (error) {
  failure = error;
}
if (intent) {
  try {
    cleanup();
  } catch (error) {
    checkpoint('CLEANUP_BLOCKED', {
      previousState: ledger.state,
      cleanupReason: error.message,
    });
    console.error('M1_WEB_IMAGE_CLEANUP_BLOCKED ' + error.message);
    console.error('M1_WEB_IMAGE_LEDGER ' + JSON.stringify(ledger));
    failure ??= error;
  }
}
if (failure) throw failure;
active();
const receipt = verifyM1RealImageReceipt(
  {
    ...realProof,
    image: {
      run: ledger.run,
      daemon: ledger.daemon,
      image: ledger.image,
      container: ledger.container,
      webPort: ledger.webPort,
      cleanup: ledger.state === 'CLEANUP_CONFIRMED' ? 'CONFIRMED' : 'BLOCKED',
    },
  },
  commit,
  tree,
);
publishM1RealReceipt(receiptPath, receipt, active, (marker) =>
  console.log(marker),
);
