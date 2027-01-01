import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createQuoteLabApp } from './server.js';

async function main() {
  if (process.argv.slice(2).join(' ') !== '--enable-synthetic-lab')
    throw new Error('Explicit --enable-synthetic-lab is required');
  const port = Number(process.env.QUOTE_LAB_PORT ?? '3107');
  if (!Number.isInteger(port) || (port !== 0 && port < 1024) || port > 65535)
    throw new Error('Invalid QUOTE_LAB_PORT');
  const engineerKey =
    process.env.QUOTE_LAB_ENGINEER_KEY ?? randomBytes(32).toString('base64url');
  const managerKey =
    process.env.QUOTE_LAB_MANAGER_KEY ?? randomBytes(32).toString('base64url');
  const dbPath =
    process.env.QUOTE_LAB_DB ?? resolve('.local/quote-lab/state.sqlite');
  const lab = await createQuoteLabApp({ dbPath, engineerKey, managerKey });
  try {
    await lab.app.listen(port, '127.0.0.1');
  } catch (error) {
    await lab.close();
    throw error;
  }
  console.log(`Synthetic quotation lab: ${await lab.app.getUrl()}`);
  if (!process.env.QUOTE_LAB_ENGINEER_KEY)
    console.log('TEST ENGINEER key:', engineerKey);
  if (!process.env.QUOTE_LAB_MANAGER_KEY)
    console.log('TEST MANAGER key:', managerKey);
  console.log(
    'Test-only keys are valid for this process. No real delivery is enabled.',
  );
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await lab.close();
    } catch {
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
main().catch(() => {
  console.error(
    'Quote lab could not start. Check the port, test keys and isolated DB path.',
  );
  process.exitCode = 1;
});
