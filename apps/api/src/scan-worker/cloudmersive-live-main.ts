import { scanLiveSynthetic } from './cloudmersive-live.js';

const reportReason =
  process.argv[3] === '--diagnose'
    ? (reason: string) => process.stderr.write(reason + '\n')
    : undefined;

void scanLiveSynthetic(process.argv[2] ?? '', reportReason)
  .then((outcome) => {
    process.stdout.write(outcome + '\n');
    if (outcome !== 'CLEAN_VERIFIED') process.exitCode = 1;
  })
  .catch(() => {
    process.stderr.write(
      'SEC-API-03 refused or failed. Check the local runbook and campaign state.\n',
    );
    process.exitCode = 1;
  });
