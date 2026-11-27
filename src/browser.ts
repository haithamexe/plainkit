import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CdpPipe, type CdpHandler, type CdpPipeOptions } from './cdp.js';
import { killTree } from './process.js';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ finding one

export interface FoundBrowser {
  /** Chrome, Edge, Brave, Chromium, or the file's name for one the person pointed at. */
  name: string;
  path: string;
}

export interface FindBrowserOptions {
  /** A path the person gave. Used first when the file exists. */
  custom?: string;
  /** Environment variables that may point at a browser, checked in order after `custom` (for example ['MYTOOL_BROWSER', 'CHROME_PATH']). */
  env?: string[];
}

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Where each system puts Chrome, Edge, Brave and Chromium, most likely first. */
export function browserCandidates(): FoundBrowser[] {
  const out: FoundBrowser[] = [];
  if (process.platform === 'win32') {
    const rel: Array<[string, string[]]> = [
      ['Chrome', ['Google', 'Chrome', 'Application', 'chrome.exe']],
      ['Edge', ['Microsoft', 'Edge', 'Application', 'msedge.exe']],
      ['Brave', ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']],
      ['Chromium', ['Chromium', 'Application', 'chrome.exe']]
    ];
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter((r): r is string => !!r);
    for (const [name, parts] of rel) for (const root of roots) out.push({ name, path: path.join(root, ...parts) });
  } else if (process.platform === 'darwin') {
    const apps: Array<[string, string]> = [['Chrome', 'Google Chrome'], ['Edge', 'Microsoft Edge'], ['Brave', 'Brave Browser'], ['Chromium', 'Chromium']];
    for (const [name, app] of apps) {
      for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) out.push({ name, path: path.join(dir, `${app}.app`, 'Contents', 'MacOS', app) });
    }
  } else {
    const bins: Array<[string, string]> = [
      ['Chrome', 'google-chrome'], ['Chrome', 'google-chrome-stable'], ['Chromium', 'chromium'], ['Chromium', 'chromium-browser'],
      ['Edge', 'microsoft-edge'], ['Edge', 'microsoft-edge-stable'], ['Brave', 'brave-browser']
    ];
    // The PATH first, walked here rather than through `which`, which not every system has.
    for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) for (const [name, bin] of bins) out.push({ name, path: path.join(dir, bin) });
    // Where the packages put them when the PATH doesn't say (a snap, a vendor folder).
    out.push(
      { name: 'Chromium', path: '/snap/bin/chromium' },
      { name: 'Chrome', path: '/opt/google/chrome/chrome' },
      { name: 'Edge', path: '/opt/microsoft/msedge/msedge' },
      { name: 'Brave', path: '/opt/brave.com/brave/brave-browser' },
      { name: 'Chromium', path: '/usr/bin/chromium' },
      { name: 'Chromium', path: '/usr/bin/chromium-browser' },
      { name: 'Chrome', path: '/usr/bin/google-chrome' }
    );
  }
  return out;
}

/** A Chromium-based browser already on this computer (Chrome, Edge, Brave, Chromium). Nothing is installed or downloaded. */
export function findBrowser(options: FindBrowserOptions = {}): FoundBrowser | undefined {
  for (const c of [options.custom, ...(options.env ?? []).map(v => process.env[v])]) {
    if (c && isFile(c)) return { name: path.basename(c), path: c };
  }
  return browserCandidates().find(c => isFile(c.path));
}

/** The command that installs a browser this can use, for a doctor command to show. */
export function browserInstallFix(): string {
  if (process.platform === 'win32') return 'winget install Google.Chrome (Edge, which comes with Windows, works too)';
  if (process.platform === 'darwin') return 'brew install --cask google-chrome';
  return 'sudo apt install -y chromium   (Fedora: sudo dnf install -y chromium; Arch: sudo pacman -S chromium)';
}

// ------------------------------------------------------------------ starting one

/**
 * Linux only. A container's small shared memory makes the browser crash, so it keeps it in /tmp; and a browser
 * started as root (a container, a CI job run as root) refuses to start with its sandbox on.
 */
