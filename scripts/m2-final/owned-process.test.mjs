import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import {
  startOwned,
  browserCloser,
  publishAfterCleanup,
} from './owned-process.mjs';
import { browserInputs } from './lab-inputs.mjs';

const env = browserInputs(),
  node = process.execPath;
const config = { env, stdio: ['ignore', 'pipe', 'pipe'] };
const moduleUrl = new URL('./owned-process.mjs', import.meta.url).href;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH') return false;
    throw e;
  }
};
// Harmless workers bound their own lifetime even if a regression prevents
// cleanup. The detached leaf ignores TERM and deliberately exits no signal group.
const leaf = `process.on('SIGTERM',()=>{});console.log('ready');setTimeout(()=>{},8000)`;
const leader = (exitEarly) =>
  `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{detached:true,stdio:['ignore','pipe','ignore']});c.stdout.once('data',()=>{console.log('LEAF:'+c.pid);${exitEarly ? 'process.exit(0);' : "process.on('SIGTERM',()=>{});setTimeout(()=>{},8000);"}})`;
async function readLeaf(child) {
  let out = '',
    timer;
  try {
    return await Promise.race([
      new Promise((resolve, reject) => {
        child.stdout.on('data', (b) => {
          out += b.toString();
          const m = out.match(/LEAF:(\d+)/);
          if (m) resolve(Number(m[1]));
        });
        child.once('error', reject);
        child.once('close', () =>
          reject(new Error('Probe ended before leaf readiness')),
        );
      }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Leaf readiness deadline')),
          3000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const linux = test.skipIf(process.platform !== 'linux');
linux(
  'verifies ordinary command completion and reaps a detached child after its leader exits',
  async () => {
    const ordinary = startOwned(
      node,
      ['-e', 'process.exit(0)'],
      config,
      100,
      1500,
    );
    expect((await ordinary.closed).code).toBe(0);
    await ordinary.stop();
    const owned = startOwned(node, ['-e', leader(true)], config, 150, 1500);
    try {
      const pid = await readLeaf(owned.p);
      expect((await owned.closed).code).toBe(124);
      expect(alive(pid)).toBe(false);
    } finally {
      await owned.stop();
    }
  },
  6000,
);

for (const sig of ['SIGINT', 'SIGTERM'])
  linux(
    'forwards ' +
      sig +
      ' to the owned boundary, reaps descendants and leaves a separate process alone',
    async () => {
      const script = `import {interruptGuard,runOwned} from ${JSON.stringify(moduleUrl)};const guard=interruptGuard();try {await runOwned(process.execPath,['-e',${JSON.stringify(leader(false))}],{env:process.env,stdio:['ignore','pipe','inherit']},guard,{graceMs:150,forceMs:1500,timeoutMs:10000});process.exitCode=0;}catch{process.exitCode=1;}finally{guard.close();}`;
      const outer = spawn(node, ['--input-type=module', '-e', script], config);
      const foreign = spawn(node, ['-e', 'setTimeout(()=>{},8000)'], config);
      const done = once(outer, 'close'),
        foreignDone = once(foreign, 'close');
      try {
        const pid = await readLeaf(outer);
        expect(outer.kill(sig)).toBe(true);
        const [code] = await Promise.race([
          done,
          delay(4000).then(() => {
            throw new Error('Owned interrupt did not complete');
          }),
        ]);
        expect(code).toBe(1);
        expect(alive(pid)).toBe(false);
        expect(foreign.exitCode).toBeNull();
        expect(alive(foreign.pid)).toBe(true);
      } finally {
        if (outer.exitCode === null && outer.signalCode === null)
          outer.kill('SIGTERM');
        if (foreign.exitCode === null && foreign.signalCode === null)
          foreign.kill('SIGTERM');
        await foreignDone;
        await done;
      }
    },
    10000,
  );

test('browser close rejection remains uncertain after repeat; the same close is awaited only once', async () => {
  let calls = 0,
    uncertain = 0;
  const close = browserCloser(
    {
      close: async () => {
        calls++;
        throw new Error('test close failure');
      },
    },
    () => {
      uncertain++;
    },
    100,
  );
  await expect(close()).rejects.toThrow('test close failure');
  await expect(close()).rejects.toThrow('test close failure');
  expect([calls, uncertain]).toEqual([1, 1]);
});
test('browser close deadline is a failure, never an acknowledged cleanup', async () => {
  let uncertain = false;
  const close = browserCloser(
    { close: () => new Promise(() => {}) },
    () => {
      uncertain = true;
    },
    20,
  );
  await expect(close()).rejects.toThrow('Browser cleanup deadline exceeded');
  expect(uncertain).toBe(true);
});

test('cleanup rejection or an interrupt during cleanup publishes no receipt', async () => {
  for (const fail of ['cleanup', 'interrupt']) {
    const controller = new AbortController();
    let published = false;
    await expect(
      publishAfterCleanup(
        { check: () => controller.signal.throwIfAborted() },
        async () => {
          if (fail === 'cleanup') throw new Error('test cleanup failure');
          await Promise.resolve();
          controller.abort(new Error('test interrupted during cleanup'));
        },
        async () => {
          published = true;
        },
      ),
    ).rejects.toThrow();
    expect(published).toBe(false);
  }
});

linux(
  'real SIGTERM arriving during asynchronous cleanup suppresses the final marker',
  async () => {
    const script = `import {interruptGuard,publishAfterCleanup} from ${JSON.stringify(moduleUrl)};const guard=interruptGuard();try {await publishAfterCleanup(guard,async()=>{const observed=new Promise((ok,bad)=>{const timer=setTimeout(()=>bad(new Error('signal delivery timeout')),1000);guard.signal.addEventListener('abort',()=>{clearTimeout(timer);ok();},{once:true});});process.kill(process.pid,'SIGTERM');await observed;},async()=>{console.log('FALSE_FINAL_PASS');});process.exitCode=0;}catch{if(guard.signal.aborted){console.log('INTERRUPTED');process.exitCode=1;}else{process.exitCode=2;}}finally{guard.close();}`;
    const child = spawn(node, ['--input-type=module', '-e', script], config);
    let out = '';
    child.stdout.on('data', (b) => (out += b.toString()));
    const done = once(child, 'close');
    try {
      const [code] = await Promise.race([
        done,
        delay(3000).then(() => {
          throw new Error('Finalizer interrupt not observed');
        }),
      ]);
      expect(code).toBe(1);
      expect(out).toContain('INTERRUPTED');
      expect(out).not.toContain('FALSE_FINAL_PASS');
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      await done;
    }
  },
  5000,
);
