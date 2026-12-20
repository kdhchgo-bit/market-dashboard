import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createMcpServer, formatToolResponseText } from '../mcp/server.mjs';
import { startDeskService } from '../server/server.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MCP_SERVER_PATH = join(REPO_ROOT, 'mcp', 'server.mjs');

const EXPECTED_TOOLS = [
  'list_watch',
  'get_5m_summary',
  'get_footprint',
  'get_depth_walls',
  'get_alert_events',
  'get_data_quality',
  'append_journal',
];

function createStreamClient(input, output) {
  let buffer = '';
  const pending = new Map();

  output.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nlIndex;
    while ((nlIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nlIndex).trim();
      buffer = buffer.slice(nlIndex + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && msg.id !== null && pending.has(msg.id)) {
        const { resolve: res, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        res(msg);
      }
    }
  });

  function sendRaw(msg) {
    input.write(JSON.stringify(msg) + '\n');
  }

  function request(method, params, id, timeoutMs = 10000) {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`Timed out waiting for response to ${method} (id=${id})`));
      }, timeoutMs);
      pending.set(id, { resolve: res, timer });
      sendRaw({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    });
  }

  return { sendRaw, request };
}

function createBinanceMockFetch() {
  const nowSec = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(nowSec / 300) * 300;
  const klines = [
    [(bucket - 300) * 1000, '60000', '60200', '59900', '60100', '10.5'],
    [bucket * 1000, '60100', '60400', '60050', '60350', '15.2'],
  ];
  const aggTrades = [
    { a: 1001, p: '60150', q: '1.2', T: (bucket + 10) * 1000, m: false },
    { a: 1002, p: '60150', q: '0.2', T: (bucket + 20) * 1000, m: true },
    { a: 1003, p: '60300', q: '2.5', T: (bucket + 30) * 1000, m: false },
  ];
  const depth = {
    bids: [
      ['60340', '4.5'],
      ['60330', '12.0'],
      ['60320', '1.8'],
    ],
    asks: [
      ['60360', '3.2'],
      ['60370', '9.5'],
      ['60380', '2.1'],
    ],
  };

  return async (inputUrl) => {
    const url = String(inputUrl);
    if (url.includes('/klines')) {
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/aggTrades')) {
      return new Response(JSON.stringify(aggTrades), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/depth')) {
      return new Response(JSON.stringify(depth), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: `Unexpected URL: ${url}` }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  };
}

test('MCP initialize, notifications/initialized, and tools/list expose 7 tools (6 read-only + append_journal) and zero order/trade tools', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const receivedLines = [];
  output.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim()) receivedLines.push(line.trim());
    }
  });

  const mcp = createMcpServer({
    tokenFile: join(tmpdir(), `nonexistent-${Date.now()}.json`),
    input,
    output,
  });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    const initRes = await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {} }, 1);
    assert.equal(initRes.jsonrpc, '2.0');
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result.serverInfo.name, 'market-desk-mcp');
    assert.ok(initRes.result.capabilities?.tools);

    const countBeforeNotification = receivedLines.length;
    client.sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' });

    const listRes = await client.request('tools/list', {}, 2);
    // notifications/initialized must not emit its own response line
    assert.equal(receivedLines.length, countBeforeNotification + 1);
    assert.equal(listRes.id, 2);

    const tools = listRes.result?.tools ?? [];
    assert.equal(tools.length, 7);
    assert.deepEqual(
      tools.map((t) => t.name),
      EXPECTED_TOOLS,
    );

    // Ensure zero write/order tools
    const forbidden = /(order|trade|buy|sell|cancel|place|write|save|delete|update|create)/i;
    for (const tool of tools) {
      assert.equal(forbidden.test(tool.name), false, `Unexpected write/order tool: ${tool.name}`);
    }
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('MCP tools/call returns isError: true with clear message when desk service is down', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const missingTokenFile = join(tmpdir(), `missing-service-token-${Date.now()}-${Math.random()}.json`);

  const mcp = createMcpServer({
    tokenFile: missingTokenFile,
    input,
    output,
  });
  mcp.start();
  const client = createStreamClient(input, output);

  try {
    const res = await client.request('tools/call', { name: 'list_watch', arguments: {} }, 10);
    assert.equal(res.id, 10);
    assert.equal(res.result?.isError, true);
    const text = res.result?.content?.[0]?.text ?? '';
    assert.match(text, /데스크 서비스가 실행 중이 아닙니다/);
  } finally {
    mcp.close();
    input.end();
    output.end();
  }
});

