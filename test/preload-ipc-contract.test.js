import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createDeskClient } from '../src/desk-client.js';

const PRELOAD_PATH = fileURLToPath(new URL('../electron/preload.cjs', import.meta.url));
const PRELOAD_SOURCE = readFileSync(PRELOAD_PATH, 'utf8');

const EXPECTED_ALLOWED_ACTIONS = [
  'settings.get',
  'settings.save',
  'secrets.status',
  'secrets.save',
  'window.detach',
  'window.fullscreen',
  'app.openDataDir',
  'logs.recent',
  'symbol.broadcast',
];

const EXPECTED_ALLOWED_EVENTS = [
  'access-changed',
  'desk-log',
  'select-symbol',
];

function createMockPort(label = 'port') {
  return {
    label,
    closed: false,
    close() {
      this.closed = true;
    },
  };
}

function toHostRealm(value) {
  if (Array.isArray(value)) return value.map(toHostRealm);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === null || proto?.constructor?.name === 'Object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = toHostRealm(v);
      }
      return out;
    }
  }
  return value;
}

function loadPreload({ origin = 'app://desk', invokeImpl } = {}) {
  const ipcListeners = new Map();
  const winListeners = new Map();
  const posted = [];
  const sent = [];
  const invoked = [];
  const exposedMainWorld = [];
  const requireCalls = [];

  const mockIpcRenderer = {
    on(channel, fn) {
      let set = ipcListeners.get(channel);
      if (!set) {
        set = new Set();
        ipcListeners.set(channel, set);
      }
      set.add(fn);
      return this;
    },
    addListener(channel, fn) {
      return this.on(channel, fn);
    },
    removeListener(channel, fn) {
      ipcListeners.get(channel)?.delete(fn);
      return this;
    },
    off(channel, fn) {
      return this.removeListener(channel, fn);
    },
    send(channel, ...args) {
      sent.push({ channel, args: args.map(toHostRealm) });
    },
    invoke(channel, ...args) {
      const hostArgs = args.map(toHostRealm);
      invoked.push({ channel, args: hostArgs });
      if (invokeImpl) return invokeImpl(channel, ...hostArgs);
      return Promise.resolve({ ok: true });
    },
    emit(channel, event, ...args) {
      for (const fn of [...(ipcListeners.get(channel) ?? [])]) {
        fn(event, ...args);
      }
    },
    listenersFor(channel) {
      return [...(ipcListeners.get(channel) ?? [])];
    },
    channels() {
      return [...ipcListeners.keys()];
    },
  };

  const mockContextBridge = {
    exposeInMainWorld(key, api) {
      exposedMainWorld.push({ key, api });
    },
  };

  const mockWin = {
    location: { origin },
    addEventListener(type, fn) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    postMessage(data, targetOrigin, transfer) {
      posted.push({
        data: toHostRealm(data),
        targetOrigin,
        ports: transfer ? [...transfer] : undefined,
      });
    },
    dispatchMessage(data, {
      source = mockWin,
      origin: eventOrigin = origin === 'null' ? '*' : origin,
      ports = [],
    } = {}) {
      const event = { source, origin: eventOrigin, data, ports };
      for (const fn of [...(winListeners.get('message') ?? [])]) {
        fn(event);
      }
    },
    dispatchEvent(type) {
      const event = { type };
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(event);
      }
    },
    listenersFor(type) {
      return [...(winListeners.get(type) ?? [])];
    },
  };

  const initialWinKeys = new Set(Object.keys(mockWin));

  const sandbox = {
    window: mockWin,
    location: mockWin.location,
  };

  const initialSandboxKeys = new Set(Object.keys(sandbox));
  const context = vm.createContext(sandbox);
  const cjsWrapper = vm.runInContext(
    `(function (exports, require, module) {\n${PRELOAD_SOURCE}\n})`,
    context,
    { filename: PRELOAD_PATH }
  );
  const mod = { exports: {} };
  const preloadRequire = specifier => {
    requireCalls.push(specifier);
    if (specifier === 'electron') {
      return {
        contextBridge: mockContextBridge,
        ipcRenderer: mockIpcRenderer,
      };
    }
    throw new Error(`Unexpected module require in preload: ${specifier}`);
  };
  cjsWrapper(mod.exports, preloadRequire, mod);

  return {
    ipcRenderer: mockIpcRenderer,
    contextBridge: mockContextBridge,
    win: mockWin,
    sandbox,
    posted,
    sent,
    invoked,
    exposedMainWorld,
    requireCalls,
    initialWinKeys,
    initialSandboxKeys,
  };
}

