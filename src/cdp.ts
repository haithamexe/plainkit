import type { Readable, Writable } from 'node:stream';

/**
 * The Chrome DevTools protocol over the browser's own pipe (`--remote-debugging-pipe`): no port is opened and no
 * automation library is involved. Messages are JSON, each ended by a NUL byte, in both directions.
 */

export type CdpSend = <T = any>(method: string, params?: object, sessionId?: string, timeoutMs?: number) => Promise<T>;
export type CdpHandler = (params: any, sessionId?: string) => void;
export type CdpAnyHandler = (method: string, params: any, sessionId?: string) => void;

export interface CdpPipeOptions {
  /** The error every waiting and later call gets once the browser has gone. */
  closedMessage?: string;
  /** The error a call gets when the browser doesn't answer in time. */
  timeoutMessage?: (method: string) => string;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface Message {
  id?: number;
  result?: unknown;
  error?: { message: string };
  method?: string;
  params?: unknown;
  sessionId?: string;
}

export class CdpPipe {
  private id = 0;
  private pending = new Map<number, Pending>();
  private handlers = new Map<string, Set<CdpHandler>>();
  private anyHandlers = new Set<CdpAnyHandler>();
  private closeHandlers = new Set<() => void>();
  /** Bytes of a message that hasn't ended yet. Kept as chunks so a long message isn't copied on every read. */
  private chunks: Buffer[] = [];
  private closedFlag = false;
  private readonly closedMessage: string;
  private readonly timeoutMessage: (method: string) => string;

  constructor(private out: Writable, input: Readable, options: CdpPipeOptions = {}) {
    this.closedMessage = options.closedMessage ?? 'The browser has closed.';
    this.timeoutMessage = options.timeoutMessage ?? (m => `The browser didn't answer ${m}.`);
    input.on('data', (chunk: Buffer) => this.receive(chunk));
    const end = (): void => this.shutdown();
    input.on('close', end);
    input.on('end', end);
    input.on('error', end);
    out.on('error', end);
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  /** A method that can be handed around on its own (`const send = pipe.send`). */
  send: CdpSend = <T = any>(method: string, params: object = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> => {
    if (this.closedFlag) return Promise.reject(new Error(this.closedMessage));
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(this.timeoutMessage(method)));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: v => resolve(v as T), reject, timer });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  };

  /** Listens to one event, such as `Page.loadEventFired`. Returns the function that stops listening. */
  on(method: string, handler: CdpHandler): () => void {
    const set = this.handlers.get(method) ?? new Set<CdpHandler>();
    set.add(handler);
    this.handlers.set(method, set);
    return () => set.delete(handler);
  }

  /** Listens to every event. Returns the function that stops listening. */
  onAny(handler: CdpAnyHandler): () => void {
    this.anyHandlers.add(handler);
    return () => this.anyHandlers.delete(handler);
  }

  /** Called once, when the browser's side of the pipe closes. */
  onClose(handler: () => void): () => void {
    if (this.closedFlag) {
      handler();
      return () => undefined;
    }
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  private receive(chunk: Buffer): void {
    let start = 0;
    for (let i = chunk.indexOf(0); i >= 0; i = chunk.indexOf(0, start)) {
      this.chunks.push(chunk.subarray(start, i));
      const text = Buffer.concat(this.chunks).toString('utf8');
      this.chunks = [];
      start = i + 1;
      let msg: Message;
      try {
        msg = JSON.parse(text) as Message;
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
    if (start < chunk.length) this.chunks.push(chunk.subarray(start));
  }

  private dispatch(msg: Message): void {
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (!msg.method) return;
    // One listener that throws doesn't stop the others, or the pipe.
    for (const h of this.handlers.get(msg.method) ?? []) {
      try { h(msg.params ?? {}, msg.sessionId); } catch { /* the next listener still runs */ }
    }
    for (const h of this.anyHandlers) {
      try { h(msg.method, msg.params ?? {}, msg.sessionId); } catch { /* the next listener still runs */ }
    }
  }

  private shutdown(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(this.closedMessage));
    }
    this.pending.clear();
    for (const h of this.closeHandlers) {
      try { h(); } catch { /* closing anyway */ }
    }
    this.closeHandlers.clear();
  }
}