test('startDeskService creates service-token.json, MCP calls all 6 tools with data_quality, stdio spawn works, and close cleans up token file', async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'marketdesk-mcp-test-'));
  const tokenFile = join(tmpDir, 'service-token.json');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createBinanceMockFetch();

  let service = null;
  const input = new PassThrough();
  const output = new PassThrough();
  const mcp = createMcpServer({ tokenFile, input, output });

  try {
    service = await startDeskService({
      port: 0,
      dataDirectory: tmpDir,
      envFile: join(tmpDir, 'nonexistent.env'),
      silent: true,
      open: false,
    });

    const tokenRaw = await readFile(tokenFile, 'utf8');
    const tokenInfo = JSON.parse(tokenRaw);
    assert.equal(tokenInfo.port, service.port);
    assert.equal(tokenInfo.token, service.token);
    assert.equal(tokenInfo.wsUrl, `ws://127.0.0.1:${service.port}`);

    mcp.start();
    const client = createStreamClient(input, output);

    const calls = [
      { name: 'list_watch', arguments: {} },
      { name: 'get_5m_summary', arguments: { market: 'crypto', symbol: 'BTCUSDT' } },
      { name: 'get_footprint', arguments: { market: 'crypto', symbol: 'BTCUSDT', range: 2 } },
      { name: 'get_depth_walls', arguments: { market: 'crypto', symbol: 'BTCUSDT' } },
      { name: 'get_alert_events', arguments: { since: 0, limit: 10 } },
      { name: 'get_data_quality', arguments: {} },
    ];

    for (let i = 0; i < calls.length; i += 1) {
      const res = await client.request('tools/call', calls[i], 100 + i);
      assert.equal(res.result?.isError, false, `${calls[i].name} returned error: ${res.result?.content?.[0]?.text}`);
      const payload = JSON.parse(res.result.content[0].text);
      assert.ok(
        payload.data_quality !== undefined && payload.data_quality !== null,
        `${calls[i].name} missing data_quality`,
      );
    }

    // Verify actual child_process.spawn stdio NDJSON communication against the running service
    const child = spawn(process.execPath, [MCP_SERVER_PATH], {
      env: {
        ...process.env,
        MARKETDESK_WS_URL: tokenInfo.wsUrl,
        MARKETDESK_TOKEN: tokenInfo.token,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    try {
      const childClient = createStreamClient(child.stdin, child.stdout);
      const initRes = await childClient.request('initialize', { protocolVersion: '2025-11-25', capabilities: {} }, 1);
      assert.equal(initRes.result?.serverInfo?.name, 'market-desk-mcp');
      childClient.sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const qualityRes = await childClient.request('tools/call', { name: 'get_data_quality', arguments: {} }, 2);
      assert.equal(qualityRes.result?.isError, false);
      const qualityPayload = JSON.parse(qualityRes.result.content[0].text);
      assert.ok(qualityPayload.data_quality);
    } finally {
      child.stdin.end();
      child.kill();
    }
  } finally {
    mcp.close();
    input.end();
    output.end();
    if (service) {
      await service.close();
    }
    globalThis.fetch = originalFetch;
  }

  // After service.close(), service-token.json must be removed
  await assert.rejects(() => stat(tokenFile), { code: 'ENOENT' });
  await rm(tmpDir, { recursive: true, force: true });
});

test('formatToolResponseText enforces <= 16000 char limit and sets truncated: true for payloads > 30000 chars', () => {
  const largeItems = Array.from({ length: 1200 }, (_, idx) => ({
    idx,
    symbol: 'BTCUSDT',
    note: 'x'.repeat(40),
  }));
  const largePayload = {
    symbol: 'BTCUSDT',
    items: largeItems,
    data_quality: { mode: 'realtime' },
  };
  assert.ok(JSON.stringify(largePayload).length > 30000);

  const formatted = formatToolResponseText(largePayload);
  assert.ok(formatted.length <= 16000, `Expected <= 16000 chars, got ${formatted.length}`);
  const parsed = JSON.parse(formatted);
  assert.equal(parsed.truncated, true);
});

test('MCP append_journal saves valid journal entries and returns isError: true for invalid entries', async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'marketdesk-mcp-journal-'));
  const tokenFile = join(tmpDir, 'service-token.json');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createBinanceMockFetch();

  let service = null;
  const input = new PassThrough();
  const output = new PassThrough();
  const mcp = createMcpServer({ tokenFile, input, output });

  try {
    service = await startDeskService({
      port: 0,
      dataDirectory: tmpDir,
      envFile: join(tmpDir, 'nonexistent.env'),
      silent: true,
      open: false,
    });

    mcp.start();
    const client = createStreamClient(input, output);

    const validEntry = {
      symbol: 'BTCUSDT',
      view: '진입 후보',
      side: 'long',
      reasons: ['VWAP 지지', '매수 델타 증가'],
      invalidation: '60000 이탈 시 무효',
      confidence: 0.78,
      data_quality: { mode: 'realtime' },
      t: '2026-11-26T12:00:00.000Z',
    };

    const validRes = await client.request(
      'tools/call',
      { name: 'append_journal', arguments: validEntry },
      201,
    );
    assert.equal(
      validRes.result?.isError,
      false,
      `append_journal returned error: ${validRes.result?.content?.[0]?.text}`,
    );
    const validPayload = JSON.parse(validRes.result.content[0].text);
    assert.ok(validPayload && typeof validPayload === 'object');

    const journalFile = join(tmpDir, 'journal', '2026-11-26.jsonl');
    const savedRaw = await readFile(journalFile, 'utf8');
    const savedLines = savedRaw.trim().split(/\r?\n/).filter(Boolean);
    assert.equal(savedLines.length, 1);
    const savedEntry = JSON.parse(savedLines[0]);
    assert.equal(savedEntry.symbol, 'BTCUSDT');
    assert.equal(savedEntry.view, '진입 후보');
    assert.equal(savedEntry.side, 'long');
    assert.deepEqual(savedEntry.reasons, ['VWAP 지지', '매수 델타 증가']);
    assert.equal(savedEntry.invalidation, '60000 이탈 시 무효');
    assert.equal(savedEntry.confidence, 0.78);
    assert.deepEqual(savedEntry.data_quality, { mode: 'realtime' });
    assert.equal(savedEntry.t, '2026-11-26T12:00:00.000Z');

    const invalidRes = await client.request(
      'tools/call',
      {
        name: 'append_journal',
        arguments: {
          symbol: '',
          view: '잘못된뷰',
          side: 'invalid',
          reasons: [],
          invalidation: 123,
          confidence: 2,
          data_quality: { mode: 'unknown' },
          t: '2026-11-26T12:05:00.000Z',
        },
      },
      202,
    );
    assert.equal(invalidRes.result?.isError, true);
    const errText = invalidRes.result?.content?.[0]?.text ?? '';
    assert.ok(errText.length > 0);

    const afterInvalidRaw = await readFile(journalFile, 'utf8');
    const afterInvalidLines = afterInvalidRaw.trim().split(/\r?\n/).filter(Boolean);
    assert.equal(afterInvalidLines.length, 1);
  } finally {
    mcp.close();
    input.end();
    output.end();
    if (service) {
      await service.close();
    }
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});
