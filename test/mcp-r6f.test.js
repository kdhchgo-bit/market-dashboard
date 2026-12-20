import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMcpServer } from '../mcp/server.mjs';

function createStreamClient(input, output) {
  let buffer = '';
  const pending = new Map();
  const received = [];

  output.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nlIndex;
    while ((nlIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nlIndex).trim();
      buffer = buffer.slice(nlIndex + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      received.push(msg);
      const key = msg.id === null ? '__NULL_ID__' : msg.id;
      if (msg.id !== undefined && pending.has(key)) {
        const { resolve, timer } = pending.get(key);
        pending.delete(key);
        clearTimeout(timer);
        resolve(msg);
      }
    }
  });

  function sendRaw(msg) {
    input.write(JSON.stringify(msg) + '\n');
  }

  function request(method, params, id, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const key = id === null ? '__NULL_ID__' : id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error(`Timed out waiting for response to ${method} (id=${id})`));
      }, timeoutMs);
      pending.set(key, { resolve, timer });
      sendRaw({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    });
  }

  return { sendRaw, request, received };
}

test('MCP rejects invalid market values with whitelist validation before calling engine/app', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const calls = [];

  const mcp = createMcpServer({
    input,
    output,
    callApp: async (action, params) => {
      calls.push({ kind: 'app', action, params });
      return { summaries: [{ barEnd: 1000, quality: { mode: 'local' } }] };
    },
    callEngine: async (method, params) => {
      calls.push({ kind: 'engine', method, params });
      return { bars: [], prints: [], bids: [], asks: [], quality: { mode: 'realtime' } };
    },
  });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    const tools = ['get_5m_summary', 'get_footprint', 'get_depth_walls'];
    for (let i = 0; i < tools.length; i += 1) {
      const res = await client.request(
        'tools/call',
        { name: tools[i], arguments: { symbol: 'BTCUSDT', market: '../../../etc' } },
        i + 1,
      );
      assert.equal(res.result?.isError, true);
      assert.match(res.result?.content?.[0]?.text ?? '', /지원하지 않는 market/);
    }
    assert.equal(calls.length, 0, 'invalid market must not invoke callApp or callEngine');

    const upperRes = await client.request(
      'tools/call',
      { name: 'get_depth_walls', arguments: { symbol: 'BTCUSDT', market: 'CRYPTO' } },
      10,
    );
    assert.equal(upperRes.result?.isError, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.market, 'crypto');
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP omits invalid since values instead of forwarding raw strings to summary.list', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const summaryCalls = [];

  const mcp = createMcpServer({
    input,
    output,
    callApp: async (action, params) => {
      if (action === 'summary.list') {
        summaryCalls.push(params);
        return { summaries: [{ barEnd: 1700000300, quality: { mode: 'local' } }] };
      }
      return null;
    },
    callEngine: async () => ({ bars: [], prints: [], bids: [], asks: [], history: [] }),
  });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    for (const [idx, badSince] of ['abc', -10, true, '   '].entries()) {
      const res = await client.request(
        'tools/call',
        { name: 'get_5m_summary', arguments: { symbol: 'BTCUSDT', market: 'crypto', since: badSince } },
        idx + 1,
      );
      assert.equal(res.result?.isError, false);
      assert.equal(Object.hasOwn(summaryCalls[idx], 'since'), false, `since=${String(badSince)} should be omitted`);
    }

    const validRes = await client.request(
      'tools/call',
      { name: 'get_5m_summary', arguments: { symbol: 'BTCUSDT', market: 'crypto', since: 1700000000000 } },
      20,
    );
    assert.equal(validRes.result?.isError, false);
    assert.equal(summaryCalls.at(-1).since, 1700000000);
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP restricts MARKETDESK_WS_URL/wsUrl to loopback allowlist and sends Bearer auth header without query token', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const wsAttempts = [];

  class MockWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;

    constructor(url, opts) {
      wsAttempts.push({ url, opts });
      this.readyState = MockWebSocket.OPEN;
      this.handlers = new Map();
      queueMicrotask(() => {
        this.emit('open');
      });
    }

    on(event, fn) {
      this.handlers.set(event, fn);
    }

    emit(event, arg) {
      const fn = this.handlers.get(event);
      if (fn) fn(arg);
    }

    send(raw) {
      const parsed = JSON.parse(raw);
      queueMicrotask(() => {
        this.emit('message', JSON.stringify({
          kind: 'res',
          id: parsed.id,
          ok: true,
          data: { kr: false, us: false, usDepth: false },
        }));
      });
    }

    close() {
      this.readyState = 3;
    }
  }

  const badUrls = [
    'ws://evil.example.com:8080',
    'ws://127.0.0.1.evil.com:8080',
    'ftp://127.0.0.1:8080',
    'ws://user:pass@127.0.0.1:8080',
  ];

  for (const badUrl of badUrls) {
    const badInput = new PassThrough();
    const badOutput = new PassThrough();
    const badMcp = createMcpServer({
      wsUrl: badUrl,
      token: 'secret-token',
      tokenFile: join(tmpdir(), `nonexistent-${Date.now()}.json`),
      WebSocket: MockWebSocket,
      input: badInput,
      output: badOutput,
    });
    badMcp.start();
    const badClient = createStreamClient(badInput, badOutput);
    try {
      const res = await badClient.request('tools/call', { name: 'get_data_quality', arguments: {} }, 1);
      assert.equal(res.result?.isError, true);
      assert.match(res.result?.content?.[0]?.text ?? '', /loopback/);
      assert.equal(wsAttempts.length, 0);
    } finally {
      badMcp.close();
      badInput.end();
      badOutput.end();
    }
  }

  const mcp = createMcpServer({
    wsUrl: 'http://localhost:5173/some-path?ignored=1',
    token: 'secret-token-123',
    WebSocket: MockWebSocket,
    input,
    output,
  });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    const res = await client.request('tools/call', { name: 'get_data_quality', arguments: {} }, 2);
    assert.equal(res.result?.isError, false);
    assert.equal(wsAttempts.length, 1);
    assert.equal(wsAttempts[0].url, 'ws://localhost:5173/');
    assert.equal(wsAttempts[0].url.includes('?t='), false);
    assert.equal(wsAttempts[0].opts?.headers?.authorization, 'Bearer secret-token-123');
    assert.equal(wsAttempts[0].opts?.headers?.['x-marketdesk-client'], 'mcp');
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP returns JSON-RPC -32600 when notifications/* is sent with an id, and stays silent without id', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const mcp = createMcpServer({ input, output });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    client.sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const resWithId = await client.request('notifications/initialized', {}, 42);
    assert.equal(resWithId.jsonrpc, '2.0');
    assert.equal(resWithId.id, 42);
    assert.equal(resWithId.error?.code, -32600);

    const resWithNullId = await client.request('notifications/progress', {}, null);
    assert.equal(resWithNullId.jsonrpc, '2.0');
    assert.equal(resWithNullId.id, null);
    assert.equal(resWithNullId.error?.code, -32600);

    // Only the two notifications with id should have produced responses
    assert.equal(client.received.length, 2);
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP append_journal supports both wrapped { entry } and documented bare entry fallback', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const savedEntries = [];

  const mcp = createMcpServer({
    input,
    output,
    callApp: async (action, params) => {
      if (action === 'journal.append') {
        savedEntries.push(params.entry);
        return params.entry;
      }
      return null;
    },
  });
  mcp.start();
  const client = createStreamClient(input, output);

  const sampleEntry = {
    symbol: 'BTCUSDT',
    view: '관망',
    side: '-',
    reasons: ['변동성 축소'],
    invalidation: '60000 돌파 시 재평가',
    confidence: 0.6,
    data_quality: 'realtime',
  };

  try {
    const wrappedRes = await client.request(
      'tools/call',
      { name: 'append_journal', arguments: { entry: sampleEntry } },
      1,
    );
    assert.equal(wrappedRes.result?.isError, false);

    const bareRes = await client.request(
      'tools/call',
      { name: 'append_journal', arguments: sampleEntry },
      2,
    );
    assert.equal(bareRes.result?.isError, false);

    assert.equal(savedEntries.length, 2);
    assert.deepEqual(savedEntries[0], sampleEntry);
    assert.deepEqual(savedEntries[1], sampleEntry);
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP append_journal strips unknown keys and enforces symbol, reasons, invalidation, and 16KB payload limits', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const savedEntries = [];

  const mcp = createMcpServer({
    input,
    output,
    callApp: async (action, params) => {
      if (action === 'journal.append') {
        savedEntries.push(params.entry);
        return params.entry;
      }
      return null;
    },
  });
  mcp.start();
  const client = createStreamClient(input, output);

  const baseEntry = {
    symbol: 'BTCUSDT',
    view: '진입 후보',
    side: 'long',
    reasons: ['VWAP 지지'],
    invalidation: '60000 이탈 시 무효',
    confidence: 0.75,
    data_quality: { mode: 'realtime', note: '정상', extraDqKey: 'strip-me' },
    t: '2026-11-27T12:00:00.000Z',
  };

  try {
    // 1. Unknown keys at entry level and inside data_quality are stripped while valid schema fields are preserved
    const dirtyRes = await client.request(
      'tools/call',
      {
        name: 'append_journal',
        arguments: {
          entry: {
            ...baseEntry,
            injectedKey: 'should-be-stripped',
            __proto_pollute__: { bad: true },
          },
        },
      },
      1,
    );
    assert.equal(dirtyRes.result?.isError, false);
    assert.equal(savedEntries.length, 1);
    assert.equal(Object.hasOwn(savedEntries[0], 'injectedKey'), false);
    assert.equal(Object.hasOwn(savedEntries[0], '__proto_pollute__'), false);
    assert.equal(Object.hasOwn(savedEntries[0].data_quality, 'extraDqKey'), false);
    assert.deepEqual(savedEntries[0], {
      symbol: 'BTCUSDT',
      view: '진입 후보',
      side: 'long',
      reasons: ['VWAP 지지'],
      invalidation: '60000 이탈 시 무효',
      confidence: 0.75,
      data_quality: { mode: 'realtime', note: '정상' },
      t: '2026-11-27T12:00:00.000Z',
    });

    // 2. Boundary violations are rejected without calling callApp
    const invalidCases = [
      { ...baseEntry, symbol: 'A'.repeat(31) },
      { ...baseEntry, reasons: Array.from({ length: 11 }, (_, i) => `근거 ${i}`) },
      { ...baseEntry, reasons: ['x'.repeat(501)] },
      { ...baseEntry, invalidation: 'y'.repeat(2001) },
      // Multi-byte UTF-8 within per-field char limits but exceeding 16KB serialized payload
      {
        ...baseEntry,
        reasons: Array.from({ length: 10 }, () => '가'.repeat(500)),
        invalidation: '나'.repeat(2000),
      },
    ];

    for (let i = 0; i < invalidCases.length; i += 1) {
      const res = await client.request(
        'tools/call',
        { name: 'append_journal', arguments: { entry: invalidCases[i] } },
        10 + i,
      );
      assert.equal(res.result?.isError, true, `case ${i} should be rejected`);
    }
    assert.equal(savedEntries.length, 1, 'rejected entries must not invoke callApp');
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});