function flushMicrotasks() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

test('preload uses only electron ipcRenderer, calls no contextBridge.exposeInMainWorld, and never leaks require/process/fs/ipcRenderer', () => {
  const harness = loadPreload();

  assert.deepEqual(harness.requireCalls, ['electron']);
  assert.deepEqual(harness.exposedMainWorld, []);

  // No properties added onto window or VM global scope (e.g. desk, desktopApp, require, process, fs, ipcRenderer)
  assert.deepEqual(Object.keys(harness.win), [...harness.initialWinKeys]);
  assert.deepEqual(Object.keys(harness.sandbox), [...harness.initialSandboxKeys]);

  for (const forbidden of ['require', 'process', 'fs', 'ipcRenderer', 'contextBridge', 'desk', 'desktopApp']) {
    assert.equal(Object.hasOwn(harness.win, forbidden), false, `window must not expose ${forbidden}`);
    assert.equal(forbidden in harness.win, false, `window must not inherit ${forbidden}`);
  }
  for (const forbiddenGlobal of ['process', 'fs', 'ipcRenderer', 'contextBridge', 'desk', 'desktopApp', 'Buffer']) {
    assert.equal(Object.hasOwn(harness.sandbox, forbiddenGlobal), false, `sandbox must not expose ${forbiddenGlobal}`);
  }
});

test('engine-port buffers before request-engine-port, closes superseded pending ports, and forwards immediately once ready', () => {
  const harness = loadPreload({ origin: 'app://desk' });
  const port1 = createMockPort('p1');
  const port2 = createMockPort('p2');
  const port3 = createMockPort('p3');

  // Empty ports are ignored
  harness.ipcRenderer.emit('engine-port', { ports: [] });
  harness.ipcRenderer.emit('engine-port', {});
  assert.equal(harness.posted.length, 0);

  // Buffered before pageReady
  harness.ipcRenderer.emit('engine-port', { ports: [port1] });
  assert.equal(harness.posted.length, 0);
  assert.equal(port1.closed, false);

  // Superseding buffered port closes previous pending port
  harness.ipcRenderer.emit('engine-port', { ports: [port2] });
  assert.equal(port1.closed, true);
  assert.equal(port2.closed, false);
  assert.equal(harness.posted.length, 0);

  // Foreign source or mismatched origin must not mark pageReady or flush pending port
  harness.win.dispatchMessage('request-engine-port', { source: {}, origin: 'app://desk' });
  harness.win.dispatchMessage('request-engine-port', { source: harness.win, origin: 'https://evil.example' });
  assert.equal(harness.posted.length, 0);

  // Valid request-engine-port delivers pending port to exact origin
  harness.win.dispatchMessage({ type: 'request-engine-port' });
  assert.equal(harness.posted.length, 1);
  assert.equal(harness.posted[0].data, 'engine-port');
  assert.equal(harness.posted[0].targetOrigin, 'app://desk');
  assert.deepEqual(harness.posted[0].ports, [port2]);

  // Duplicate request-engine-port does not re-deliver cleared pendingPorts
  harness.win.dispatchMessage('request-engine-port');
  assert.equal(harness.posted.length, 1);

  // Subsequent engine-port after pageReady forwards immediately without closing
  harness.ipcRenderer.emit('engine-port', { ports: [port3] });
  assert.equal(port3.closed, false);
  assert.equal(harness.posted.length, 2);
  assert.equal(harness.posted[1].data, 'engine-port');
  assert.equal(harness.posted[1].targetOrigin, 'app://desk');
  assert.deepEqual(harness.posted[1].ports, [port3]);
});

test('engine-port and targetOrigin fall back to "*" when location.origin is "null"', () => {
  const harness = loadPreload({ origin: 'null' });
  const port = createMockPort('null-origin-port');

  harness.ipcRenderer.emit('engine-port', { ports: [port] });
  harness.win.dispatchMessage('request-engine-port', { origin: 'null' });

  assert.equal(harness.posted.length, 1);
  assert.equal(harness.posted[0].targetOrigin, '*');
  assert.deepEqual(harness.posted[0].ports, [port]);
});

