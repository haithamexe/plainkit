import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInTempDir, sweepTempRuns } from '../tempdir.js';

const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'plainkit-tempdir-'));

test('the command gets a temp folder of its own, its children too, and the folder is gone afterwards', async () => {
  const report = path.join(parent, 'report.json');
  let seen = '';
  // The command writes a file into os.tmpdir() and starts a child that does the same; neither cleans up.
  const script = `const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
fs.writeFileSync(path.join(os.tmpdir(),'left-behind.txt'),'x');
const child=cp.execFileSync(process.execPath,['-e',"require('fs').mkdirSync(require('path').join(require('os').tmpdir(),'child-folder'));console.log(require('os').tmpdir())"]).toString().trim();
fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({tmp:os.tmpdir(),child,files:fs.readdirSync(os.tmpdir())}));`;
  const code = await runInTempDir('node', ['-e', script], { name: 'kit-test', parent, onStart: d => { seen = d; } });
  assert.equal(code, 0);
  const r = JSON.parse(fs.readFileSync(report, 'utf8')) as { tmp: string; child: string; files: string[] };
  assert.equal(fs.realpathSync.native(path.dirname(r.tmp)), fs.realpathSync.native(parent));
  assert.equal(path.basename(r.tmp), path.basename(seen));
  assert.match(path.basename(seen), /^kit-test-run-[0-9a-f]{8}$/);
  assert.equal(r.child, r.tmp, 'a child process gets the same folder');
  assert.deepEqual(r.files.sort(), ['child-folder', 'left-behind.txt']);
  assert.equal(fs.existsSync(seen), false, 'the folder and what was left in it are removed');
});

test('the exit code is the command’s, and a command that can’t start is 127', async () => {
  assert.equal(await runInTempDir('node', ['-e', 'process.exit(3)'], { name: 'kit-test', parent }), 3);
  assert.equal(await runInTempDir(path.join(parent, 'no-such-program'), [], { name: 'kit-test', parent }), 127);
  assert.deepEqual(fs.readdirSync(parent).filter(n => n.startsWith('kit-test-run-')), [], 'nothing left either way');
});

test('a folder left by a killed run is swept once it is old, and only for the same name', () => {
  const old = path.join(parent, 'kit-test-run-0000aaaa');
  const fresh = path.join(parent, 'kit-test-run-0000bbbb');
  const other = path.join(parent, 'other-tool-run-0000cccc');
  for (const d of [old, fresh, other]) fs.mkdirSync(path.join(d, 'inside'), { recursive: true });
  const past = new Date(Date.now() - 13 * 3600_000);
  fs.utimesSync(old, past, past);
  fs.utimesSync(other, past, past);
  assert.equal(sweepTempRuns({ name: 'kit-test', parent }), 1);
  assert.deepEqual([fs.existsSync(old), fs.existsSync(fresh), fs.existsSync(other)], [false, true, true]);
  assert.throws(() => sweepTempRuns({ name: '../x', parent }), /letters, digits/);
});

test('the plainkit-temp-run command passes the arguments through, without a shell, and the exit code back', () => {
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'temp-run.js');
  const r = spawnSync(process.execPath, [bin, '--name', 'kit-test', '--', 'node', '-e', 'console.log(process.argv[1]); process.exit(4)', 'a & b'], { encoding: 'utf8', env: { ...process.env, TMPDIR: parent, TEMP: parent, TMP: parent } });
  assert.equal(r.status, 4, r.stderr);
  assert.equal(r.stdout.trim(), 'a & b');
  assert.equal(spawnSync(process.execPath, [bin], { encoding: 'utf8' }).status, 2, 'no command: usage');
});
