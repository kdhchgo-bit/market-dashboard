import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { startDeskService } from '../server/server.mjs';
import { STUDY_WORKER_CSP } from '../shared/app-routes.mjs';

function httpGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function expectWsRejected(url, wsOptions = {}, expectedStatuses = [401, 403]) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOptions);
    let settled = false;

    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };

    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      finish(reject, new Error(`Timed out waiting for WS rejection: ${url}`));
    }, 5000);

    ws.on('open', () => {
      try { ws.terminate(); } catch {}
      finish(reject, new Error(`Expected WS upgrade to be rejected, but it opened: ${url}`));
    });

    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode;
      res.resume();
      try { ws.terminate(); } catch {}
      if (expectedStatuses.includes(status)) {
        finish(resolve, status);
      } else {
        finish(reject, new Error(`Expected status in [${expectedStatuses.join(', ')}], got ${status}`));
      }
    });

    ws.on('error', (err) => {
      finish(resolve, err);
    });

    ws.on('close', () => {
      finish(resolve, null);
    });
  });
}

function openWs(url, wsOptions = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOptions);
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      reject(new Error(`Timed out opening WS: ${url}`));
    }, 5000);

    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.once('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      res.resume();
      try { ws.terminate(); } catch {}
      reject(new Error(`Unexpected HTTP ${res.statusCode} on WS upgrade`));
    });
  });
}

function createFakeWebSocketClass(tracker) {
  return class FakeUpstreamWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      super();
      this.url = url;
      this.readyState = FakeUpstreamWebSocket.CONNECTING;
      this.binaryType = 'arraybuffer';
      this.sent = [];
      this.closed = false;
      tracker.instances.push(this);
      queueMicrotask(() => {
        if (this.closed) return;
        this.readyState = FakeUpstreamWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }

    send(data) {
      this.sent.push(data);
    }

    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = FakeUpstreamWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
      tracker.onClose?.(this);
    }
  };
}

