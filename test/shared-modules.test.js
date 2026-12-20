import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import {
  createEngineHost,
  safePost,
  cleanupClient,
} from '../shared/engine-host.mjs';
import {
  CONTENT_TYPES,
  STUDY_WORKER_CSP,
  createRouteLocator,
  buildDocumentCsp,
} from '../shared/app-routes.mjs';

function createMockPort({ throwOnPost = false } = {}) {
  const emitter = new EventEmitter();
  const messages = [];
  let started = false;
  let closed = false;

  return {
    on: (event, handler) => emitter.on(event, handler),
    emit: (event, payload) => emitter.emit(event, payload),
    postMessage(msg) {
      if (throwOnPost) throw new Error('port disconnected');
      messages.push(msg);
    },
    start() {
      started = true;
    },
    close() {
      closed = true;
    },
    get messages() { return messages; },
    get started() { return started; },
    get closed() { return closed; },
  };
}

function tick() {
  return new Promise(resolve => setImmediate(resolve));
}

test('safePost swallows postMessage errors and delivers valid messages', () => {
  const goodPort = createMockPort();
  safePost(goodPort, { kind: 'res', id: 1, ok: true });
  assert.deepEqual(goodPort.messages, [{ kind: 'res', id: 1, ok: true }]);

  const badPort = createMockPort({ throwOnPost: true });
  assert.doesNotThrow(() => safePost(badPort, { kind: 'res', id: 1, ok: true }));
});

test('cleanupClient aborts controllers, closes subscriptions, and tolerates null', () => {
  assert.doesNotThrow(() => cleanupClient(null));
  assert.doesNotThrow(() => cleanupClient(undefined));

  const controller = new AbortController();
  let subClosed = false;
  const state = {
    controllers: new Map([['c1', controller]]),
    subs: new Map([['s1', { close() { subClosed = true; } }]]),
  };

  cleanupClient(state);

  assert.equal(controller.signal.aborted, true);
  assert.equal(subClosed, true);
  assert.equal(state.controllers.size, 0);
  assert.equal(state.subs.size, 0);
});

test('createEngineHost: call success, error, duplicate ID (CONFLICT), and cancel (ABORTED)', async () => {
  let pendingReject = null;
  let observedSignal = null;

  const engine = {
    async call(method, params, { signal }) {
      if (method === 'ok') {
        return { echo: params };
      }
      if (method === 'fail') {
        const err = new Error('bad param');
        err.code = 'INVALID_ARGUMENT';
        err.retryable = false;
        throw err;
      }
      if (method === 'unknownFail') {
        throw new Error('boom');
      }
      if (method === 'hang') {
        observedSignal = signal;
        return new Promise((_, reject) => {
          pendingReject = reject;
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        });
      }
      return null;
    },
    subscribe() {
      return { close() {} };
    },
  };

  const host = createEngineHost({ engine });
  const port = createMockPort();
  host.attachClient(port);
  assert.equal(port.started, true);
  assert.equal(host.clientCount(), 1);

  // 1. Success call
  port.emit('message', { kind: 'call', id: 'req-1', method: 'ok', params: { x: 42 } });
  await tick();
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'req-1',
    ok: true,
    data: { echo: { x: 42 } },
  });

  // 2. Error call (known error code)
  port.emit('message', { kind: 'call', id: 'req-2', method: 'fail' });
  await tick();
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'req-2',
    ok: false,
    error: { code: 'INVALID_ARGUMENT', message: 'bad param', retryable: false },
  });

  // 3. Error call (unknown error -> INTERNAL)
  port.emit('message', { kind: 'call', id: 'req-3', method: 'unknownFail' });
  await tick();
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'req-3',
    ok: false,
    error: { code: 'INTERNAL', message: 'boom', retryable: false },
  });

  // 4. Duplicate ID -> CONFLICT & cancel -> ABORTED
  port.emit('message', { kind: 'call', id: 'req-hang', method: 'hang' });
  await tick();
  assert.equal(observedSignal?.aborted, false);

  port.emit('message', { kind: 'call', id: 'req-hang', method: 'ok' });
  await tick();
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'req-hang',
    ok: false,
    error: { code: 'CONFLICT', message: '중복된 요청 ID입니다.', retryable: false },
  });

  port.emit('message', { kind: 'cancel', id: 'req-hang' });
  await tick();
  assert.equal(observedSignal?.aborted, true);
  assert.ok(pendingReject !== null);
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'req-hang',
    ok: false,
    error: { code: 'ABORTED', message: 'cancelled', retryable: false },
  });

  await host.shutdown();
  assert.equal(host.clientCount(), 0);
});