test('desk-app-call forwards only allowlisted actions to ipcRenderer.invoke and handles resolve/reject/disallowed/foreign events', async () => {
  const harness = loadPreload({
    origin: 'app://desk',
    invokeImpl: async (_channel, { action, params }) => {
      if (action === 'settings.save') throw new Error('write failed');
      if (action === 'logs.recent') throw 'plain string failure';
      return { echoedAction: action, echoedParams: params };
    },
  });

  // Verify every allowlisted action forwards cleanly
  let callId = 0;
  for (const action of EXPECTED_ALLOWED_ACTIONS) {
    if (action === 'settings.save' || action === 'logs.recent') continue;
    const id = ++callId;
    const params = { seq: id };
    harness.win.dispatchMessage({ type: 'desk-app-call', id, action, params });
    await flushMicrotasks();

    const lastInvoked = harness.invoked.at(-1);
    assert.deepEqual(lastInvoked, {
      channel: 'desk-app-call',
      args: [{ action, params }],
    });
    const lastPosted = harness.posted.at(-1);
    assert.deepEqual(lastPosted.data, {
      type: 'desk-app-res',
      id,
      ok: true,
      data: { echoedAction: action, echoedParams: params },
    });
    assert.equal(lastPosted.targetOrigin, 'app://desk');
  }

  // Error rejection path
  harness.win.dispatchMessage({ type: 'desk-app-call', id: 100, action: 'settings.save', params: { theme: 'dark' } });
  await flushMicrotasks();
  assert.deepEqual(harness.posted.at(-1).data, {
    type: 'desk-app-res',
    id: 100,
    ok: false,
    error: 'write failed',
  });

  // Non-Error rejection path
  harness.win.dispatchMessage({ type: 'desk-app-call', id: 101, action: 'logs.recent', params: {} });
  await flushMicrotasks();
  assert.deepEqual(harness.posted.at(-1).data, {
    type: 'desk-app-res',
    id: 101,
    ok: false,
    error: 'plain string failure',
  });

  const invokedBeforeRejected = harness.invoked.length;

  // Disallowed actions, prototype properties, and non-strings must never invoke ipcRenderer
  for (const badAction of ['shell.exec', 'fs.readFile', 'toString', 'constructor', '__proto__', 123, null]) {
    const id = `bad-${String(badAction)}`;
    harness.win.dispatchMessage({ type: 'desk-app-call', id, action: badAction, params: {} });
    assert.equal(harness.invoked.length, invokedBeforeRejected);
    assert.deepEqual(harness.posted.at(-1).data, {
      type: 'desk-app-res',
      id,
      ok: false,
      error: '허용되지 않은 앱 요청입니다.',
    });
  }

  // Foreign source or wrong origin is ignored completely
  const postedBeforeForeign = harness.posted.length;
  harness.win.dispatchMessage(
    { type: 'desk-app-call', id: 'foreign-1', action: 'settings.get', params: {} },
    { source: {}, origin: 'app://desk' }
  );
  harness.win.dispatchMessage(
    { type: 'desk-app-call', id: 'foreign-2', action: 'settings.get', params: {} },
    { source: harness.win, origin: 'https://attacker.example' }
  );
  await flushMicrotasks();
  assert.equal(harness.invoked.length, invokedBeforeRejected);
  assert.equal(harness.posted.length, postedBeforeForeign);

  // restart-engine forwarding & source/origin guard
  harness.win.dispatchMessage({ type: 'restart-engine' }, { source: {}, origin: 'app://desk' });
  harness.win.dispatchMessage({ type: 'restart-engine' }, { source: harness.win, origin: 'https://attacker.example' });
  assert.equal(harness.sent.length, 0);

  harness.win.dispatchMessage({ type: 'restart-engine' });
  assert.deepEqual(harness.sent, [{ channel: 'restart-engine', args: [] }]);
});

