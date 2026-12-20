import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { redactSecrets, sanitizeJournalEntry, startDeskService } from '../server/server.mjs';
import { createWsHost } from '../server/ws-host.mjs';

function httpGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET',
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
      finish(reject, new Error(`Expected WS upgrade rejection, but opened: ${url}`));
    });
    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode;
      res.resume();
      try { ws.terminate(); } catch {}
      if (expectedStatuses.includes(status)) finish(resolve, status);
      else finish(reject, new Error(`Expected [${expectedStatuses.join(',')}], got ${status}`));
    });
    ws.on('error', (err) => finish(resolve, err));
    ws.on('close', () => finish(resolve, null));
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
      reject(new Error(`Unexpected HTTP ${res.statusCode}`));
    });
  });
}

test('#19 / M3: redactSecrets masks ?t= and &t= tokens and startDeskService stdout omits ?t=<SECRET>', async () => {
  assert.equal(
    redactSecrets('open http://127.0.0.1:5173/?t=deadbeef1234&view=1'),
    'open http://127.0.0.1:5173/?t=[REDACTED]&view=1',
  );
  assert.equal(
    redactSecrets('ws://127.0.0.1:5173/?foo=bar&t=secret999'),
    'ws://127.0.0.1:5173/?foo=bar&t=[REDACTED]',
  );

  const tmpDir = mkdtempSync(join(tmpdir(), 'md-r6f-stdout-'));
  const logged = [];
  const origLog = console.log;
  console.log = (...args) => {
    logged.push(args.map(String).join(' '));
  };

  let service;
  try {
    service = await startDeskService({
      port: 0,
      open: false,
      silent: false,
      dataDirectory: tmpDir,
      envFile: join(tmpDir, '.env.nonexistent'),
    });

    assert.equal(logged.length, 1);
    assert.equal(logged[0], `http://127.0.0.1:${service.port}/`);
    assert.equal(logged[0].includes('?t='), false);
    assert.equal(logged[0].includes(service.token), false);
  } finally {
    console.log = origLog;
    await service?.close?.();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#20 / M1: HTML documents include frame-ancestors none + Referrer-Policy no-referrer and Origin bypass defaults to false', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-r6f-sec-'));
  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
  });

  try {
    for (const path of ['/', '/detached', '/detached.html']) {
      const res = await httpGet(service.port, path);
      assert.equal(res.statusCode, 200, `Expected 200 for ${path}`);
      assert.equal(res.headers['referrer-policy'], 'no-referrer');
      assert.match(res.headers['content-security-policy'] || '', /frame-ancestors 'none'/);
    }

    // Default Origin bypass is false: even x-marketdesk-client: mcp + Bearer token without Origin is rejected (403)
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/`,
      {
        headers: {
          'x-marketdesk-client': 'mcp',
          authorization: `Bearer ${service.token}`,
        },
      },
      [403],
    );
  } finally {
    await service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#20: explicit allowMissingOriginForTokenClients requires both mcp header and Bearer token', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-r6f-mcp-opt-'));
  const service = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    allowMissingOriginForTokenClients: true,
    dataDirectory: tmpDir,
    envFile: join(tmpDir, '.env.nonexistent'),
  });

  try {
    // Missing Bearer (query token only) without Origin is still rejected with 403
    await expectWsRejected(
      `ws://127.0.0.1:${service.port}/?t=${service.token}`,
      {
        headers: {
          'x-marketdesk-client': 'mcp',
        },
      },
      [403],
    );

    // Valid mcp header + Bearer token without Origin succeeds
    const ws = await openWs(`ws://127.0.0.1:${service.port}/`, {
      headers: {
        'x-marketdesk-client': 'mcp',
        authorization: `Bearer ${service.token}`,
      },
    });
    ws.close();
  } finally {
    await service.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#21: createWsHost validates app-call id (string|number) and guards bufferedAmount on fanout', async () => {
  const attachedPorts = [];
  const fakeHost = {
    attachClient(port) {
      attachedPorts.push(port);
    },
  };
  const appCalls = [];
  const wsHost = createWsHost({
    host: fakeHost,
    token: 'test-token-1234',
    allowedPorts: [0],
    maxBufferedBytes: 128,
    onAppCall: async (action, params) => {
      appCalls.push({ action, params });
      return { ok: true, action };
    },
  });

  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  // Re-create with actual bound port
  await wsHost.close();
  const wsHost2 = createWsHost({
    host: fakeHost,
    token: 'test-token-1234',
    allowedPorts: [port],
    maxBufferedBytes: 64,
    onAppCall: async (action, params) => {
      appCalls.push({ action, params });
      return { echo: action };
    },
  });
  server.on('upgrade', wsHost2.handleUpgrade);

  try {
    const ws = await openWs(`ws://127.0.0.1:${port}/?t=test-token-1234`, {
      origin: `http://127.0.0.1:${port}`,
    });

    const received = [];
    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString('utf8')));
    });

    // Invalid ids must be ignored without invoking onAppCall
    ws.send(JSON.stringify({ kind: 'app-call', action: 'ping' }));
    ws.send(JSON.stringify({ kind: 'app-call', id: null, action: 'ping' }));
    ws.send(JSON.stringify({ kind: 'app-call', id: '', action: 'ping' }));
    ws.send(JSON.stringify({ kind: 'app-call', id: { bad: 1 }, action: 'ping' }));

    // Valid string and number ids must succeed
    ws.send(JSON.stringify({ kind: 'app-call', id: 'str-1', action: 'ping-str' }));
    ws.send(JSON.stringify({ kind: 'app-call', id: 42, action: 'ping-num' }));

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(
      appCalls.map((c) => c.action),
      ['ping-str', 'ping-num'],
    );
    assert.deepEqual(
      received.map((m) => [m.kind, m.id, m.ok]),
      [
        ['app-res', 'str-1', true],
        ['app-res', 42, true],
      ],
    );

    // Backpressure guard: when bufferedAmount > maxBufferedBytes (64), subsequent fanout is skipped
    const beforeCount = received.length;
    wsHost2.broadcastAppEvent('small', { a: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.length, beforeCount + 1);

    ws._socket?.pause?.();
    // Fill TCP/WS write buffer > 64 bytes while client socket is paused, then emit 'dropped'
    const bigPad = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 20; i += 1) {
      wsHost2.broadcastAppEvent('fill', { i, pad: bigPad });
    }
    wsHost2.broadcastAppEvent('dropped', { marker: 'must-skip' });
    ws._socket?.resume?.();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const eventsAfter = received.slice(beforeCount + 1).map((m) => m.event);
    assert.ok(!eventsAfter.includes('dropped'), `Expected 'dropped' event to be skipped under backpressure, got: ${eventsAfter.join(',')}`);

    ws.close();
  } finally {
    await wsHost2.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('createWsHost rejects duplicate in-flight app-call id with CONFLICT and cleans up in finally', async () => {
  const fakeHost = { attachClient() {} };
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    // resolved when first call enters onAppCall
    releaseFirst = resolve;
  });
  let finishFirst;
  const firstGate = new Promise((resolve) => {
    finishFirst = resolve;
  });

  const calls = [];
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const wsHost = createWsHost({
    host: fakeHost,
    token: 'test-token-dup',
    allowedPorts: [port],
    onAppCall: async (action) => {
      calls.push(action);
      if (action === 'slow') {
        releaseFirst();
        await firstGate;
      }
      return { action };
    },
  });
  server.on('upgrade', wsHost.handleUpgrade);

  try {
    const ws = await openWs(`ws://127.0.0.1:${port}/?t=test-token-dup`, {
      origin: `http://127.0.0.1:${port}`,
    });

    const received = [];
    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString('utf8')));
    });

    // Send first slow call with id 'dup-1'
    ws.send(JSON.stringify({ kind: 'app-call', id: 'dup-1', action: 'slow' }));
    await firstStarted;

    // Send duplicate in-flight call with same id 'dup-1'
    ws.send(JSON.stringify({ kind: 'app-call', id: 'dup-1', action: 'fast-dup' }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      kind: 'app-res',
      id: 'dup-1',
      ok: false,
      error: {
        code: 'CONFLICT',
        message: 'duplicate in-flight app-call id',
        retryable: false,
      },
    });
    assert.deepEqual(calls, ['slow']);

    // Release first call and verify it resolves and cleans up inflightAppIds
    finishFirst();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.length, 2);
    assert.deepEqual(received[1], {
      kind: 'app-res',
      id: 'dup-1',
      ok: true,
      data: { action: 'slow' },
    });

    // Reusing the same id after completion should now succeed
    ws.send(JSON.stringify({ kind: 'app-call', id: 'dup-1', action: 'reuse' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.length, 3);
    assert.deepEqual(received[2], {
      kind: 'app-res',
      id: 'dup-1',
      ok: true,
      data: { action: 'reuse' },
    });
    assert.deepEqual(calls, ['slow', 'reuse']);

    ws.close();
  } finally {
    await wsHost.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ENG-M4-JOURNAL-SERVER: journal.append whitelists fields and enforces length/payload bounds', async () => {
  const baseEntry = {
    symbol: ' BTCUSDT ',
    view: '진입 후보',
    side: 'long',
    reasons: [' 거래량 증가 ', '지지선 확인'],
    invalidation: '90000 하향 이탈',
    confidence: 0.8,
    data_quality: { mode: 'realtime', unexpectedNested: 'strip-me' },
    t: '2026-11-27T09:15:00.000Z',
  };

  // Unit checks on sanitizeJournalEntry
  const sanitized = sanitizeJournalEntry({
    ...baseEntry,
    unknownField: 'should-be-stripped',
    __extra: { a: 1 },
  });
  assert.deepEqual(sanitized, {
    symbol: 'BTCUSDT',
    view: '진입 후보',
    side: 'long',
    reasons: ['거래량 증가', '지지선 확인'],
    invalidation: '90000 하향 이탈',
    confidence: 0.8,
    data_quality: { mode: 'realtime' },
    t: '2026-11-27T09:15:00.000Z',
  });
  assert.equal('unknownField' in sanitized, false);
  assert.equal('unexpectedNested' in sanitized.data_quality, false);

  const invalidPayloads = [
    ['symbol > 30 chars', { ...baseEntry, symbol: 'S'.repeat(31) }],
    ['reasons > 10 items', { ...baseEntry, reasons: Array.from({ length: 11 }, (_, i) => `reason-${i}`) }],
    ['reason item > 500 chars', { ...baseEntry, reasons: ['R'.repeat(501)] }],
    ['invalidation > 2000 chars', { ...baseEntry, invalidation: 'I'.repeat(2001) }],
    ['total serialized payload > 16KB', { ...baseEntry, extraHuge: 'X'.repeat(17000) }],
  ];
  for (const [label, payload] of invalidPayloads) {
    assert.throws(
      () => sanitizeJournalEntry(payload),
      (err) => err?.code === 'INVALID_ARGUMENT',
      `sanitizeJournalEntry should reject: ${label}`,
    );
  }

  // End-to-end WebSocket app-call boundary check
  const dataDir = mkdtempSync(join(tmpdir(), 'md-r6f-journal-'));
  const service = await startDeskService({
    port: 0,
    token: 'test-token-journal-m4',
    dataDirectory: dataDir,
    envFile: join(dataDir, '.env.nonexistent'),
    open: false,
    silent: true,
  });

  const rpcCall = (ws, id, action, params) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`RPC timeout for ${action}`)), 5000);
    const onMessage = (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.kind === 'app-res' && msg.id === id) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ kind: 'app-call', id, action, params }));
  });

  try {
    const ws = await openWs(`ws://127.0.0.1:${service.port}/?t=${service.token}`, {
      origin: `http://127.0.0.1:${service.port}`,
    });

    const okRes = await rpcCall(ws, 'j-ok', 'journal.append', {
      entry: {
        ...baseEntry,
        maliciousExtra: 'drop-me',
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal('maliciousExtra' in okRes.data, false);
    assert.equal('unexpectedNested' in okRes.data.data_quality, false);

    const readRes = await rpcCall(ws, 'j-read', 'journal.read', { date: '2026-11-27' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.data.length, 1);
    assert.equal('maliciousExtra' in readRes.data[0], false);
    assert.equal(readRes.data[0].symbol, 'BTCUSDT');

    const badRes = await rpcCall(ws, 'j-bad', 'journal.append', {
      entry: { ...baseEntry, symbol: 'X'.repeat(31) },
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.error?.code, 'INVALID_ARGUMENT');

    ws.close();
  } finally {
    await service.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