export function linuxFlags(): string[] {
  if (process.platform !== 'linux') return [];
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  return ['--disable-dev-shm-usage', '--disable-gpu', ...(root ? ['--no-sandbox'] : [])];
}

/** The flags for a quiet browser with a profile of its own, driven over the pipe. */
export function pipeFlags(profileDir: string, options: { headless?: boolean } = {}): string[] {
  return [
    ...(options.headless === false ? [] : ['--headless=new']),
    '--remote-debugging-pipe', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb',
    '--disable-features=Translate,MediaRouter', ...linuxFlags()
  ];
}

/** One request a page made: its method, address, kind (Document, Script, Fetch, XHR, …) and what came back. */
export interface PageRequest { method: string; url: string; type: string; status: number | null; error?: string }

export interface PageEvents {
  exceptions: string[];
  consoleErrors: string[];
  /** console.warn calls. */
  consoleWarnings: string[];
  /** Requests that failed or answered 4xx/5xx. */
  failed: Array<{ url: string; status: number | null; text: string }>;
  /** Every request, in the order it started (at most 1000), redirects followed to where they ended. */
  requests: PageRequest[];
}

const MAX_REQUESTS = 1000;
const noEvents = (): PageEvents => ({ exceptions: [], consoleErrors: [], consoleWarnings: [], failed: [], requests: [] });

/** One tab, with the errors it reported since it was opened or last cleared. */
export class Page {
  events: PageEvents = noEvents();
  private byId = new Map<string, PageRequest>();
  /** The status the page's own document answered with, once it has. */
  docStatus: number | null = null;
  private off: Array<() => void> = [];

  constructor(readonly cdp: CdpPipe, readonly sessionId: string, readonly targetId: string) {
    const mine = (h: CdpHandler): CdpHandler => (p, sid) => { if (sid === this.sessionId) h(p, sid); };
    this.off.push(
      cdp.on('Runtime.exceptionThrown', mine(p => { this.events.exceptions.push(String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception').split('\n')[0].slice(0, 300)); })),
      cdp.on('Runtime.consoleAPICalled', mine(p => {
        if (p.type !== 'error' && p.type !== 'warning') return;
        const text = (p.args ?? []).map((a: { value?: unknown; description?: string }) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300);
        (p.type === 'error' ? this.events.consoleErrors : this.events.consoleWarnings).push(text);
      })),
      cdp.on('Network.requestWillBeSent', mine(p => {
        const known = this.byId.get(String(p.requestId));
        // A redirect reuses the request's id: the same request, now at its new address.
        if (known) { known.url = String(p.request?.url ?? known.url); return; }
        if (this.events.requests.length >= MAX_REQUESTS) return;
        const r: PageRequest = { method: String(p.request?.method ?? 'GET').toUpperCase(), url: String(p.request?.url ?? ''), type: String(p.type ?? 'Other'), status: null };
        this.byId.set(String(p.requestId), r);
        this.events.requests.push(r);
      })),
      cdp.on('Network.responseReceived', mine(p => {
        const r = this.byId.get(String(p.requestId));
        if (r) r.status = Number(p.response?.status ?? 0);
        if (p.type === 'Document' && this.docStatus === null) this.docStatus = Number(p.response?.status ?? 0);
        if (p.response?.status >= 400) this.events.failed.push({ url: String(p.response.url), status: p.response.status, text: String(p.response.statusText ?? '') });
      })),
      cdp.on('Network.loadingFailed', mine(p => {
        const r = this.byId.get(String(p.requestId));
        if (r && !p.canceled) r.error = String(p.errorText);
        if (!p.canceled && p.errorText !== 'net::ERR_ABORTED') this.events.failed.push({ url: r?.url ?? String(p.requestId), status: null, text: String(p.errorText) });
      }))
    );
  }

  send<T = any>(method: string, params: object = {}, timeoutMs?: number): Promise<T> { return this.cdp.send<T>(method, params, this.sessionId, timeoutMs); }

  /** Turns on the domains the events above need, with the cache off (two servers can get the same port one after the other). */
  async init(): Promise<void> {
    await Promise.all([this.send('Page.enable'), this.send('Runtime.enable'), this.send('Network.enable'), this.send('Log.enable')]);
    await this.send('Network.setCacheDisabled', { cacheDisabled: true });
  }
  viewport(width: number, height: number, mobile: boolean): Promise<unknown> {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  }
  scheme(value: 'light' | 'dark'): Promise<unknown> {
    return this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  }
  clearEvents(): void { this.events = noEvents(); this.byId.clear(); this.docStatus = null; }

  /** Opens an address and waits for the load event, the fonts, and a short settle. */
  async goto(url: string, timeoutMs = 20_000): Promise<void> {
    let done!: () => void;
    const loaded = new Promise<void>(r => { done = r; });
    const off = this.cdp.on('Page.loadEventFired', (_p, sid) => { if (sid === this.sessionId) done(); });
    let timer: NodeJS.Timeout | undefined;
    try {
      const r = await this.send('Page.navigate', { url }, timeoutMs);
      if (r.errorText) throw new Error(`${url}: ${r.errorText}`);
      await Promise.race([loaded, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${url} did not finish loading in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs); })]);
    } finally {
      off();
      if (timer) clearTimeout(timer);
    }
    await this.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => undefined);
    await sleep(250);
  }

