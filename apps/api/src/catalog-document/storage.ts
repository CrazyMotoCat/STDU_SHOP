import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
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
export interface LedgerDescriptor {
  readonly key: string;
  readonly sha256: Buffer;
  readonly size: number;
}
export type LedgerClassification = 'COMMITTED' | 'ABSENT' | 'UNKNOWN';
export type LedgerReconciliation =
  'COMMITTED_CLEANED' | 'ORPHAN_CLEANED' | 'RETAINED' | 'NO_LEDGER';
type Identity = { dev: bigint; ino: bigint };
type RecoveryFile = {
  fd: FileHandle;
  path: string;
  stat: BigIntStats;
};
const canonicalUint64 = /^(0|[1-9][0-9]{0,19})$/;
const maxUint64 = (1n << 64n) - 1n;
const LEDGER_MAX_BYTES = 512;
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const sameRecoveryContent = (a: BigIntStats, b: BigIntStats) =>
  a.isFile() &&
  b.isFile() &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.uid === b.uid &&
  a.mode === b.mode &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs;
const sameRecoveryFile = (a: BigIntStats, b: BigIntStats) =>
  sameRecoveryContent(a, b) && a.nlink === b.nlink && a.ctimeNs === b.ctimeNs;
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
  private async recoveryPath(path: string): Promise<BigIntStats | undefined> {
    try {
      return await lstat(path, { bigint: true });
    } catch (e) {
      if (absent(e)) return undefined;
      throw e;
    }
  }
  private async recoveryOpen(path: string, mode: bigint) {
    const before = await this.recoveryPath(path);
    if (!before) return undefined;
    if (
      !before.isFile() ||
      before.uid !== BigInt(process.getuid!()) ||
      (before.mode & 0o7777n) !== mode
    )
      throw unavailable();
    const fd = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await fd.stat({ bigint: true });
      if (!sameRecoveryFile(before, stat)) throw unavailable();
      return { fd, path, stat } satisfies RecoveryFile;
    } catch (e) {
      await fd.close().catch(() => {});
      throw e;
    }
  }
  private async recoveryStable(file: RecoveryFile) {
    const actual = await this.recoveryPath(file.path);
    if (
      !actual ||
      !sameRecoveryFile(file.stat, actual) ||
      !sameRecoveryFile(file.stat, await file.fd.stat({ bigint: true }))
    )
      throw unavailable();
  }
  private async recoveryMissing(path: string) {
    if (await this.recoveryPath(path)) throw unavailable();
  }
  private async recoveryRoot(dir: PinnedRoot) {
    await this.current(dir);
    const stat = await dir.fd.stat({ bigint: true });
    if (
      !stat.isDirectory() ||
      stat.uid !== BigInt(process.getuid!()) ||
      (stat.mode & 0o7777n) !== 0o700n ||
      stat.dev !== dir.identity.dev ||
      stat.ino !== dir.identity.ino
    )
      throw unavailable();
  }
  private async recoveryRead(
    file: RecoveryFile,
    max: number,
    consume: (bytes: Buffer) => void,
  ) {
    const size = Number(file.stat.size);
    if (!Number.isSafeInteger(size) || size < 1 || size > max)
      throw unavailable();
    const buffer = Buffer.alloc(Math.min(size, 65536));
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.fd.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset,
      );
      if (bytesRead <= 0) throw unavailable();
      consume(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if ((await file.fd.read(Buffer.alloc(1), 0, 1, size)).bytesRead !== 0)
      throw unavailable();
    await this.recoveryStable(file);
  }
  /** Explicit single-key recovery, never a startup sweep. The caller must hold
   * the exclusive DB transaction advisory lock through classification, cleanup
   * and completion (all normal uploads hold its shared counterpart). Only the
   * privately-owned pinned namespace is touched. Missing/uncertain proof is
   * retained. COMMITTED never removes the final document. */
  async reconcileLedger(
    key: string,
    classify: (descriptor: LedgerDescriptor) => Promise<LedgerClassification>,
  ): Promise<LedgerReconciliation> {
    if (typeof key !== 'string' || key.length !== 64 || !validKey.test(key))
      return 'RETAINED';
    let dir: PinnedRoot | undefined;
    let ledger: RecoveryFile | undefined;
    let stage: RecoveryFile | undefined;
    let final: RecoveryFile | undefined;
    try {
      dir = await this.root();
      const stagePath = join(dir.path, '.stage-' + key);
      const finalPath = join(dir.path, key);
      const ledgerPath = join(dir.path, '.ledger-' + key);
      ledger = await this.recoveryOpen(ledgerPath, 0o600n);
      if (!ledger) {
        await this.recoveryRoot(dir);
        await this.recoveryMissing(ledgerPath);
        return 'NO_LEDGER';
      }
      if (ledger.stat.nlink !== 1n) throw unavailable();
      const chunks: Buffer[] = [];
      await this.recoveryRead(ledger, LEDGER_MAX_BYTES, (part) =>
        chunks.push(Buffer.from(part)),
      );
      const raw = Buffer.concat(chunks).toString('utf8');
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw unavailable();
      const {
        version,
        key: ledgerKey,
        dev,
        ino,
        size,
        sha256,
      } = v as Record<string, unknown>;
      if (
        version !== 1 ||
        ledgerKey !== key ||
        typeof dev !== 'string' ||
        !canonicalUint64.test(dev) ||
        typeof ino !== 'string' ||
        !canonicalUint64.test(ino) ||
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > MAX_DOCUMENT ||
        typeof sha256 !== 'string' ||
        sha256.length !== 64 ||
        !validKey.test(sha256) ||
        raw !== JSON.stringify({ version: 1, key, dev, ino, size, sha256 })
      )
        throw unavailable();
      const identity = { dev: BigInt(dev), ino: BigInt(ino) };
      if (
        identity.dev.toString() !== dev ||
        identity.ino.toString() !== ino ||
        identity.dev > maxUint64 ||
        identity.ino > maxUint64 ||
        identity.ino === 0n ||
        identity.dev !== dir.identity.dev
      )
        throw unavailable();
      stage = await this.recoveryOpen(stagePath, 0o400n);
      final = await this.recoveryOpen(finalPath, 0o400n);
      const count = BigInt(Number(!!stage) + Number(!!final));
      const original = final ?? stage;
      if (!original) return 'RETAINED';
      for (const candidate of [stage, final]) {
        if (!candidate) continue;
        if (
          candidate.stat.dev !== identity.dev ||
          candidate.stat.ino !== identity.ino ||
          candidate.stat.size !== BigInt(size) ||
          candidate.stat.nlink !== count ||
          !sameRecoveryFile(original.stat, candidate.stat)
        )
          throw unavailable();
      }
      const digest = createHash('sha256');
      await this.recoveryRead(original, MAX_DOCUMENT, (part) => {
        digest.update(part);
      });
      const hash = Buffer.from(sha256, 'hex');
      if (!hash.equals(digest.digest())) throw unavailable();
      const stable = async () => {
        await this.recoveryRoot(dir!);
        await this.recoveryStable(ledger!);
        if (stage) await this.recoveryStable(stage);
        else await this.recoveryMissing(stagePath);
        if (final) await this.recoveryStable(final);
        else await this.recoveryMissing(finalPath);
        await this.recoveryRoot(dir!);
      };
      await stable();
      const decision = await classify(
        Object.freeze({ key, size, sha256: Buffer.from(hash) }),
      );
      if (
        (decision !== 'COMMITTED' && decision !== 'ABSENT') ||
        (decision === 'COMMITTED' && !final)
      )
        return 'RETAINED';
      // Recheck all fd/path identities after potentially blocking DB I/O. Only
      // the application service/authorized recovery may write in this 0700 root.
      await stable();
      if (stage) {
        await unlink(stage.path);
        await this.recoveryMissing(stagePath);
        await stage.fd.close();
        stage = undefined;
        if (final) {
          // The removal of our verified alias changes ctime and the link count.
          // Everything else must remain exact, including the final inode.
          const after = await final.fd.stat({ bigint: true });
          if (after.nlink !== 1n || !sameRecoveryContent(final.stat, after))
            throw unavailable();
          final.stat = after;
        }
        await stable();
      }
      if (decision === 'ABSENT' && final) {
        await unlink(final.path);
        await this.recoveryMissing(finalPath);
        await final.fd.close();
        final = undefined;
        await stable();
      }
      // Persist aliases first. If interrupted before removing the ledger, the
      // remaining proof is conservatively retained for a subsequent inspection.
      await dir.fd.sync();
      await stable();
      await unlink(ledger.path);
      await dir.fd.sync();
      await this.recoveryMissing(ledgerPath);
      await this.recoveryRoot(dir);
      return decision === 'COMMITTED' ? 'COMMITTED_CLEANED' : 'ORPHAN_CLEANED';
    } catch {
      return 'RETAINED';
    } finally {
      await stage?.fd.close().catch(() => {});
      await final?.fd.close().catch(() => {});
      await ledger?.fd.close().catch(() => {});
      await dir?.fd.close().catch(() => {});
    }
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
