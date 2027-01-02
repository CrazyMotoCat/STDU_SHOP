// Capability-like handles for process-owned fixture roots. Do not follow links.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
export const LIMIT = 16 * 1024 * 1024;
function name(n) {
  assert.match(n, /^[a-z0-9][a-z0-9.-]{0,80}$/);
  assert(!n.includes('..'));
}
function handle(path, parent) {
  parent?.check();
  const first = fs.lstatSync(path);
  const check = () => {
    parent?.check();
    const s = fs.lstatSync(path);
    assert(
      s.isDirectory() &&
        s.uid === process.getuid() &&
        (s.mode & 0o777) === 0o700 &&
        s.dev === first.dev &&
        s.ino === first.ino,
      'unsafe directory',
    );
  };
  check();
  return Object.freeze({ path, check });
}
export function temp(n) {
  name(n);
  return handle(fs.mkdtempSync('/tmp/stdu-rc09-' + n + '-'));
}
export function child(p, n) {
  name(n);
  p.check();
  const s = join(p.path, n);
  fs.mkdirSync(s, { mode: 0o700 });
  return handle(s, p);
}
export function names(p) {
  p.check();
  return fs.readdirSync(p.path).sort();
}
export function put(p, n, b) {
  name(n);
  p.check();
  assert(b.length <= LIMIT);
  const fd = fs.openSync(
    join(p.path, n),
    fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_NOFOLLOW |
      fs.constants.O_WRONLY,
    0o600,
  );
  try {
    fs.writeFileSync(fd, b);
  } finally {
    fs.closeSync(fd);
  }
}
export function get(p, n) {
  name(n);
  p.check();
  const fd = fs.openSync(
    join(p.path, n),
    fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY,
  );
  try {
    const s = fs.fstatSync(fd);
    assert(
      s.isFile() &&
        s.uid === process.getuid() &&
        (s.mode & 0o777) === 0o600 &&
        s.nlink === 1 &&
        s.size <= LIMIT,
      'unsafe private file',
    );
    const buf = Buffer.alloc(s.size);
    let pos = 0;
    while (pos < buf.length) {
      const count = fs.readSync(fd, buf, pos, buf.length - pos, null);
      assert(count > 0);
      pos += count;
    }
    assert.equal(fs.readSync(fd, Buffer.alloc(1), 0, 1, null), 0);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}
export function cleanup(root, children = []) {
  root.check();
  for (const d of children) d.check();
  fs.rmSync(root.path, { recursive: true });
  assert(!fs.existsSync(root.path));
}
