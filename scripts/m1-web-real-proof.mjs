import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  withOwnedContainers,
  isolatedEnvironment,
  verifiedReceipt,
  runBoundedChild,
  linuxSupervisorPython,
} from '../apps/api/scripts/r1-002b-owned-containers.mjs';
import {
  backendWitness,
  verifyM1RealWorkload,
} from './m1-web-real-receipt.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const endpoint = 'unix:///var/run/docker.sock';
const subreaper = join(root, 'apps/api/scripts/r1_002b_subreaper.py');
const worker = join(root, 'apps/api/scripts/m1-web-real-workload.mjs');

// Called only by the existing hosted built-image proof while its exclusive
// image/container is alive. Reuse the reviewed R1-002B creation ledger,
// worker lease, Linux subreaper, tmpfs policy and exact-ID verified teardown.
export async function verifyM1RealWebBrowser(
  webPort,
  { sha, tree, daemon, signal },
) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.ok(
    !process.env.DOCKER_CONTEXT &&
      (!process.env.DOCKER_HOST || process.env.DOCKER_HOST === endpoint),
  );
  assert.ok(Number.isInteger(webPort) && webPort > 0 && webPort <= 65535);
  signal.throwIfAborted();
  const supervisor = linuxSupervisorPython(subreaper);
  const pgPassword = randomBytes(32).toString('base64url');
  const environment = isolatedEnvironment(process.env, {
    APP_ENV: 'development',
    DOCKER_HOST: endpoint,
    DOCKER_CONTEXT: undefined,
  });
  let prepared;
  const ledger = await withOwnedContainers({
    root,
    pgPassword,
    environment,
    workload: async ({ run, signal: ownedSignal, quiescent }) => {
      const combined = AbortSignal.any([signal, ownedSignal]);
      await runBoundedChild(
        {
          name: 'M1 HTTPS real staff user journey',
          command: supervisor.interpreter,
          args: [
            '-I',
            '-B',
            subreaper,
            root,
            run,
            process.execPath,
            worker,
            '--owned-workload',
            run,
            String(webPort),
            sha,
            tree,
          ],
          cwd: root,
          env: isolatedEnvironment(process.env, {
            ...environment,
            R1_002B_SYNTHETIC_PG_PASSWORD: pgPassword,
          }),
        },
        combined,
        () => quiescent(verifiedReceipt(root, run)),
      );
      combined.throwIfAborted();
      prepared = verifyM1RealWorkload(
        JSON.parse(
          readFileSync(
            join(
              root,
              '.local',
              'r1-002b-lab',
              run,
              'm1-web-real-workload.json',
            ),
            'utf8',
          ),
        ),
        { sha, tree, run, profile: 'built-image', webPort },
      );
    },
  });
  signal.throwIfAborted();
  assert.equal(ledger.target.endpoint, endpoint);
  assert.equal(ledger.target.daemon, daemon);
  assert.ok(prepared);
  return { workload: prepared, backend: backendWitness(ledger) };
}
