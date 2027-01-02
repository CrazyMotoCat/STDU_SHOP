import { pathToFileURL } from 'node:url';
import { loadLocalEnv, requireFreePort, reportFailure } from './lib.mjs';
import { withHostApps } from './host-apps.mjs';
import {
  bindOrdinaryTarget,
  inspectOrdinaryTarget,
  operateOrdinaryTarget,
  pinnedCompose,
  resolveDockerTarget,
  assertDockerTarget,
} from './docker-target.mjs';

export const infraUp = () => operateOrdinaryTarget('infra-up');
export const composeUp = () => operateOrdinaryTarget('compose-up');

async function main() {
  if (process.argv[2] === 'doctor') {
    const { runComposeDoctor, doctorExitCode } =
      await import('./compose-doctor.mjs');
    const result = await runComposeDoctor();
    console.log(JSON.stringify(result));
    process.exitCode = doctorExitCode(result.status);
    return;
  }
  loadLocalEnv();
  switch (process.argv[2]) {
    case 'infra-up':
      await infraUp();
      break;
    case 'infra-stop':
      await operateOrdinaryTarget('infra-stop');
      break;
    case 'compose-up':
      await composeUp();
      break;
    case 'compose-stop':
      await operateOrdinaryTarget('compose-stop');
      break;
    case 'status': {
      const target = await resolveDockerTarget();
      await assertDockerTarget(target);
      await pinnedCompose(target, ['ps']);
      break;
    }
    case 'target-inspect':
      console.log(JSON.stringify(await inspectOrdinaryTarget(), null, 2));
      break;
    case 'target-bind':
      if (process.argv.length !== 5 || process.argv[3] !== '--confirm')
        throw new Error(
          'Use target-inspect and explicitly confirm its exact fingerprint.',
        );
      await bindOrdinaryTarget(process.argv[4]);
      console.log(
        'Local preserve/start/stop target receipt bound; no Docker mutation.',
      );
      break;
    case 'dev': {
      for (const port of [3000, 3001, 8000]) await requireFreePort(port);
      await infraUp();
      console.log(
        'Starting host apps. Ctrl+C stops apps; pnpm infra:stop stops the dependencies.',
      );
      await withHostApps(() => new Promise(() => {}));
      break;
    }
    default:
      throw new Error('Unknown operations command.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(reportFailure);
