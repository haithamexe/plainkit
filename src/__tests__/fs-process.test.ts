import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolHome, writeFileAtomic } from '../fs.js';
import { killTree } from '../process.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plainkit-'));

test('toolHome uses the variable when set and not empty, else a folder in the home directory', () => {
  process.env.PLAINKIT_TEST_HOME = path.join(tmp, 'home');
  assert.equal(toolHome('PLAINKIT_TEST_HOME', '.x'), path.join(tmp, 'home'));
  process.env.PLAINKIT_TEST_HOME = '';
  assert.equal(toolHome('PLAINKIT_TEST_HOME', '.x'), path.join(os.homedir(), '.x'));
  delete process.env.PLAINKIT_TEST_HOME;
  assert.equal(toolHome('PLAINKIT_TEST_HOME', '.x'), path.join(os.homedir(), '.x'));
});

test('writeFileAtomic replaces a file whole and leaves no temporary file', () => {
  const f = path.join(tmp, 'a.json');
  writeFileAtomic(f, 'one');
  writeFileAtomic(f, Buffer.from('two'));
  assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(tmp).filter(n => n.endsWith('.tmp')), []);
});

test('writeFileAtomic creates the folder with mkdir, and throws without it', () => {
  const f = path.join(tmp, 'deep', 'er', 'b.txt');
  assert.throws(() => writeFileAtomic(f, 'x'));
  writeFileAtomic(f, 'x', { mkdir: true, mode: 0o600 });
  assert.equal(fs.readFileSync(f, 'utf8'), 'x');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});

test('killTree stops a process and the one it started', async () => {
  // a parent that starts a child, both sleeping; the child's pid comes back on stdout
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});console.log(c.pid);setTimeout(()=>{},60000)";
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform !== 'win32' });
  const childPid = await new Promise<number>(r => parent.stdout!.once('data', (d: Buffer) => r(Number(String(d).trim()))));
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.ok(alive(childPid));
  killTree(parent, { sync: true });
  for (let i = 0; i < 50 && (alive(parent.pid!) || alive(childPid)); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(alive(parent.pid!), false, 'the parent is gone');
  assert.equal(alive(childPid), false, 'its child is gone');
});

test('killTree on a pid that is gone does nothing and throws nothing', () => {
  assert.doesNotThrow(() => killTree(999_999_9));
  assert.doesNotThrow(() => killTree(0));
});