test('desk-app-event and engine-state listener registration, allowlist filtering, and unsubscribe cleanup', t => {
  const harness = loadPreload({ origin: 'app://desk' });

  // Exact listener registration contract on ipcRenderer and window
  assert.deepEqual(harness.ipcRenderer.channels().sort(), ['desk-app-event', 'engine-port', 'engine-state']);
  assert.equal(harness.ipcRenderer.listenersFor('desk-app-event').length, 1);
  assert.equal(harness.ipcRenderer.listenersFor('engine-state').length, 1);
  assert.equal(harness.ipcRenderer.listenersFor('engine-port').length, 1);
  assert.equal(harness.win.listenersFor('message').length, 1);

  // Allowed desk-app-event forwarding
  for (const eventName of EXPECTED_ALLOWED_EVENTS) {
    const payload = { symbol: 'AAPL', ts: 12345 };
    harness.ipcRenderer.emit('desk-app-event', {}, { event: eventName, payload });
    assert.deepEqual(harness.posted.at(-1).data, {
      type: 'desk-app-event',
      event: eventName,
      payload,
    });
    assert.equal(harness.posted.at(-1).targetOrigin, 'app://desk');
  }

  // Disallowed / prototype / malformed desk-app-event payloads are dropped
  const postedAfterAllowed = harness.posted.length;
  for (const badPayload of [
    null,
    undefined,
    'select-symbol',
    { event: 'unknown-event', payload: {} },
    { event: 'toString', payload: {} },
    { event: 'constructor', payload: {} },
    { event: '__proto__', payload: {} },
    { event: 42, payload: {} },
  ]) {
    harness.ipcRenderer.emit('desk-app-event', {}, badPayload);
  }
  assert.equal(harness.posted.length, postedAfterAllowed);

  // engine-state forwarding with object and non-object payloads
  harness.ipcRenderer.emit('engine-state', {}, { status: 'crashed', code: 1, message: 'exited' });
  assert.deepEqual(harness.posted.at(-1).data, {
    type: 'engine-state',
    status: 'crashed',
    code: 1,
    message: 'exited',
  });

  harness.ipcRenderer.emit('engine-state', {}, null);
  assert.deepEqual(harness.posted.at(-1).data, { type: 'engine-state' });

  // Unsubscribe cleanup: page window listener + deskClient.onEngineState + ipcRenderer.removeListener
  const deskEventsA = [];
  const deskEventsB = [];
  const onMessageA = ev => {
    if (ev.data?.type === 'desk-app-event') deskEventsA.push(ev.data);
  };
  const onMessageB = ev => {
    if (ev.data?.type === 'desk-app-event') deskEventsB.push(ev.data);
  };
  harness.win.addEventListener('message', onMessageA);
  harness.win.addEventListener('message', onMessageB);

  // Wire window.postMessage to also notify window 'message' listeners like a browser does
  const originalPostMessage = harness.win.postMessage;
  harness.win.postMessage = (data, targetOrigin, transfer) => {
    originalPostMessage(data, targetOrigin, transfer);
    harness.win.dispatchMessage(data, {
      source: harness.win,
      origin: harness.win.location.origin,
      ports: transfer ?? [],
    });
  };

  const client = createDeskClient({ win: harness.win, connectTimeoutMs: 5000 });
  t.after(() => harness.win.dispatchEvent('pagehide'));

  const engineStates = [];
  const unsubState = client.onEngineState(state => engineStates.push(state));

  harness.ipcRenderer.emit('desk-app-event', {}, { event: 'select-symbol', payload: { symbol: 'NVDA' } });
  harness.ipcRenderer.emit('engine-state', {}, { status: 'restarting' });
  assert.equal(deskEventsA.length, 1);
  assert.equal(deskEventsB.length, 1);
  assert.deepEqual(engineStates, [{ status: 'restarting' }]);

  // Unsubscribe A and engineState listener; B remains subscribed
  harness.win.removeEventListener('message', onMessageA);
  unsubState();

  harness.ipcRenderer.emit('desk-app-event', {}, { event: 'desk-log', payload: { msg: 'ok' } });
  harness.ipcRenderer.emit('engine-state', {}, { status: 'ready' });
  assert.equal(deskEventsA.length, 1);
  assert.equal(deskEventsB.length, 2);
  assert.deepEqual(engineStates, [{ status: 'restarting' }]);

  // Unsubscribe preload's own ipcRenderer listeners and verify IPC emits no longer post to window
  const postedBeforeIpcUnsub = harness.posted.length;
  for (const fn of harness.ipcRenderer.listenersFor('desk-app-event')) {
    harness.ipcRenderer.removeListener('desk-app-event', fn);
  }
  for (const fn of harness.ipcRenderer.listenersFor('engine-state')) {
    harness.ipcRenderer.removeListener('engine-state', fn);
  }
  assert.equal(harness.ipcRenderer.listenersFor('desk-app-event').length, 0);
  assert.equal(harness.ipcRenderer.listenersFor('engine-state').length, 0);

  harness.ipcRenderer.emit('desk-app-event', {}, { event: 'access-changed', payload: { ok: true } });
  harness.ipcRenderer.emit('engine-state', {}, { status: 'error' });
  assert.equal(harness.posted.length, postedBeforeIpcUnsub);
  assert.equal(deskEventsB.length, 2);
});
