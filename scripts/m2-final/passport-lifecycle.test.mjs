// Isolated supervisor unit tests only; neither a scanner verdict nor a journey.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setInterval, clearInterval } from 'node:timers';
import { test } from 'vitest';
import { ownPassportProcess, passportCommands } from './passport-worker.mjs';
function fake(kill) {
  const p = Object.assign(new EventEmitter(), {
    pid: 12345,
    exitCode: null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: (s) => kill(s, p),
  });
  return p;
}
test('hard stop waits for actual close; repeated cleanup does not signal twice', async () => {
  const signals = [];
  const p = fake((s, child) => {
    signals.push(s);
    if (s === 'SIGKILL')
      setImmediate(() => {
        child.signalCode = s;
        child.emit('close', null, s);
      });
  });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const owned = ownPassportProcess(p, 15);
    await Promise.all([owned.close(), owned.close()]);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  } finally {
    clearInterval(keepAlive);
  }
});
test('a kill error without a close event is not confirmed cleanup', async () => {
  const signals = [];
  const p = fake((s, child) => {
    signals.push(s);
    child.emit('error', Error('simulated unacknowledged signal'));
  });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const owned = ownPassportProcess(p, 15);
    await assert.rejects(owned.close(), /Unconfirmed termination/);
    await assert.rejects(owned.close(), /Unconfirmed termination/);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  } finally {
    clearInterval(keepAlive);
  }
});

test.skipIf(process.platform !== 'linux')(
  'a real transient ignoring SIGTERM is killed after its expired deadline and actually closes',
  async () => {
    let child,
      banner = '';
    const commands = passportCommands((...args) => {
      child = spawn(...args);
      child.stdout.on('data', (v) => {
        banner += v;
      });
      return child;
    }, 75);
    try {
      // POSIX SIG_IGN survives exec; a single child with no forked grandchildren.
      await assert.rejects(
        commands.run(
          '/bin/sh',
          ['-c', "trap '' TERM; printf READY; exec /bin/sleep 30"],
          { env: { PATH: '/usr/bin:/bin' }, maxBuffer: 256, timeout: 500 },
        ),
        /deadline exceeded/,
      );
      assert.equal(banner, 'READY');
      assert.equal(child.signalCode, 'SIGKILL');
      assert.equal(commands.uncertain(), false);
    } finally {
      await commands.close();
    }
  },
  5000,
);

test('oversize output cannot be mistaken for success, and a normal bounded command works', async () => {
  const commands = passportCommands();
  try {
    const options = { env: {}, timeout: 5000, maxBuffer: 40 };
    assert.deepEqual(
      await commands.run(
        process.execPath,
        ['-e', "process.stdout.write('OK')"],
        options,
      ),
      { stdout: 'OK', stderr: '' },
    );
    await assert.rejects(
      commands.run(
        process.execPath,
        ['-e', "process.stdout.write('x'.repeat(41))"],
        options,
      ),
      /output exceeded bound/,
    );
  } finally {
    await commands.close();
  }
});

test('unconfirmed transient retains both errors, blocks new jobs and cannot report good cleanup', async () => {
  const signals = [];
  const commands = passportCommands(
    () =>
      fake((s, child) => {
        signals.push(s);
        child.emit('error', Error('simulated unavailable close'));
      }),
    15,
  );
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(
      commands.run('test', [], { env: {}, maxBuffer: 50, timeout: 10 }),
      (e) =>
        e instanceof AggregateError &&
        e.cause?.message === 'PASSPORT command deadline exceeded' &&
        e.errors.some((x) => x.message.includes('Unconfirmed termination')),
    );
    assert.equal(commands.uncertain(), true);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    await assert.rejects(
      commands.run('test', [], { env: {}, maxBuffer: 50, timeout: 10 }),
      /supervisor is unavailable/,
    );
    await assert.rejects(commands.close(), /cleanup not confirmed/);
  } finally {
    clearInterval(keepAlive);
  }
});
