import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { createDeskClient } from '../src/desk-client.js';

function createPortHarness(t) {
  const { port1, port2 } = new MessageChannel();
  const received = [];
  const waiters = [];

  port2.onmessage = event => {
    const msg = event.data;
    received.push(msg);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter.predicate(msg)) {
        waiters.splice(i, 1);
        waiter.resolve(msg);
      }
    }
  };
  port2.start?.();

  t.after(() => {
    port2.onmessage = null;
    try { port1.close(); } catch {}
    try { port2.close(); } catch {}
  });

  function waitForMessage(predicate, timeoutMs = 2000) {
    const existing = received.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for port message after ${timeoutMs}ms`));
      }, timeoutMs);

      const entry = {
        predicate,
        resolve(msg) {
          clearTimeout(timer);
          resolve(msg);
        },
      };
      waiters.push(entry);
    });
  }

  return { port1, port2, waitForMessage };
}

test('R3 methods forward RPC method names and params and resolve responses', async t => {
  const { port1, port2, waitForMessage } = createPortHarness(t);
  const client = createDeskClient({ connect: () => port1 });

  const cases = [
    {
      fn: () => client.backfillFootprint({ market: 'crypto', symbol: 'BTCUSDT', interval: '1m', limit: 100 }),
      method: 'footprint.backfill',
      params: { market: 'crypto', symbol: 'BTCUSDT', interval: '1m', limit: 100 },
      data: { jobId: 'bf-1', bars: [{ time: 1700000000000 }] },
    },
    {
      fn: () => client.reaggregateFootprint({ market: 'crypto', symbol: 'BTCUSDT', interval: '5m', tickSize: 10 }),
      method: 'footprint.reaggregate',
      params: { market: 'crypto', symbol: 'BTCUSDT', interval: '5m', tickSize: 10 },
      data: { bars: [{ time: 1700000000000, tickSize: 10 }] },
    },
    {
      fn: () => client.cancelBackfill({ jobId: 'bf-1' }),
      method: 'backfill.cancel',
      params: { jobId: 'bf-1' },
      data: { cancelled: true, jobId: 'bf-1' },
    },
    {
      fn: () => client.getHeatmapHistory({ market: 'crypto', symbol: 'BTCUSDT', from: 1000, to: 2000 }),
      method: 'heatmap.history',
      params: { market: 'crypto', symbol: 'BTCUSDT', from: 1000, to: 2000 },
      data: { snapshots: [{ ts: 1500, bids: [], asks: [] }] },
    },
  ];

  for (const c of cases) {
    const promise = c.fn();
    const callMsg = await waitForMessage(msg => msg.kind === 'call' && msg.method === c.method);
    assert.deepEqual(callMsg.params, c.params);
    port2.postMessage({ kind: 'res', id: callMsg.id, ok: true, data: c.data });
    const res = await promise;
    assert.deepEqual(res, c.data);
  }
});

test('R3 methods default params to {} when omitted and support AbortSignal opts', async t => {
  const { port1, port2, waitForMessage } = createPortHarness(t);
  const client = createDeskClient({ connect: () => port1 });

  const defaultPromise = client.cancelBackfill();
  const defaultCall = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'backfill.cancel');
  assert.deepEqual(defaultCall.params, {});
  port2.postMessage({ kind: 'res', id: defaultCall.id, ok: true, data: { cancelled: false } });
  assert.deepEqual(await defaultPromise, { cancelled: false });

  const controller = new AbortController();
  const abortPromise = client.backfillFootprint(
    { market: 'crypto', symbol: 'ETHUSDT', interval: '1m' },
    { signal: controller.signal },
  );
  const abortCall = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'footprint.backfill');
  controller.abort();

  await assert.rejects(abortPromise, err => err?.name === 'AbortError');
  const cancelMsg = await waitForMessage(msg => msg.kind === 'cancel' && msg.id === abortCall.id);
  assert.deepEqual(cancelMsg, { kind: 'cancel', id: abortCall.id });
});

test('R3 methods propagate engine error responses', async t => {
  const { port1, port2, waitForMessage } = createPortHarness(t);
  const client = createDeskClient({ connect: () => port1 });

  const promise = client.getHeatmapHistory({ market: 'crypto', symbol: 'BTCUSDT' });
  const callMsg = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'heatmap.history');
  port2.postMessage({
    kind: 'res',
    id: callMsg.id,
    ok: false,
    error: { code: 'RATE_LIMIT', message: 'too many requests', retryable: true },
  });

  await assert.rejects(
    promise,
    err => err?.message === 'too many requests' && err?.code === 'RATE_LIMIT' && err?.retryable === true,
  );
});
