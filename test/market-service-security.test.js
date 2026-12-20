import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempWorkspace(prefix = 'market-desk-security-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const ranksFile = join(dir, 'ranks.json');
  const historyFile = join(dir, 'order-history.sqlite');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  return { dir, ranksFile, historyFile };
}

function registerCleanup(t, dir, engine) {
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

function assertStructuredError(error, expectedCode, expectedStatus) {
  assert.ok(error instanceof Error);
  assert.equal(error.code, expectedCode);
  assert.equal(error.status, expectedStatus);
  assert.equal(error.retryable, false);
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.length > 0);
}

function assertNoSecrets(value, secretsList, context) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secretsList) {
    assert.equal(
      text.includes(secret),
      false,
      `${context} must not expose secret ${secret}`
    );
  }
}

test('engine.call blocks Object.prototype keys with INVALID_ARGUMENT without throwing synchronously or invoking prototype methods', async t => {
  const { dir, ranksFile, historyFile } = makeTempWorkspace();
  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  registerCleanup(t, dir, engine);

  const protoKeys = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'];

  for (const method of protoKeys) {
    let syncThrew = false;
    let callPromise;
    let protoInvoked = 0;

    const origToString = Object.prototype.toString;
    const origValueOf = Object.prototype.valueOf;
    const origHasOwnProperty = Object.prototype.hasOwnProperty;

    Object.prototype.toString = function guardedToString(...args) {
      protoInvoked += 1;
      return origToString.apply(this, args);
    };
    Object.prototype.valueOf = function guardedValueOf(...args) {
      protoInvoked += 1;
      return origValueOf.apply(this, args);
    };
    Object.prototype.hasOwnProperty = function guardedHasOwnProperty(...args) {
      protoInvoked += 1;
      return origHasOwnProperty.apply(this, args);
    };

    let caughtError;
    try {
      try {
        callPromise = engine.call(method, {});
      } catch {
        syncThrew = true;
      }
      if (callPromise) {
        caughtError = await callPromise.then(
          () => null,
          err => err
        );
      }
    } finally {
      Object.prototype.toString = origToString;
      Object.prototype.valueOf = origValueOf;
      Object.prototype.hasOwnProperty = origHasOwnProperty;
    }

    assert.equal(syncThrew, false, `engine.call('${method}', {}) must reject via Promise, not throw synchronously`);
    assert.ok(callPromise instanceof Promise, `engine.call('${method}', {}) must return a Promise`);
    assert.equal(protoInvoked, 0, `engine.call('${method}', {}) must not invoke Object.prototype methods`);
    assertStructuredError(caughtError, 'INVALID_ARGUMENT', 400);
  }

  // Verify custom property added to Object.prototype cannot be invoked as an RPC method.
  let customProtoInvoked = false;
  Object.defineProperty(Object.prototype, '__marketDeskSecurityProbe', {
    value: () => {
      customProtoInvoked = true;
      return { leaked: true };
    },
    configurable: true,
    writable: true,
  });
  try {
    await assert.rejects(
      () => engine.call('__marketDeskSecurityProbe', {}),
      err => {
        assertStructuredError(err, 'INVALID_ARGUMENT', 400);
        return true;
      }
    );
    assert.equal(customProtoInvoked, false);
  } finally {
    delete Object.prototype.__marketDeskSecurityProbe;
  }

  // Verify Object.prototype market names are also rejected cleanly via assertMarket.
  for (const market of protoKeys) {
    await assert.rejects(
      () => engine.call('search.all', { market, q: 'AAPL' }),
      err => {
        assertStructuredError(err, 'INVALID_ARGUMENT', 400);
        return true;
      }
    );
  }

  // Verify JSON __proto__ payload in params does not pollute Object.prototype.
  const pollutedParams = JSON.parse('{"__proto__":{"__pollutedByRpc":true}}');
  const accessResult = await engine.call('access.get', pollutedParams);
  assert.deepEqual(accessResult, { kr: false, us: false, usDepth: false });
  assert.equal(({}).__pollutedByRpc, undefined);
});

test('engine.subscribe blocks Object.prototype channel and market keys cleanly with INVALID_ARGUMENT', async t => {
  const { dir, ranksFile, historyFile } = makeTempWorkspace();
  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  registerCleanup(t, dir, engine);

  const blockedChannels = ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf'];
  for (const channel of blockedChannels) {
    assert.throws(
      () => engine.subscribe(channel, {}, () => {}),
      err => {
        assertStructuredError(err, 'INVALID_ARGUMENT', 400);
        return true;
      }
    );
  }

  let customChannelInvoked = false;
  Object.defineProperty(Object.prototype, '__marketDeskSubscribeProbe', {
    value: () => {
      customChannelInvoked = true;
      return { close() {}, ack() {} };
    },
    configurable: true,
    writable: true,
  });
  try {
    assert.throws(
      () => engine.subscribe('__marketDeskSubscribeProbe', {}, () => {}),
      err => {
        assertStructuredError(err, 'INVALID_ARGUMENT', 400);
        return true;
      }
    );
    assert.equal(customChannelInvoked, false);
  } finally {
    delete Object.prototype.__marketDeskSubscribeProbe;
  }

  for (const market of ['toString', '__proto__', 'constructor']) {
    assert.throws(
      () => engine.subscribe('trades', { market, symbol: 'BTCUSDT' }, () => {}),
      err => {
        assertStructuredError(err, 'INVALID_ARGUMENT', 400);
        return true;
      }
    );
  }
});