test('startDeskService binds 127.0.0.1, serves allowed routes with CSP, and rejects disallowed paths', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-web-http-'));
  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
    maxPayloadBytes: 4096,
  });

  try {
    const parsedUrl = new URL(service.url);
    assert.equal(parsedUrl.hostname, '127.0.0.1');
    assert.ok(Number.isInteger(service.port) && service.port > 0);
    assert.equal(Number(parsedUrl.port), service.port);

    const rootRes = await httpGet(service.port, '/');
    assert.equal(rootRes.statusCode, 200);
    const rootCsp = rootRes.headers['content-security-policy'];
    assert.equal(typeof rootCsp, 'string');
    assert.ok(
      rootCsp.includes(`connect-src ws://127.0.0.1:${service.port}`),
      `Expected CSP to include connect-src ws://127.0.0.1:${service.port}, got: ${rootCsp}`,
    );

    const workerRes = await httpGet(service.port, '/src/study-worker.js');
    assert.equal(workerRes.statusCode, 200);
    assert.equal(workerRes.headers['content-security-policy'], STUDY_WORKER_CSP);

    const passwdRes = await httpGet(service.port, '/etc/passwd');
    assert.equal(passwdRes.statusCode, 404);

    const serverRes = await httpGet(service.port, '/server/server.mjs');
    assert.equal(serverRes.statusCode, 404);
  } finally {
    await service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WebSocket upgrade rejects missing/wrong token, missing/evil Origin, evil Host, and oversized payloads (1009)', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-web-ws-sec-'));
  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
    maxPayloadBytes: 4096,
  });

  const validOrigin = `http://127.0.0.1:${service.port}`;

  try {
    // No token
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/`,
      { origin: validOrigin },
      [401],
    );

    // Wrong token
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/?t=wrong`,
      { origin: validOrigin },
      [401],
    );

    // Evil Origin
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/?t=${service.token}`,
      { origin: 'http://evil.example' },
      [403],
    );

    // Missing Origin
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/?t=${service.token}`,
      {},
      [403],
    );

    // Evil Host
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/?t=${service.token}`,
      {
        origin: validOrigin,
        headers: { Host: `evil.example:${service.port}` },
      },
      [403],
    );

    // Oversized message > maxPayloadBytes (4096) closes with 1009
    const ws = await openWs(`ws://127.0.0.1:${service.port}/?t=${service.token}`, {
      origin: validOrigin,
    });

    const closeCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.terminate(); } catch {}
        reject(new Error('Timed out waiting for 1009 close on oversized message'));
      }, 5000);

      ws.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      ws.once('error', () => {});

      const oversized = JSON.stringify({
        kind: 'call',
        id: 'oversized-1',
        method: 'access.get',
        params: { pad: 'x'.repeat(5000) },
      });
      assert.ok(Buffer.byteLength(oversized, 'utf8') > 4096);
      ws.send(oversized);
    });

    assert.equal(closeCode, 1009);
  } finally {
    await service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WebSocket handles sub + call("access.get") and cleans up server-side subscriptions on client close', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-web-ws-ok-'));
  let resolveUpstreamClosed;
  const upstreamClosedPromise = new Promise((resolve) => {
    resolveUpstreamClosed = resolve;
  });
  const tracker = {
    instances: [],
    onClose: () => resolveUpstreamClosed(),
  };

  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
    maxPayloadBytes: 4096,
    WebSocket: createFakeWebSocketClass(tracker),
  });

  try {
    const ws = await openWs(`ws://127.0.0.1:${service.port}/?t=${service.token}`, {
      origin: `http://127.0.0.1:${service.port}`,
    });

    const accessResPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for access.get response')), 5000);
      const onMessage = (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.kind === 'res' && msg.id === 'call-access') {
          clearTimeout(timer);
          ws.off('message', onMessage);
          resolve(msg);
        }
      };
      ws.on('message', onMessage);
    });

    const subOpenPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for sub open event')), 5000);
      const onMessage = (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.kind === 'event' && msg.id === 'sub-1' && msg.event?.type === 'open') {
          clearTimeout(timer);
          ws.off('message', onMessage);
          resolve(msg);
        }
      };
      ws.on('message', onMessage);
    });

    ws.send(JSON.stringify({ kind: 'call', id: 'call-access', method: 'access.get', params: {} }));
    ws.send(JSON.stringify({
      kind: 'sub',
      id: 'sub-1',
      channel: 'trades',
      params: { market: 'upbit', symbol: 'KRW-BTC' },
    }));

    const [accessRes, subOpen] = await Promise.all([accessResPromise, subOpenPromise]);
    assert.equal(accessRes.ok, true);
    assert.equal(typeof accessRes.data, 'object');
    assert.equal(subOpen.event.type, 'open');
    assert.equal(tracker.instances.length, 1);
    assert.equal(tracker.instances[0].closed, false);

    // Simulate closing the browser tab
    ws.close();
    await Promise.race([
      upstreamClosedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for server-side sub cleanup')), 5000)),
    ]);
    assert.equal(tracker.instances[0].closed, true);
  } finally {
    await service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('service.close() is idempotent and releases SQLite/data directory locks for rmSync', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-web-close-'));
  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
    maxPayloadBytes: 4096,
  });

  await service.close();
  // Idempotent second close
  await service.close();

  rmSync(tmpDir, { recursive: true, force: true });
  assert.equal(existsSync(tmpDir), false);
});

test('electron-builder.json excludes server, ws-port.js, and ws from packaged Electron app', () => {
  const builderPath = fileURLToPath(new URL('../electron/electron-builder.json', import.meta.url));
  const config = JSON.parse(readFileSync(builderPath, 'utf8'));
  assert.ok(Array.isArray(config.files));
  assert.ok(config.files.includes('!server/**/*'));
  assert.ok(config.files.includes('!src/ws-port.js'));
  assert.ok(config.files.includes('!node_modules/ws/**/*'));
});
