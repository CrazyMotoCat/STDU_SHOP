import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const boundary = fileURLToPath(new URL('./owned-process.py', import.meta.url));

// The detached supervisor is an OS-owned subreaper; never infer descendant
// cleanup from the command leader's exit or signal an unverified process group.
export function startOwned(
  command,
  args,
  options,
  graceMs = 5000,
  forceMs = 5000,
) {
  assert.equal(process.platform, 'linux');
  assert.ok([graceMs, forceMs].every((n) => Number.isSafeInteger(n) && n > 0));
  const p = spawn(
    'python3',
    [
      '-I',
      '-B',
      boundary,
      String(process.pid),
      String(graceMs / 1000),
      String(forceMs / 1000),
      command,
      ...args,
    ],
    { ...options, detached: true },
  );
  let result, spawnError, stopping;
  p.once('error', (error) => {
    spawnError = error;
  });
  const closed = new Promise((ok) =>
    p.once('close', (code, signal) => {
      result = { code, signal, error: spawnError?.message };
      ok(result);
    }),
  );
  const stop = () =>
    (stopping ??= (async () => {
      if (!result && p.pid && p.exitCode === null && p.signalCode === null)
        p.kill('SIGTERM');
      const exited = await Promise.race([
        closed,
        delay(graceMs + forceMs + 3000, null, { ref: false }),
      ]);
      if (
        !exited ||
        (p.pid && (exited.signal || exited.code === 125 || exited.error))
      ) {
        // Do not remove the lab or kill the reaper itself; its owned cleanup may
        // still be in progress. Do not retain open pipes forever on uncertainty.
        p.stdout?.destroy();
        p.stderr?.destroy();
        p.unref();
        throw new Error('Owned process cleanup not confirmed');
      }
      return exited;
    })());
  return { p, closed, stop };
}

// An interrupt is a failed run, even if a command happens to return zero.
// First signal requests cleanup; repeated normal interrupts cannot bypass it.
export function interruptGuard(onInterrupt = () => {}) {
  const controller = new AbortController();
  let uncertain = false;
  const handlers = new Map(
    ['SIGINT', 'SIGTERM'].map((sig) => [
      sig,
      () => {
        if (!controller.signal.aborted) {
          controller.abort(new Error('Interrupted by ' + sig));
          onInterrupt();
        }
      },
    ]),
  );
  for (const [sig, handler] of handlers) process.on(sig, handler);
  return {
    signal: controller.signal,
    uncertain: () => uncertain,
    markUncertain: () => {
      uncertain = true;
    },
    check: () => controller.signal.throwIfAborted(),
    close: () => {
      for (const [sig, handler] of handlers) process.off(sig, handler);
    },
  };
}

// Outer build/stand invocations also wait for verified descendant teardown.
// The inner lab gets a longer cooperative grace for its own bounded teardown.
export async function runOwned(
  command,
  args,
  options,
  guard,
  { graceMs = 5000, forceMs = 5000, timeoutMs = 240000 } = {},
) {
  guard.check();
  const child = startOwned(command, args, options, graceMs, forceMs);
  let tail = '';
  child.p.stdout?.on('data', (b) => {
    process.stdout.write(b);
    tail = (tail + b).slice(-20000);
  });
  const interrupt = () => {
    void child.stop().catch(() => {});
  };
  guard.signal.addEventListener('abort', interrupt, { once: true });
  let timer;
  try {
    const timedOut = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Owned command deadline exceeded')),
        timeoutMs,
      );
    });
    const result = await Promise.race([child.closed, timedOut]);
    guard.check();
    assert.ok(
      result.code === 0 && !result.error && !result.signal,
      'Owned command failed: ' + (result.code ?? result.signal ?? 'startup'),
    );
    return tail;
  } finally {
    clearTimeout(timer);
    guard.signal.removeEventListener('abort', interrupt);
    await child.stop().catch((e) => {
      guard.markUncertain();
      throw e;
    });
  }
}

// Browser.close must be acknowledged, not merely requested. The outer lab
// boundary is the backup for a stuck Playwright driver; keep lab files on any
// close uncertainty, including an exhausted finite deadline.
export function browserCloser(browser, onUncertain, timeoutMs = 15000) {
  let closing;
  return () =>
    (closing ??= (async () => {
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => browser.close()),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Browser cleanup deadline exceeded')),
              timeoutMs,
            );
          }),
        ]);
      } catch (e) {
        onUncertain();
        throw e;
      } finally {
        clearTimeout(timer);
      }
    })());
}

// A positive receipt must come after cleanup, including interrupts that arrive
// while cleanup's asynchronous filesystem operations are still in flight.
export async function publishAfterCleanup(guard, cleanup, publish) {
  await cleanup();
  guard.check();
  // The publisher checks again after staging and synchronously commits its
  // receipt/announcement. No post-commit check can retroactively fail it.
  await publish();
}
