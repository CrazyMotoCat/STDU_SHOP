import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  unlink,
  type FileHandle,
} from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { StaffError } from '../identity/errors.js';

export const MAX_DOCUMENT = 20971520;
const validKey = /^[0-9a-f]{64}$/;
export interface PendingDocument {
  readonly key: string;
  readonly sha256: Buffer;
  readonly size: number;
  readonly receipt: object;
}
type Identity = { dev: bigint; ino: bigint };
type PinnedRoot = {
  fd: FileHandle;
  path: string;
  original: string;
  identity: Identity;
};
type Owned = {
  dir: PinnedRoot;
  stage: string;
  final: string;
  ledger: string;
  file?: Identity;
  proof?: Identity;
  linked: boolean;
};
type Reservation = {
  readVerified: (
    key: string,
    hash: Buffer | Uint8Array,
    size: number,
  ) => Promise<Buffer>;
  release: () => void;
};
const unavailable = () => new StaffError('DEPENDENCY_UNAVAILABLE');
@Injectable()
export class CatalogDocumentStorage {
  private static readers = 0;
  private readonly owned = new WeakMap<object, Owned>();
  /** Pin the actual privately-owned directory, not its mutable textual path.
   * Linux is the approved runtime. Unsupported directory-fd semantics fail closed. */
  private async root(create = false): Promise<PinnedRoot> {
    if (process.platform !== 'linux' || typeof process.getuid !== 'function')
      throw unavailable();
    const configured = process.env.FILE_STORAGE_ROOT?.trim();
    if (!configured) throw unavailable();
    const base = resolve(configured);
    if (create) await mkdir(base, { recursive: true, mode: 0o700 });
    const real = await realpath(base);
    const root = join(real, 'catalog-document-quarantine');
    if (create)
      await mkdir(root, { mode: 0o700 }).catch((e) => {
        if (e?.code !== 'EEXIST') throw e;
      });
    let fd: FileHandle | undefined;
    try {
      fd = await open(
        root,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      const st = await fd.stat({ bigint: true });
      const actual = await lstat(root, { bigint: true });
      if (
        !st.isDirectory() ||
        actual.isSymbolicLink() ||
        st.uid !== BigInt(process.getuid()) ||
        (st.mode & 0o777n) !== 0o700n ||
        actual.dev !== st.dev ||
        actual.ino !== st.ino
      )
        throw unavailable();
      const path = '/proc/self/fd/' + fd.fd;
      // Descendants are always resolved through this pinned directory handle.
      return {
        fd,
        path,
        original: root,
        identity: { dev: st.dev, ino: st.ino },
      };
    } catch {
      await fd?.close().catch(() => {});
      throw unavailable();
    }
  }
  private async current(dir: PinnedRoot) {
    const st = await lstat(dir.original, { bigint: true });
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      st.dev !== dir.identity.dev ||
      st.ino !== dir.identity.ino ||
      (st.mode & 0o777n) !== 0o700n
    )
      throw unavailable();
  }
  private async check(path: string, id: Identity) {
    const st = await lstat(path, { bigint: true });
    if (!st.isFile() || st.dev !== id.dev || st.ino !== id.ino)
      throw unavailable();
  }
  private async removeMatching(path: string, id: Identity) {
    try {
      await this.check(path, id);
      await unlink(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
    }
  }
  async stage(bytes: Buffer): Promise<PendingDocument> {
    if (
      !Buffer.isBuffer(bytes) ||
      bytes.length < 1 ||
      bytes.length > MAX_DOCUMENT
    )
      throw new StaffError('VALIDATION_ERROR');
    const dir = await this.root(true),
      key = randomBytes(32).toString('hex');
    const o: Owned = {
      dir,
      stage: join(dir.path, '.stage-' + key),
      final: join(dir.path, key),
      ledger: join(dir.path, '.ledger-' + key),
      linked: false,
    };
    let handle: FileHandle | undefined, log: FileHandle | undefined;
    try {
      handle = await open(
        o.stage,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      const st = await handle.stat({ bigint: true });
      o.file = { dev: st.dev, ino: st.ino };
      const sha256 = createHash('sha256');
      for (let i = 0; i < bytes.length; i += 65536) {
        const part = bytes.subarray(i, Math.min(i + 65536, bytes.length));
        let n = 0;
        while (n < part.length) {
          const v = await handle.write(part, n, part.length - n);
          if (v.bytesWritten <= 0) throw unavailable();
          n += v.bytesWritten;
        }
        sha256.update(part);
      }
      const hash = sha256.digest();
      await handle.chmod(0o400);
      await handle.sync();
      await handle.close();
      handle = undefined;
      // Never expose the staged file. Persist a descriptor-only ledger before the
      // exclusive final link; ambiguous DB commits retain evidence, not deletion.
      log = await open(
        o.ledger,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      const stat = await log.stat({ bigint: true });
      o.proof = { dev: stat.dev, ino: stat.ino };
      await log.writeFile(
        JSON.stringify({
          version: 1,
          key,
          dev: st.dev.toString(),
          ino: st.ino.toString(),
          size: bytes.length,
          sha256: hash.toString('hex'),
        }),
      );
      await log.sync();
      await log.close();
      log = undefined;
      await dir.fd.sync();
      const receipt = {};
      this.owned.set(receipt, o);
      return Object.freeze({ key, sha256: hash, size: bytes.length, receipt });
    } catch {
      await handle?.close().catch(() => {});
      await log?.close().catch(() => {});
      if (o.file) await this.removeMatching(o.stage, o.file).catch(() => {});
      if (o.proof) await this.removeMatching(o.ledger, o.proof).catch(() => {});
      await dir.fd.sync().catch(() => {});
      await dir.fd.close().catch(() => {});
      throw unavailable();
    }
  }
  private get(p: PendingDocument) {
    const o = this.owned.get(p.receipt);
    if (
      !o ||
      !validKey.test(p.key) ||
      basename(o.final) !== p.key ||
      !o.file ||
      !o.proof
    )
      throw unavailable();
    return o;
  }
  async commit(p: PendingDocument) {
    const o = this.get(p);
    try {
      await this.current(o.dir);
      await this.check(o.stage, o.file!);
      await this.check(o.ledger, o.proof!);
      await link(o.stage, o.final);
      o.linked = true;
      await this.check(o.final, o.file!);
      await o.dir.fd.sync();
      await this.current(o.dir);
    } catch {
      throw unavailable();
    }
  }
  private async close(p: PendingDocument, o: Owned) {
    this.owned.delete(p.receipt);
    await o.dir.fd.close().catch(() => {});
  }
  async finish(p: PendingDocument) {
    const o = this.get(p);
    try {
      if (!o.linked) throw unavailable();
      await this.check(o.final, o.file!);
      await this.removeMatching(o.stage, o.file!);
      await this.removeMatching(o.ledger, o.proof!);
      await o.dir.fd.sync();
    } finally {
      await this.close(p, o);
    }
  }
  async rollback(p: PendingDocument) {
    const o = this.get(p);
    try {
      if (o.linked) await this.removeMatching(o.final, o.file!);
      await this.removeMatching(o.stage, o.file!);
      await this.removeMatching(o.ledger, o.proof!);
      await o.dir.fd.sync();
    } finally {
      await this.close(p, o);
    }
  }
  /** DB cannot prove absence: retain the private file and ledger, close handles. */
  async abandon(p: PendingDocument) {
    const o = this.owned.get(p.receipt);
    if (o) await this.close(p, o);
  }
  private async readOnce(key: string, hash: Buffer | Uint8Array, size: number) {
    if (
      !validKey.test(key) ||
      hash.byteLength !== 32 ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MAX_DOCUMENT
    )
      throw unavailable();
    let fd: FileHandle | undefined, dir: PinnedRoot | undefined;
    try {
      dir = await this.root();
      fd = await open(
        join(dir.path, key),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const before = await fd.stat({ bigint: true });
      if (
        !before.isFile() ||
        before.size !== BigInt(size) ||
        before.uid !== BigInt(process.getuid!()) ||
        (before.mode & 0o777n) !== 0o400n
      )
        throw unavailable();
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await fd.read(
          bytes,
          offset,
          Math.min(size - offset, 65536),
          offset,
        );
        if (bytesRead <= 0) throw unavailable();
        offset += bytesRead;
      }
      const tail = await fd.read(Buffer.alloc(1), 0, 1, size);
      const after = await fd.stat({ bigint: true });
      if (
        tail.bytesRead !== 0 ||
        after.size !== BigInt(size) ||
        after.ino !== before.ino ||
        after.dev !== before.dev ||
        after.mtimeNs !== before.mtimeNs ||
        after.ctimeNs !== before.ctimeNs ||
        !createHash('sha256').update(bytes).digest().equals(Buffer.from(hash))
      )
        throw unavailable();
      return bytes;
    } catch {
      throw unavailable();
    } finally {
      await fd?.close().catch(() => {});
      await dir?.fd.close().catch(() => {});
    }
  }
  /** List checks only bounded descriptor availability, never claims a hash
   * verification. All binary responses independently read/verify the exact fd. */
  async assertAvailable(descriptors: readonly { key: string; size: number }[]) {
    if (descriptors.length > 100) throw unavailable();
    if (!descriptors.length) return;
    let dir: PinnedRoot | undefined;
    try {
      dir = await this.root();
      for (const d of descriptors) {
        if (
          !validKey.test(d.key) ||
          !Number.isSafeInteger(d.size) ||
          d.size < 1 ||
          d.size > MAX_DOCUMENT
        )
          throw unavailable();
        const fd = await open(
          join(dir.path, d.key),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const st = await fd.stat({ bigint: true });
          if (
            !st.isFile() ||
            st.size !== BigInt(d.size) ||
            st.uid !== BigInt(process.getuid!()) ||
            (st.mode & 0o777n) !== 0o400n
          )
            throw unavailable();
        } finally {
          await fd.close();
        }
      }
    } catch {
      throw unavailable();
    } finally {
      await dir?.fd.close().catch(() => {});
    }
  }
  /** Reservation remains held until the response or internal transfer is finished. */
  reserveRead(): Reservation {
    if (CatalogDocumentStorage.readers >= 4) throw unavailable();
    CatalogDocumentStorage.readers++;
    let live = true,
      read = false;
    return {
      readVerified: async (key, hash, size) => {
        if (!live || read) throw unavailable();
        read = true;
        return this.readOnce(key, hash, size);
      },
      release: () => {
        if (live) {
          live = false;
          CatalogDocumentStorage.readers--;
        }
      },
    };
  }
  /** Private broker convenience. A broker may instead hold reserveRead through transfer. */
  async readVerified(key: string, hash: Buffer | Uint8Array, size: number) {
    const r = this.reserveRead();
    try {
      return await r.readVerified(key, hash, size);
    } finally {
      r.release();
    }
  }
}
