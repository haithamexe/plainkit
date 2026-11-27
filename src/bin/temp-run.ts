#!/usr/bin/env node
import { runInTempDir } from '../tempdir.js';

/**
 * plainkit-temp-run [--name <name>] [--keep-hours <n>] [--] <command> [args...]
 *
 * Runs the command with a temp folder of its own (TMPDIR, TEMP and TMP point at it) and removes it afterwards, so a test
 * suite leaves nothing in the system's temp folder. The exit code is the command's.
 */
const argv = process.argv.slice(2);
let name: string | undefined;
let staleHours: number | undefined;
while (argv.length) {
  if (argv[0] === '--name' && argv[1]) { name = argv[1]; argv.splice(0, 2); continue; }
  if (argv[0] === '--keep-hours' && argv[1]) { staleHours = Number(argv[1]); argv.splice(0, 2); continue; }
  if (argv[0] === '--') { argv.shift(); }
  break;
}
if (!argv.length) {
  process.stderr.write('usage: plainkit-temp-run [--name <name>] [--keep-hours <n>] [--] <command> [args...]\n');
  process.exit(2);
}
try {
  process.exitCode = await runInTempDir(argv[0], argv.slice(1), { name, staleHours });
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exitCode = 2;
}