test('configured secrets never appear in access.get, onLog callbacks, error messages, or subscription errors when upstream fetch fails', async t => {
  const { dir, ranksFile, historyFile } = makeTempWorkspace();
  const logs = [];

  let activeSecrets = {
    kiwoomAppKey: 'SECRET_KW_123',
    kiwoomSecretKey: 'SECRET_KW_SEC_456',
    alpacaKeyId: 'SECRET_ALP_KEY_789',
    alpacaSecretKey: 'SECRET_ALP_SEC_012',
    alpacaFeed: 'sip',
    databentoApiKey: 'SECRET_DB_KEY_345',
  };

  const allSecrets = [
    'SECRET_KW_123',
    'SECRET_KW_SEC_456',
    'SECRET_ALP_KEY_789',
    'SECRET_ALP_SEC_012',
    'SECRET_DB_KEY_345',
  ];

  let fetchMode = 'reject';
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (fetchMode === 'reject') {
      throw new Error('ECONNREFUSED upstream socket failed');
    }
    if (fetchMode === 'http-error') {
      return new Response('Unauthorized', { status: 401 });
    }
    if (fetchMode === 'kiwoom-token-ok-chart-fail') {
      if (u.includes('/oauth2/token')) {
        return Response.json({ token: 'TOK_OK', expires_dt: '20991231235959' });
      }
      return Response.json({ return_code: -101, return_msg: 'bad request' });
    }
    if (fetchMode === 'kiwoom-token-bad-payload') {
      return Response.json({ return_code: 9001, return_msg: 'token denied' });
    }
    throw new Error('Unexpected fetch call');
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => activeSecrets,
    onLog: entry => logs.push(entry),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  registerCleanup(t, dir, engine);

  // 1. access.get exposes only boolean flags, never secret strings.
  const access = await engine.call('access.get');
  assert.deepEqual(access, { kr: true, us: true, usDepth: true });
  assertNoSecrets(access, allSecrets, 'access.get');

  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  const barRange = { from: baseMin - 300, to: baseMin, interval: '1m' };

  // 2. Upstream fetch rejections on Kiwoom (kr) and Alpaca (us).
  fetchMode = 'reject';
  for (const [market, symbol] of [['kr', '005930'], ['us', 'AAPL']]) {
    const err = await engine.call('bars.get', { market, symbol, ...barRange }).then(
      () => null,
      e => e
    );
    assert.ok(err instanceof Error);
    assert.equal(err.code, 'UPSTREAM_ERROR');
    assertNoSecrets(err.message, allSecrets, `bars.get(${market}) reject error.message`);
    assertNoSecrets(err.stack ?? '', allSecrets, `bars.get(${market}) reject error.stack`);
    assertNoSecrets(err, allSecrets, `bars.get(${market}) reject error object`);
  }

  // 3. Upstream HTTP 401 responses on Kiwoom (kr) and Alpaca (us).
  fetchMode = 'http-error';
  for (const [market, symbol] of [['kr', '005930'], ['us', 'AAPL']]) {
    const err = await engine.call('bars.get', { market, symbol, ...barRange }).then(
      () => null,
      e => e
    );
    assert.ok(err instanceof Error);
    assert.equal(err.code, 'UPSTREAM_ERROR');
    assertNoSecrets(err.message, allSecrets, `bars.get(${market}) http-error message`);
    assertNoSecrets(err, allSecrets, `bars.get(${market}) http-error object`);
  }

  // 4. Kiwoom token rejected payload & chart error response.
  fetchMode = 'kiwoom-token-bad-payload';
  const badTokenErr = await engine.call('bars.get', { market: 'kr', symbol: '005930', ...barRange }).then(
    () => null,
    e => e
  );
  assert.ok(badTokenErr instanceof Error);
  assert.equal(badTokenErr.code, 'UPSTREAM_ERROR');
  assertNoSecrets(badTokenErr.message, allSecrets, 'kiwoom bad token payload message');

  fetchMode = 'kiwoom-token-ok-chart-fail';
  const chartErr = await engine.call('bars.get', { market: 'kr', symbol: '005930', ...barRange }).then(
    () => null,
    e => e
  );
  assert.ok(chartErr instanceof Error);
  assert.equal(chartErr.code, 'UPSTREAM_ERROR');
  assertNoSecrets(chartErr.message, allSecrets, 'kiwoom chart fail message');

  // 5. Subscription startup failure when Kiwoom token fetch rejects after credential rotation.
  activeSecrets = {
    ...activeSecrets,
    kiwoomAppKey: 'SECRET_KW_123_ROTATED',
    kiwoomSecretKey: 'SECRET_KW_SEC_456_ROTATED',
  };
  const rotatedSecrets = [...allSecrets, 'SECRET_KW_123_ROTATED', 'SECRET_KW_SEC_456_ROTATED'];
  engine.updateSecrets(() => activeSecrets);
  fetchMode = 'reject';

  const subEvents = [];
  const sub = engine.subscribe('trades', { market: 'kr', symbol: '005930' }, event => {
    subEvents.push(event);
  });
  for (let i = 0; i < 20; i++) {
    if (subEvents.some(e => e.type === 'close')) break;
    await sleep(10);
  }
  sub.close();
  assert.ok(subEvents.some(e => e.type === 'close'), 'subscription should emit close when token fetch fails');
  assertNoSecrets(subEvents, rotatedSecrets, 'subscription error/close events');

  // 6. Verify onLog received failure entries and none contain any secret.
  assert.ok(logs.length > 0, 'onLog should record upstream failures');
  for (const entry of logs) {
    assertNoSecrets(entry, rotatedSecrets, 'onLog entry');
  }

  // 7. Clearing secrets updates access.get without exposing stale values.
  activeSecrets = {};
  engine.updateSecrets(() => activeSecrets);
  const clearedAccess = await engine.call('access.get');
  assert.deepEqual(clearedAccess, { kr: false, us: false, usDepth: false });
  assertNoSecrets(clearedAccess, rotatedSecrets, 'cleared access.get');
});
