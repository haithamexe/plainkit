import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

/**
 * Stops a process and everything it started. On Windows that is `taskkill /T /F`. Elsewhere it is the process group,
 * so start the child with `detached: true` for its children to go too; without a group, only the process itself stops.
 *
 * Nothing is thrown: a process that is already gone is not an error. `sync` waits for taskkill on Windows, for a
 * caller that is about to exit or must know the tree is gone before it goes on. `signal` (not Windows) is SIGKILL unless a
 * gentler one is asked for, such as SIGTERM for a dev server that should get to clean up.
 */
export function killTree(target: ChildProcess | number, options: { sync?: boolean; signal?: NodeJS.Signals } = {}): void {
  const signal = options.signal ?? 'SIGKILL';
  const pid = typeof target === 'number' ? target : target.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    const args = ['/pid', String(pid), '/T', '/F'];
    try {
      if (options.sync) spawnSync('taskkill', args, { stdio: 'ignore', windowsHide: true });
      else spawn('taskkill', args, { stdio: 'ignore', windowsHide: true }).on('error', () => undefined).unref();
    } catch { /* already gone */ }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      if (typeof target === 'number') process.kill(pid, signal);
      else target.kill(signal);
    } catch { /* already gone */ }
  }
}