test('createEngineHost: sub, ack, unsub, and duplicate sub ID (CONFLICT)', async () => {
  let emitFn = null;
  const ackedSeqs = [];
  let subClosedCount = 0;

  const engine = {
    async call() { return null; },
    subscribe(channel, params, emit) {
      emitFn = emit;
      return {
        ack(seq) { ackedSeqs.push(seq); },
        close() { subClosedCount += 1; },
      };
    },
  };

  const host = createEngineHost({ engine });
  const port = createMockPort();
  host.attachClient(port);

  // Subscribe
  port.emit('message', { kind: 'sub', id: 'sub-1', channel: 'trades', params: { symbol: 'BTC' } });
  await tick();
  assert.equal(typeof emitFn, 'function');

  // Duplicate sub ID -> CONFLICT
  port.emit('message', { kind: 'sub', id: 'sub-1', channel: 'trades' });
  await tick();
  assert.deepEqual(port.messages.shift(), {
    kind: 'res',
    id: 'sub-1',
    ok: false,
    error: { code: 'CONFLICT', message: '이미 사용 중인 구독 ID입니다.', retryable: false },
  });

  // Emit events and ack
  emitFn({ type: 'data', price: 100 });
  emitFn({ type: 'data', price: 101 });
  assert.deepEqual(port.messages.shift(), {
    kind: 'event',
    id: 'sub-1',
    seq: 1,
    event: { type: 'data', price: 100 },
  });
  assert.deepEqual(port.messages.shift(), {
    kind: 'event',
    id: 'sub-1',
    seq: 2,
    event: { type: 'data', price: 101 },
  });

  port.emit('message', { kind: 'ack', id: 'sub-1', seq: 2 });
  port.emit('message', { kind: 'ack', id: 'sub-1', seq: 0 }); // ignored (non-positive)
  await tick();
  assert.deepEqual(ackedSeqs, [2]);

  // Unsub closes handle and stops further emissions
  port.emit('message', { kind: 'unsub', id: 'sub-1' });
  await tick();
  assert.equal(subClosedCount, 1);

  emitFn({ type: 'data', price: 102 });
  assert.equal(port.messages.length, 0);

  await host.shutdown();
});

test('createEngineHost: close event cleans up client controllers and subscriptions', async () => {
  let activeSignal = null;
  let subClosed = false;

  const engine = {
    async call(_method, _params, { signal }) {
      activeSignal = signal;
      return new Promise(() => {});
    },
    subscribe() {
      return {
        close() { subClosed = true; },
      };
    },
  };

  const host = createEngineHost({ engine });
  const port = createMockPort();
  host.attachClient(port);
  assert.equal(host.clientCount(), 1);

  port.emit('message', { kind: 'call', id: 'c1', method: 'pending' });
  port.emit('message', { kind: 'sub', id: 's1', channel: 'book' });
  await tick();

  assert.equal(activeSignal?.aborted, false);
  assert.equal(subClosed, false);

  port.emit('close');
  assert.equal(host.clientCount(), 0);
  assert.equal(activeSignal?.aborted, true);
  assert.equal(subClosed, true);
});

test('createEngineHost: shutdown cleans up all clients, closes ports and engine, sets clientCount to 0', async () => {
  const signals = [];
  let subClosedCount = 0;
  let engineClosed = false;

  const engine = {
    async call(_method, _params, { signal }) {
      signals.push(signal);
      return new Promise(() => {});
    },
    subscribe() {
      return {
        close() { subClosedCount += 1; },
      };
    },
    async close() {
      engineClosed = true;
    },
  };

  const host = createEngineHost({ engine });
  const port1 = createMockPort();
  const port2 = createMockPort();
  host.attachClient(port1);
  host.attachClient(port2);
  assert.equal(host.clientCount(), 2);

  port1.emit('message', { kind: 'call', id: 'c1', method: 'pending' });
  port2.emit('message', { kind: 'sub', id: 's1', channel: 'trades' });
  await tick();

  await host.shutdown();

  assert.equal(host.clientCount(), 0);
  assert.equal(signals[0].aborted, true);
  assert.equal(subClosedCount, 1);
  assert.equal(port1.closed, true);
  assert.equal(port2.closed, true);
  assert.equal(engineClosed, true);

  // Attaching after shutdown closes port immediately without registering
  const port3 = createMockPort();
  host.attachClient(port3);
  assert.equal(host.clientCount(), 0);
  assert.equal(port3.closed, true);
});

