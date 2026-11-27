import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Browser, browserCandidates, browserInstallFix, findBrowser } from '../browser.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plainkit-browser-'));

test('a path the person gave, then the environment variables, come before the usual places', () => {
  const fakeExe = path.join(tmp, 'my-browser');
  fs.writeFileSync(fakeExe, '');
  assert.deepEqual(findBrowser({ custom: fakeExe }), { name: 'my-browser', path: fakeExe });
  process.env.PLAINKIT_TEST_BROWSER = fakeExe;
  assert.deepEqual(findBrowser({ env: ['PLAINKIT_MISSING', 'PLAINKIT_TEST_BROWSER'] }), { name: 'my-browser', path: fakeExe });
  delete process.env.PLAINKIT_TEST_BROWSER;
  // a path that doesn't exist is skipped
  const found = findBrowser({ custom: path.join(tmp, 'nothing-here') });
  assert.notEqual(found?.path, path.join(tmp, 'nothing-here'));
});

test('every system has candidates with a brand name, and an install hint', () => {
  const c = browserCandidates();
  assert.ok(c.length > 0);
  for (const b of c) assert.match(b.name, /^(Chrome|Edge|Brave|Chromium)$/);
  assert.ok(browserInstallFix().length > 10);
});

const exe = findBrowser({ env: ['CHROME_PATH'] })?.path;

test('a real browser: open a page, read it, screenshot it, and close it with its profile removed', { skip: exe ? false : 'no Chromium-based browser here' }, async () => {
  const profileDir = path.join(tmp, 'profile');
  const b = await Browser.launch(exe!, { profileDir });
  try {
    assert.ok(fs.existsSync(profileDir));
    const page = await b.newPage();
    await page.viewport(400, 300, false);
    await page.goto('data:text/html,<title>hi</title><p id=p>plain</p><script>console.error("oops");throw new Error("boom")</script>');
    assert.equal(await page.evaluate('document.getElementById("p").textContent'), 'plain');
    assert.equal(await page.evaluate('document.title'), 'hi');
    assert.ok(page.events.exceptions.some(e => e.includes('boom')), 'the uncaught error is seen');
    assert.ok(page.events.consoleErrors.some(e => e.includes('oops')), 'the console error is seen');
    const png = await page.screenshot();
    assert.deepEqual([...png.subarray(1, 4)], [...Buffer.from('PNG')]);
    await page.close();
  } finally {
    await b.close();
  }
  assert.equal(fs.existsSync(profileDir), false, 'the profile is removed');
  assert.equal(b.cdp.closed, true);
});

test('a real browser: every request with its method, kind and answer, redirects followed, and console warnings', { skip: exe ? false : 'no Chromium-based browser here' }, async () => {
  const http = await import('node:http');
  const page = '<title>shop</title><script>fetch("/api/cart");fetch("/api/cart",{method:"POST"});fetch("/api/missing");fetch("/old");console.warn("careful");</script>';
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
    if (req.url === '/old') { res.writeHead(302, { location: '/new' }); res.end(); return; }
    if (req.url === '/api/cart' || req.url === '/new') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const b = await Browser.launch(exe!, { profileDir: path.join(tmp, 'profile-requests') });
  try {
    const p = await b.newPage();
    await p.goto(`http://127.0.0.1:${port}/`);
    for (let i = 0; i < 40 && p.events.requests.filter(r => r.status !== null).length < 5; i++) await new Promise(r => setTimeout(r, 50));
    const seen = p.events.requests.map(r => `${r.method} ${new URL(r.url).pathname} ${r.type} ${r.status}`);
    assert.ok(seen.includes('GET / Document 200'), seen.join('\n'));
    assert.ok(seen.includes('GET /api/cart Fetch 200'));
    assert.ok(seen.includes('POST /api/cart Fetch 200'));
    assert.ok(seen.includes('GET /api/missing Fetch 404'));
    assert.ok(seen.includes('GET /new Fetch 200'), 'a redirect ends where it landed');
    assert.ok(p.events.consoleWarnings.includes('careful'));
    assert.ok(p.events.failed.some(f => f.url.endsWith('/api/missing') && f.status === 404));
    p.clearEvents();
    assert.deepEqual([p.events.requests.length, p.events.consoleWarnings.length], [0, 0]);
    await p.close();
  } finally {
    await b.close();
    server.close();
  }
});
