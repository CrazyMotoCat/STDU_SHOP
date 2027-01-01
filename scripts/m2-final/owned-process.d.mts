import type { ChildProcess, SpawnOptions } from 'node:child_process';

type OwnedResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
};
export function startOwned(
  command: string,
  args: string[],
  options: SpawnOptions,
  graceMs?: number,
  forceMs?: number,
): {
  p: ChildProcess;
  closed: Promise<OwnedResult>;
  stop: () => Promise<OwnedResult>;
};
export function browserCloser(
  browser: { close: () => Promise<unknown> },
  onUncertain: () => void,
  timeoutMs?: number,
): () => Promise<void>;
