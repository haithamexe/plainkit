import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { CdpPipe } from '../cdp.js';

/** A pipe whose browser side the test plays: what the client writes is read back, and the test answers. */
function fake(options = {}) {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const sent: any[] = [];
  let buf = '';
  toBrowser.on('data', (d: Buffer) => {
    buf += d.toString('utf8');
    for (let i = buf.indexOf('\0'); i !== -1; i = buf.indexOf('\0')) {
      sent.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const pipe = new CdpPipe(toBrowser, fromBrowser, options);
  const reply = (obj: object): void => { fromBrowser.write(`${JSON.stringify(obj)}\0`); };
  return { pipe, sent, reply, fromBrowser };
}
const tick = (): Promise<void> => new Promise(r => setImmediate(r));

test('a call is written with an id, ended by NUL, and resolved by the answer with that id', async () => {
  const { pipe, sent, reply } = fake();
  const p = pipe.send('Browser.getVersion', {}, 'S1');
  await tick();
  assert.deepEqual(sent[0], { id: 1, method: 'Browser.getVersion', params: {}, sessionId: 'S1' });
  reply({ id: 1, result: { product: 'Chrome/1' } });
  assert.deepEqual(await p, { product: 'Chrome/1' });
});

test('an error answer rejects with its message; an empty result resolves to {}', async () => {
  const { pipe, reply } = fake();
  const a = pipe.send('A');
  const b = pipe.send('B');
  reply({ id: 1, error: { message: 'nope' } });
  reply({ id: 2 });
  await assert.rejects(a, /nope/);
  assert.deepEqual(await b, {});
});

test('messages split across reads, and several in one read, are all read', async () => {
  const { pipe, fromBrowser } = fake();
  const a = pipe.send('A');
  const b = pipe.send('B');
  const c = pipe.send('C');
  const text = `${JSON.stringify({ id: 1, result: { n: 'é'.repeat(5) } })}\0${JSON.stringify({ id: 2, result: { n: 2 } })}\0${JSON.stringify({ id: 3, result: { n: 3 } })}\0`;
  const bytes = Buffer.from(text, 'utf8');
  // cut inside a multi-byte letter and inside a message
  for (const [s, e] of [[0, 9], [9, 20], [20, bytes.length]]) fromBrowser.write(bytes.subarray(s, e));
  assert.deepEqual(await a, { n: 'ééééé' });
  assert.deepEqual(await b, { n: 2 });
  assert.deepEqual(await c, { n: 3 });
});

test('events reach listeners of that method and onAny; off() stops them; a throwing listener stops nobody', async () => {
  const { pipe, reply } = fake();
  const got: string[] = [];
  const off = pipe.on('Page.loadEventFired', (_p, sid) => got.push(`load:${sid}`));
  pipe.on('Page.loadEventFired', () => { throw new Error('bad listener'); });
  pipe.onAny((m, p) => got.push(`any:${m}:${p.x ?? ''}`));
  reply({ method: 'Page.loadEventFired', params: {}, sessionId: 'S' });
  reply({ method: 'Other', params: { x: 1 } });
  await tick();
  off();
  reply({ method: 'Page.loadEventFired', params: {}, sessionId: 'S' });
  await tick();
  assert.deepEqual(got, ['load:S', 'any:Page.loadEventFired:', 'any:Other:1', 'any:Page.loadEventFired:']);
});

test('a call that gets no answer times out with the configured message', async () => {
  const { pipe } = fake({ timeoutMessage: (m: string) => `${m} took too long` });
  await assert.rejects(pipe.send('Slow.call', {}, undefined, 30), /Slow\.call took too long/);
});

test('closing rejects what is waiting and every later call, and tells onClose once', async () => {
  const { pipe, fromBrowser } = fake({ closedMessage: 'gone' });
  let closes = 0;
  pipe.onClose(() => closes++);
  const waiting = pipe.send('A');
  fromBrowser.end();
  fromBrowser.destroy();
  await assert.rejects(waiting, /gone/);
  await assert.rejects(pipe.send('B'), /gone/);
  assert.equal(pipe.closed, true);
  assert.equal(closes, 1);
  let late = 0;
  pipe.onClose(() => late++);
  assert.equal(late, 1, 'a listener added after the close is told at once');
});