  /** Runs an expression in the page and returns its value (promises are awaited). */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0]);
    return r.result?.value as T;
  }

  async screenshot(): Promise<Buffer> {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(String(r.data), 'base64');
  }

  async close(): Promise<void> {
    for (const o of this.off) o();
    try { await this.cdp.send('Target.closeTarget', { targetId: this.targetId }, undefined, 5000); } catch { /* the browser is closing anyway */ }
  }
}

export interface LaunchOptions {
  /** A folder for the browser's profile. Created here, and removed by close() unless `keepProfile` is set. */
  profileDir: string;
  keepProfile?: boolean;
  /** Show the window instead of running headless. */
  headless?: boolean;
  /** More flags, added after the usual ones. */
  args?: string[];
  /** The address the first tab opens at. */
  startUrl?: string;
  /** How long the browser has to answer its first call. */
  startTimeoutMs?: number;
  pipe?: CdpPipeOptions;
}

/** A browser started for this tool alone, with a profile of its own, driven over the pipe. */
export class Browser {
  private constructor(readonly proc: ChildProcess, readonly cdp: CdpPipe, private options: LaunchOptions) {}

  static async launch(exe: string, options: LaunchOptions): Promise<Browser> {
    fs.mkdirSync(options.profileDir, { recursive: true, mode: 0o700 });
    const proc = spawn(exe, [...pipeFlags(options.profileDir, { headless: options.headless }), ...(options.args ?? []), options.startUrl ?? 'about:blank'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32'
    });
    proc.on('error', () => undefined);
    const cdp = new CdpPipe(proc.stdio[3] as Writable, proc.stdio[4] as Readable, options.pipe);
    const b = new Browser(proc, cdp, options);
    try {
      await cdp.send('Browser.getVersion', {}, undefined, options.startTimeoutMs ?? 20_000);
    } catch (e) {
      await b.close();
      throw new Error(`The browser did not start: ${(e as Error).message}`);
    }
    return b;
  }

  async newPage(): Promise<Page> {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(this.cdp, sessionId, targetId);
    await p.init();
    return p;
  }

  /** Closes the browser, stops anything it left running, and removes its profile. */
  async close(): Promise<void> {
    try { await this.cdp.send('Browser.close', {}, undefined, 3000); } catch { /* it may already be gone */ }
    await sleep(150);
    killTree(this.proc);
    await sleep(300);
    if (this.options.keepProfile) return;
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(this.options.profileDir, { recursive: true, force: true }); return; } catch { await sleep(300); }
    }
  }
}
