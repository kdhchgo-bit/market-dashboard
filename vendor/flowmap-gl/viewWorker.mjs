import { systemClock } from './clock.mjs';
import { ViewWorkerEngine } from './viewWorkerEngine.mjs';

/**
 * One acknowledged chunk in flight: producer copying, worker inbox and
 * source arrays never grow with the historical time span.
 */
export class ViewWorker {
  #worker;
  #disposed = false;
  #pending = null;
  busy = false;
  #clock;

  constructor(clock = systemClock) {
    this.#clock = clock;
    if (typeof Worker === 'undefined') { this.#worker = null; return; }
    try { this.#worker = new Worker(new URL('./viewWorkerRuntime.mjs', import.meta.url), { type: 'module' }); }
    catch { this.#worker = null; return; }
    this.#worker.onmessage = event => {
      const pending = this.#pending; this.#pending = null;
      if (event.data.error) pending?.reject(new Error(event.data.error));
      else pending?.resolve(event.data);
    };
    this.#worker.onerror = event => { this.#pending?.reject(new Error(event.message)); this.#pending = null; };
  }

  #send(message, transfer = []) {
    return new Promise((resolve, reject) => {
      if (this.#disposed || !this.#worker) { reject(new Error('flowmap: view worker disposed')); return; }
      const timeout = this.#clock.setTimer(() => {
        this.#pending = null;
        reject(new Error('flowmap: view worker acknowledgement timed out'));
        this.dispose();
      }, 30_000);
      this.#pending = {
        resolve: value => { this.#clock.clearTimer(timeout); resolve(value); },
        reject: error => { this.#clock.clearTimer(timeout); reject(error); },
      };
      try { this.#worker.postMessage(message, transfer); }
      catch (error) { this.#clock.clearTimer(timeout); this.#pending = null; reject(error); }
    });
  }

  async run(task, columns) {
    if (this.busy) throw new Error('flowmap: view worker already busy');
    if (this.#disposed) throw new Error('flowmap: view worker disposed');
    this.busy = true;
    try {
      if (!this.#worker) {
        const engine = new ViewWorkerEngine(task);
        let count = 0, start = this.#clock.now();
        for (const column of columns) {
          if (this.#disposed) throw new Error('flowmap: view worker disposed');
          engine.add(column);
          if (++count >= 8 || this.#clock.now() - start >= 2) {
            await this.#clock.yieldToEventLoop(); count = 0; start = this.#clock.now();
          }
        }
        return engine.finish();
      }
      await this.#send({ kind: 'begin', task });
      let chunk = [], transfers = [];
      let start = this.#clock.now();
      for (const source of columns) {
        if (source) {
          const bid = source.bid.slice(), ask = source.ask?.slice() ?? null;
          chunk.push({ bid, ask, scale: source.scale }); transfers.push(bid.buffer);
          if (ask) transfers.push(ask.buffer);
        } else chunk.push(null);
        if (chunk.length >= 8 || this.#clock.now() - start >= 2) {
          await this.#send({ kind: 'chunk', columns: chunk }, transfers);
          chunk = []; transfers = [];
          await this.#clock.yieldToEventLoop(); start = this.#clock.now();
        }
      }
      if (chunk.length) await this.#send({ kind: 'chunk', columns: chunk }, transfers);
      const reply = await this.#send({ kind: 'finish' });
      return reply.result;
    } finally { this.busy = false; }
  }

  dispose() {
    this.#disposed = true;
    this.#worker?.terminate();
    this.#pending?.reject(new Error('flowmap: view worker disposed'));
    this.#pending = null;
  }
}
