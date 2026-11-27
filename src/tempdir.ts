import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Runs a command with a temp folder of its own, and removes that folder when the command ends.
 *
 * TMPDIR, TEMP and TMP point at the new folder, so `os.tmpdir()` in the command, and every process it starts (git, a browser,
 * npm), writes there instead of the system's temp folder. A test suite whose fixtures never clean up after themselves then
 * leaves nothing behind. Folders left by a run that was killed before it could clean up are removed by the next run once they
 * are older than `staleHours`. Nothing is thrown for a folder that can't be removed (a file still open on Windows): it is left
 * for the next run.
 */
export interface TempRunOptions {
  /** The folder's prefix, so two tools' runs don't sweep each other's: "<name>-run-<random>". Letters, digits, - and _ only. */
  name?: string;
  /** Leftover run folders of the same name older than this are removed first. Default 12. */
  staleHours?: number;
  /** Where the run folders go. Default: the system's temp folder. */
  parent?: string;
  /** Called with the run folder before the command starts. */
  onStart?: (dir: string) => void;
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

const remove = (dir: string): boolean => {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left for the next run */ }
  return !fs.existsSync(dir);
};

/** Removes this name's run folders older than `staleHours` from `parent`. Returns how many went. */
export function sweepTempRuns(options: Pick<TempRunOptions, 'name' | 'staleHours' | 'parent'> = {}): number {
  const name = options.name ?? 'temp';
  if (!NAME.test(name)) throw new Error(`A run name is letters, digits, - and _: ${name}`);
  const parent = options.parent ?? os.tmpdir();
  const before = Date.now() - (options.staleHours ?? 12) * 3600_000;
  let n = 0;
  let names: string[] = [];
  try { names = fs.readdirSync(parent); } catch { return 0; }
  for (const entry of names) {
    if (!entry.startsWith(`${name}-run-`)) continue;
    const dir = path.join(parent, entry);
    try { if (fs.statSync(dir).mtimeMs > before) continue; } catch { continue; }
    if (remove(dir)) n++;
  }
  return n;
}

/** Runs `command args` (no shell) in a fresh temp folder and resolves with its exit code once the folder is removed. */
export async function runInTempDir(command: string, args: string[], options: TempRunOptions = {}): Promise<number> {
  const name = options.name ?? 'temp';
  if (!NAME.test(name)) throw new Error(`A run name is letters, digits, - and _: ${name}`);
  const parent = options.parent ?? os.tmpdir();
  sweepTempRuns({ name, staleHours: options.staleHours, parent });
  const dir = path.join(parent, `${name}-run-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  options.onStart?.(dir);
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir };
  // "node" means this Node, so a run doesn't depend on which node the PATH finds first.
  const exe = command === 'node' ? process.execPath : command;
  // Ctrl+C reaches the child on its own; the runner stays to clean up after it.
  const ignore = (): void => {};
  process.on('SIGINT', ignore);
  process.on('SIGTERM', ignore);
  try {
    return await new Promise<number>(resolve => {
      const child = spawn(exe, args, { stdio: 'inherit', env, windowsHide: true });
      child.on('error', err => { process.stderr.write(`${err.message}\n`); resolve(127); });
      child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    });
  } finally {
    process.off('SIGINT', ignore);
    process.off('SIGTERM', ignore);
    remove(dir);
  }
}
