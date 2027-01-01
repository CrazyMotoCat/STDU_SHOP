import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { browserInputs } from './lab-inputs.mjs';
import { publishReceipt } from './receipt-publish.mjs';

const guard = { check() {} };
const useTemp = async (testBody) => {
  const dir = await mkdtemp(join(tmpdir(), 'stdu-receipt-publish-test-'));
  try {
    await testBody(dir, join(dir, 'matrix-positive.json'));
  } finally {
    await rm(dir, { recursive: true });
  }
};

test('publishes the complete exclusive receipt and announces only after the stage disappears', () =>
  useTemp(async (dir, target) => {
    let announced = false;
    await publishReceipt(guard, target, 'proof', () => {
      announced = true;
    });
    expect(announced).toBe(true);
    expect(await readFile(target, 'utf8')).toBe('proof');
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['matrix-positive.json']);
  }));

test('a pre-existing final filename is not replaced or deleted and never announces', () =>
  useTemp(async (dir, target) => {
    await writeFile(target, 'foreign synthetic proof', {
      flag: 'wx',
      mode: 0o600,
    });
    const old = await stat(target, { bigint: true });
    let announced = false;
    await expect(
      publishReceipt(guard, target, 'other proof', () => {
        announced = true;
      }),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect(announced).toBe(false);
    expect(await readFile(target, 'utf8')).toBe('foreign synthetic proof');
    expect((await stat(target, { bigint: true })).ino).toBe(old.ino);
    expect(await readdir(dir)).toEqual(['matrix-positive.json']);
  }));

test('announcement failure rolls back only the exclusively created receipt', () =>
  useTemp(async (dir, target) => {
    await expect(
      publishReceipt(guard, target, 'proof', () => {
        throw new Error('test announcement failure');
      }),
    ).rejects.toThrow('test announcement failure');
    expect(await readdir(dir)).toEqual([]);
  }));

// Real self-contained subprocess; the stage writer waits for the actual signal
// after writing to the private stage, before the atomic publication step.
test.skipIf(process.platform !== 'linux')(
  'SIGTERM during receipt staging leaves no positive receipt or marker',
  () =>
    useTemp(async (dir, target) => {
      const moduleUrl = new URL('./receipt-publish.mjs', import.meta.url).href;
      const guardUrl = new URL('./owned-process.mjs', import.meta.url).href;
      const script = `import {publishReceipt} from ${JSON.stringify(moduleUrl)};import {interruptGuard} from ${JSON.stringify(guardUrl)};const guard=interruptGuard();try {await publishReceipt(guard,${JSON.stringify(target)},'proof',()=>console.log('FALSE_PASS'),async(file,value)=>{await file.writeFile(value);await new Promise((ok,bad)=>{const timeout=setTimeout(()=>bad(new Error('signal delivery timeout')),3000);guard.signal.addEventListener('abort',()=>{clearTimeout(timeout);ok();},{once:true});console.log('STAGED');});});process.exitCode=0;}catch{if(guard.signal.aborted){console.log('INTERRUPTED');process.exitCode=1;}else{process.exitCode=2;}}finally{guard.close();}`;
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', script],
        { env: browserInputs(), stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '',
        timer;
      const finished = once(child, 'close');
      try {
        await new Promise((ok, bad) => {
          timer = setTimeout(
            () => bad(new Error('Stage readiness deadline')),
            3000,
          );
          child.stdout.on('data', (b) => {
            out += b.toString();
            if (out.includes('STAGED')) ok();
          });
          child.once('error', bad);
          child.once('close', () =>
            bad(new Error('Child ended before stage readiness')),
          );
        });
        const staged = await readdir(dir);
        expect(staged).toHaveLength(1);
        expect(staged[0]).toMatch(
          /^\.matrix-positive\.json\.pending-[a-f0-9]{32}$/,
        );
        expect(await readFile(join(dir, staged[0]), 'utf8')).toBe('proof');
        expect(child.kill('SIGTERM')).toBe(true);
        const [code] = await finished;
        expect(code).toBe(1);
        expect(out).toContain('INTERRUPTED');
        expect(out).not.toContain('FALSE_PASS');
        expect(await readdir(dir)).toEqual([]);
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGTERM');
        await finished;
      }
    }),
  8000,
);
