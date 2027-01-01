import { startApi, startupNestOptions } from './startup.js';

void startApi(process.env, async () => {
  const { createApiApp } = await import('./app.factory.js');
  return createApiApp(startupNestOptions);
}).then((failure) => {
  if (failure) {
    // Startup failures are fatal even if a partially initialized provider
    // still has a socket or timer. Write the bounded marker before exit.
    process.exitCode = 1;
    const exit = () => process.exit(1);
    // Allow a normal stderr flush, but don't wait indefinitely for its
    // callback if a partially initialized provider keeps the process alive.
    setTimeout(exit, 1000).unref();
    process.stderr.once('error', exit);
    try {
      process.stderr.write(JSON.stringify({ code: failure }) + '\n', exit);
    } catch {
      exit();
    }
  }
});
