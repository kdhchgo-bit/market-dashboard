import { ViewWorkerEngine } from './viewWorkerEngine.mjs';

const context = self;
let engine = null;
context.onmessage = event => {
  const message = event.data;
  try {
    if (message.kind === 'begin') engine = new ViewWorkerEngine(message.task);
    else if (message.kind === 'chunk') for (const column of message.columns ?? []) engine.add(column);
    else {
      const result = engine.finish(); engine = null;
      context.postMessage({ result }, [result.bins.buffer]); return;
    }
    context.postMessage({ ack: true });
  } catch (error) {
    engine = null;
    context.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
