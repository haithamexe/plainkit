import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The folder a tool keeps its files in: the environment variable when it is set and not empty, else a folder in the
 * home directory. `toolHome('MYTOOL_HOME', '.mytool')` gives `~/.mytool`, or `$MYTOOL_HOME` (tests point it at a temp folder).
 */
export function toolHome(envVar: string, folder: string): string {
  return process.env[envVar] || path.join(os.homedir(), folder);
}

export interface AtomicWriteOptions {
  /** File mode for a new file, such as 0o600 for a file only its owner may read. */
  mode?: number;
  /** Create the parent folder first (mode 0700 when `mode` is given). */
  mkdir?: boolean;
  /**
   * When the rename still fails after the retries (Windows: another program holds the file open), write the file in
   * place instead (`true`), or throw (`false`, the default, for callers that would rather fail than risk a half-written file).
   */
  direct?: boolean;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes a file so a reader (another process, a crash half-way) sees either all of the old text or all of the new,
 * never part of it: the text goes to a temporary file next to it, which is then renamed over it. Windows can refuse a
 * rename for a moment, so it is tried a few times.
 */
export function writeFileAtomic(file: string, data: string | Uint8Array, options: AtomicWriteOptions = {}): void {
  const { mode } = options;
  if (options.mkdir) fs.mkdirSync(path.dirname(file), { recursive: true, ...(mode === undefined ? {} : { mode: 0o700 }) });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, mode === undefined ? {} : { mode });
    let last: unknown;
    for (let i = 0; i < 7; i++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        last = err;
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
        sleepSync(20 * (i + 1));
      }
    }
    if (!options.direct) throw last;
    fs.writeFileSync(file, data, mode === undefined ? {} : { mode });
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to clean */ }
  }
}
