import { readConfig } from './config.js';

export const startupNestOptions = {
  // Retain Nest's normal startup and runtime logs on success, but do not
  // flush raw initialization/bind exceptions on a fatal startup failure.
  abortOnError: false,
  bufferLogs: true,
  autoFlushLogs: false,
} as const;

interface StartupApp {
  init(): Promise<unknown>;
  listen(port: number, host: string): Promise<unknown>;
  flushLogs(): void;
}

type StartupFailure =
  'API_CONFIG_FAILED' | 'API_INIT_FAILED' | 'API_LISTEN_FAILED';

export async function startApi(
  env: NodeJS.ProcessEnv,
  createApp: () => Promise<StartupApp>,
): Promise<StartupFailure | null> {
  let failure: StartupFailure = 'API_CONFIG_FAILED';
  try {
    const { port, host } = readConfig(env);
    failure = 'API_INIT_FAILED';
    const app = await createApp();
    await app.init();
    failure = 'API_LISTEN_FAILED';
    await app.listen(port, host);
    app.flushLogs();
    return null;
  } catch {
    // The returned code describes the failed phase without retaining any
    // raw driver exception, settings value, or user-controlled text.
    return failure;
  }
}