test('app-routes: CONTENT_TYPES and STUDY_WORKER_CSP constants', () => {
  assert.equal(CONTENT_TYPES['.html'], 'text/html');
  assert.equal(CONTENT_TYPES['.css'], 'text/css');
  assert.equal(CONTENT_TYPES['.js'], 'text/javascript');
  assert.equal(CONTENT_TYPES['.mjs'], 'text/javascript');
  assert.equal(Object.isFrozen(CONTENT_TYPES), true);

  assert.match(STUDY_WORKER_CSP, /default-src 'none'/);
  assert.match(STUDY_WORKER_CSP, /script-src 'self' 'unsafe-eval'/);
  assert.match(STUDY_WORKER_CSP, /connect-src 'none'/);
});

test('createRouteLocator resolves allowed routes, rejects traversal/disallowed paths, and supports protoMode', () => {
  const root = join('C:', 'app');
  const here = join('C:', 'here');

  const locate = createRouteLocator({ root, here, protoMode: false });

  assert.equal(locate('/'), join(root, 'index.html'));
  assert.equal(locate('/detached'), join(root, 'detached.html'));
  assert.equal(locate('/detached.html'), join(root, 'detached.html'));
  assert.equal(locate('/src/main.js'), join(root, '/src/main.js'));
  assert.equal(locate('/src/app-2.css'), join(root, '/src/app-2.css'));
  assert.equal(locate('/vendor/pinets.mjs'), join(root, 'node_modules/pinets/dist/pinets.min.browser.es.js'));
  assert.equal(locate('/vendor/openalgo/index.mjs'), join(root, 'node_modules/openalgo-charts/dist', 'index.mjs'));
  assert.equal(locate('/vendor/open-dom-heatmap/index.js'), join(root, 'vendor/open-dom-heatmap', 'index.js'));

  // Traversal & disallowed paths -> undefined
  const disallowed = [
    '/../secret.js',
    '/src/../secret.js',
    '/src/sub/main.js',
    '/src/main.mjs',
    '/src/Main.js',
    '/vendor/openalgo/../secret.mjs',
    '/vendor/openalgo/sub/index.mjs',
    '/vendor/openalgo/index.js',
    '/vendor/open-dom-heatmap/index.mjs',
    '/vendor/open-dom-heatmap/sub/index.js',
    '/proto.js',
    '/package.json',
    '/unknown',
  ];
  for (const pathname of disallowed) {
    assert.equal(locate(pathname), undefined, `Expected undefined for ${pathname}`);
  }

  // protoMode: true
  const locateProto = createRouteLocator({ root, here, protoMode: true });
  assert.equal(locateProto('/'), join(here, 'proto', 'index.html'));
  assert.equal(locateProto('/proto.js'), join(here, 'proto', 'proto.js'));
  assert.equal(locateProto('/detached'), join(root, 'detached.html'));
  assert.equal(locateProto('/src/main.js'), join(root, '/src/main.js'));
});

test('buildDocumentCsp handles missing/present importmap with CRLF normalization and connectSrc', () => {
  // Without importmap, default connectSrc ('none')
  const plainHtml = '<html><head></head><body></body></html>';
  const plainCsp = buildDocumentCsp(plainHtml);
  assert.match(plainCsp, /script-src 'self';/);
  assert.match(plainCsp, /connect-src 'none';/);
  assert.match(plainCsp, /default-src 'none';/);
  assert.match(plainCsp, /object-src 'none';/);

  // With importmap: CRLF normalized to LF before sha256 hashing
  const importmapLf = '{\n  "imports": {\n    "pinets": "/vendor/pinets.mjs"\n  }\n}';
  const importmapCrlf = importmapLf.replace(/\n/g, '\r\n');
  const expectedHash = createHash('sha256').update(importmapLf).digest('base64');

  const htmlLf = `<script type="importmap">${importmapLf}</script>`;
  const htmlCrlf = Buffer.from(`<script type="importmap">${importmapCrlf}</script>`, 'utf8');

  const cspLf = buildDocumentCsp(htmlLf);
  const cspCrlf = buildDocumentCsp(htmlCrlf);

  assert.equal(cspCrlf, cspLf);
  assert.match(cspCrlf, new RegExp(`script-src 'self' 'sha256-${expectedHash.replace(/[+/=]/g, '\\$&')}';`));
  assert.match(cspCrlf, /connect-src 'none';/);

  // Custom connectSrc
  const customCsp = buildDocumentCsp(htmlCrlf, { connectSrc: 'ws://127.0.0.1:5173' });
  assert.match(customCsp, /connect-src ws:\/\/127\.0\.0\.1:5173;/);
  assert.match(customCsp, new RegExp(`script-src 'self' 'sha256-${expectedHash.replace(/[+/=]/g, '\\$&')}';`));
});
