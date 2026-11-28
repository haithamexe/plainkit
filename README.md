# plainkit

Small building blocks for Node developer tools, with **no dependencies**: only Node's own modules. Windows, macOS and Linux.

- **`@haithamexe/plainkit/cdp`**: a Chrome DevTools protocol client over the browser's own pipe (`--remote-debugging-pipe`). No port is opened and no automation library is involved.
- **`@haithamexe/plainkit/browser`**: find a Chromium-based browser that is already installed (Chrome, Edge, Brave, Chromium), start it with a profile of its own, and drive tabs: open an address, run a script, take a screenshot, collect errors.
- **`@haithamexe/plainkit/fs`**: write a file atomically (a reader never sees half of it), and a per-tool home folder (`~/.mytool`, or an environment variable).
- **`@haithamexe/plainkit/process`**: stop a process and everything it started.
- **`@haithamexe/plainkit/yaml`**: a small YAML reader for API specs and config (block and flow collections, scalars, block text). It refuses anchors, aliases and tags rather than guess.

It is shared by a few tools that each had their own copy of these pieces. It installs nothing and downloads nothing.

## Install

You need Node 22 or newer.

```bash
npm install @haithamexe/plainkit
```

## Use

```js
import { Browser, findBrowser } from '@haithamexe/plainkit/browser';

const found = findBrowser({ env: ['MYTOOL_BROWSER', 'CHROME_PATH'] });
if (!found) throw new Error('Install Chrome, Edge, Brave or Chromium.');

const browser = await Browser.launch(found.path, { profileDir: '/path/to/a/throwaway/profile' });
try {
  const page = await browser.newPage();
  await page.goto('http://localhost:3000/');
  console.log(await page.evaluate('document.title'));
  console.log(page.events.exceptions, page.events.consoleWarnings, page.events.failed);
  console.log(page.events.requests.map(r => `${r.method} ${r.url} ${r.status}`));
  const png = await page.screenshot();
} finally {
  await browser.close(); // also removes the profile folder
}
```

```js
import { toolHome, writeFileAtomic } from '@haithamexe/plainkit/fs';
import { killTree } from '@haithamexe/plainkit/process';

const home = toolHome('MYTOOL_HOME', '.mytool');
writeFileAtomic(`${home}/state.json`, JSON.stringify({ ok: true }), { mkdir: true, mode: 0o600 });

killTree(child);                                  // the process and its children, now
killTree(child.pid, { sync: true, signal: 'SIGTERM' });
```

```js
import { parseYaml } from '@haithamexe/plainkit/yaml';

const spec = parseYaml(text); // throws YamlError on anchors, aliases, tags or bad indentation
```

A test suite with its own temp folder, removed when it ends, so fixtures that never clean up leave nothing behind. TMPDIR, TEMP and TMP point at it, so `os.tmpdir()`, git and a browser all write there:

```json
"scripts": { "test": "node node_modules/@haithamexe/plainkit/dist/bin/temp-run.js --name mytool-test node --test \"dist/**/*.test.js\"" }
```

The command is also installed as `plainkit-temp-run` where npm links it, and as a function, `runInTempDir(command, args, { name })` from `@haithamexe/plainkit/tempdir`. A folder left by a run that was killed is removed by the next run of the same name once it is 12 hours old (`--keep-hours`). The command starts without a shell and its exit code is passed back.

The lower-level client, for a browser you start yourself:

```js
import { CdpPipe } from '@haithamexe/plainkit/cdp';

const pipe = new CdpPipe(proc.stdio[3], proc.stdio[4]);
pipe.on('Page.loadEventFired', (params, sessionId) => { /* … */ });
const { product } = await pipe.send('Browser.getVersion');
```

## Rules this package keeps

- No runtime dependencies, ever. Only `node:` modules.
- Nothing is downloaded or installed, and nothing leaves the computer.
- It works the same on Windows, macOS and Linux; anything that differs is a `process.platform` branch in one place.
- A change that would break a caller is a new major version.

## Develop

```bash
npm install
npm test        # builds, then runs the tests in a temp folder of their own; the browser test runs when a Chromium-based browser is installed
```

## License

[MIT](LICENSE)
