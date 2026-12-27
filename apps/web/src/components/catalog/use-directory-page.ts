'use client';

import { useRef, useState } from 'react';
import type { ApiResult } from '../../lib/catalog/api';
import type { DirectoryPage } from '../../lib/catalog/directories';

export function useDirectoryPage<T>(
  initial: ApiResult<DirectoryPage<T>>,
  fetchPage: (cursor?: string) => Promise<ApiResult<DirectoryPage<T>>>,
  keyFor: (entry: T) => string,
) {
  const [items, setItems] = useState(initial.ok ? initial.data.data : []);
  const [nextCursor, setNextCursor] = useState(
    initial.ok ? initial.data.meta.nextCursor : null,
  );
  const [failed, setFailed] = useState(!initial.ok);
  const [blocked, setBlocked] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const consumed = useRef(new Set<string>());
  async function load() {
    // Ref guards even two clicks before React commits the pending state.
    if (pending.current || blocked || (!nextCursor && !failed)) return;
    pending.current = true;
    setAttempted(true);
    setBusy(true);
    const cursor = nextCursor ?? undefined;
    try {
      const result = await fetchPage(cursor);
      if (!result.ok) {
        setFailed(true);
        return;
      }
      if (cursor) consumed.current.add(cursor);
      const next = result.data.meta.nextCursor;
      if (next && (next === cursor || consumed.current.has(next))) {
        // Do not request a cyclic cursor indefinitely; preserve already loaded options.
        setFailed(true);
        setBlocked(true);
        return;
      }
      setItems((previous) => {
        const merged = new Map(previous.map((entry) => [keyFor(entry), entry]));
        for (const entry of result.data.data) merged.set(keyFor(entry), entry);
        return [...merged.values()];
      });
      setNextCursor(next);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { items, nextCursor, failed, blocked, busy, attempted, load };
}
