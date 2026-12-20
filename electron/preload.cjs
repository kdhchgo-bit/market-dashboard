// MessagePorts cannot cross contextBridge, so hand the engine port to the page itself.
const { ipcRenderer } = require('electron');

const ALLOWED_ACTIONS = Object.freeze({
  'settings.get': true,
  'app.licenses': true,
  'settings.save': true,
  'secrets.status': true,
  'secrets.save': true,
  'window.detach': true,
  'window.fullscreen': true,
  'app.openDataDir': true,
  'logs.recent': true,
  'symbol.broadcast': true,
  'journal.read': true,
  'journal.append': true,
});

const ALLOWED_EVENTS = Object.freeze({
  'access-changed': true,
  'desk-log': true,
  'select-symbol': true,
  'system-resume': true,
});

let pendingPorts = null;
let pageReady = false;
let portToken = null;
let stateToken = null;

function targetOrigin() {
  return typeof location !== 'undefined' && typeof location.origin === 'string' && location.origin && location.origin !== 'null'
    ? location.origin
    : '*';
}

function deliver(ports) {
  const origin = targetOrigin();
  if (!origin || !ports || ports.length === 0) return;
  if (portToken) {
    const token = portToken;
    portToken = null;
    window.postMessage({ type: 'engine-port', token }, origin, ports);
    return;
  }
  window.postMessage('engine-port', origin, ports);
}

function deliverState(data, origin) {
  const msg = { type: 'engine-state', ...data };
  if (stateToken) msg.token = stateToken;
  window.postMessage(msg, origin);
}

ipcRenderer.on('engine-port', event => {
  const ports = Array.from(event.ports ?? []);
  if (ports.length === 0) return;
  if (pageReady) {
    deliver(ports);
    return;
  }
  if (pendingPorts) {
    for (const port of pendingPorts) port.close();
  }
  pendingPorts = ports;
});

ipcRenderer.on('engine-state', (_event, payload) => {
  const origin = targetOrigin();
  const data = payload && typeof payload === 'object' ? payload : {};
  deliverState(data, origin);
});

ipcRenderer.on('desk-app-event', (_event, payload) => {
  const origin = targetOrigin();
  if (!origin) return;
  const eventName = payload?.event;
  if (typeof eventName !== 'string' || !Object.hasOwn(ALLOWED_EVENTS, eventName)) return;
  window.postMessage(
    { type: 'desk-app-event', event: eventName, payload: payload?.payload },
    origin
  );
});

window.addEventListener('message', event => {
  if (event.source !== window) return;
  const origin = targetOrigin();
  if (origin !== '*' && event.origin !== origin) return;
  if (event.data === 'request-engine-port' || event.data?.type === 'request-engine-port') {
    const incomingPortToken = typeof event.data?.token === 'string' && event.data.token && event.data.token.length <= 128
      ? event.data.token
      : null;
    const incomingStateToken = typeof event.data?.stateToken === 'string' && event.data.stateToken && event.data.stateToken.length <= 128
      ? event.data.stateToken
      : null;
    if (!pageReady) {
      pageReady = true;
      if (incomingStateToken && !stateToken) stateToken = incomingStateToken;
      if (incomingPortToken) portToken = incomingPortToken;
    } else if (stateToken && incomingStateToken === stateToken && incomingPortToken) {
      portToken = incomingPortToken;
    }
    if (pendingPorts) {
      const ports = pendingPorts;
      pendingPorts = null;
      deliver(ports);
    }
    return;
  }
  if (event.data?.type === 'restart-engine') {
    ipcRenderer.send('restart-engine');
    return;
  }
  if (event.data?.type === 'desk-app-call') {
    const { id, action, params } = event.data;
    const validId = (typeof id === 'string' && id.length > 0 && id.length <= 128)
      || (typeof id === 'number' && Number.isFinite(id));
    if (!validId) return;
    if (typeof action !== 'string' || !Object.hasOwn(ALLOWED_ACTIONS, action)) {
      window.postMessage(
        { type: 'desk-app-res', id, ok: false, error: '허용되지 않은 앱 요청입니다.' },
        origin
      );
      return;
    }
    const safeParams = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    ipcRenderer
      .invoke('desk-app-call', { action, params: safeParams })
      .then(data => {
        window.postMessage({ type: 'desk-app-res', id, ok: true, data }, origin);
      })
      .catch(err => {
        const raw = typeof err?.message === 'string' ? err.message : String(err ?? '');
        const clean = raw
          .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
          .replace(/\r?\n\s*at\s+[\s\S]*$/, '')
          .trim() || '앱 요청 처리 중 오류가 발생했습니다.';
        window.postMessage(
          { type: 'desk-app-res', id, ok: false, error: clean },
          origin
        );
      });
  }
});
