import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempDir(prefix = 'market-desk-alerts-rpc-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeEngine(dir, options = {}) {
  return createMarketEngine({
    dataDirectory: dir,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
    onAlertNotify: () => {},
    ...options,
  });
}

function registerCleanup(t, dir, getEngines) {
  t.after(async () => {
    for (const engine of getEngines()) {
      await engine?.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
}

function makeKlines(baseMin, count = 40, closeFn = () => 100) {
  return Array.from({ length: count }, (_, i) => {
    const time = (baseMin - (count - 1 - i) * 60) * 1000;
    const close = closeFn(i);
    return [time, '100', String(Math.max(100, close)), String(Math.min(100, close)), String(close), '10'];
  });
}

test('1. alerts.get returns initial { enabled, desktop, rules, history } and surfaces recoveredFrom on corrupt alerts.local.json', async t => {
  const freshDir = makeTempDir('market-desk-alerts-rpc-fresh-');
  const engines = [];
  registerCleanup(t, freshDir, () => engines);

  const freshEngine = makeEngine(freshDir);
  engines.push(freshEngine);

  const initial = await freshEngine.call('alerts.get');
  assert.deepEqual(initial, {
    enabled: true,
    desktop: process.platform === 'win32',
    rules: [],
    history: [],
  });
  assert.equal(Object.hasOwn(initial, 'recoveredFrom'), false);

  for (const [label, corruptContent] of [
    ['truncated', '{"enabled":true,"rules":['],
    ['invalid-schema', '{"enabled":true}'],
  ]) {
    const dir = makeTempDir(`market-desk-alerts-rpc-${label}-`);
    const localEngines = [];
    const alertFile = join(dir, 'alerts.local.json');
    writeFileSync(alertFile, corruptContent, 'utf8');

    try {
      const engine = makeEngine(dir);
      localEngines.push(engine);

      const snap = await engine.call('alerts.get');
      assert.equal(snap.enabled, true);
      assert.equal(snap.desktop, process.platform === 'win32');
      assert.deepEqual(snap.rules, []);
      assert.deepEqual(snap.history, []);
      assert.equal(typeof snap.recoveredFrom, 'string');
      assert.match(snap.recoveredFrom, /alerts\.local\.json\.corrupt-/);

      const backups = readdirSync(dir).filter(name => name.startsWith('alerts.local.json.corrupt-'));
      assert.equal(backups.length, 1);
      assert.equal(join(dir, backups[0]), snap.recoveredFrom);
      assert.equal(readFileSync(snap.recoveredFrom, 'utf8'), corruptContent);
      assert.equal(existsSync(alertFile), false);

      await engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false });
      await engine.close();
      assert.equal(existsSync(alertFile), true);

      const restarted = makeEngine(dir);
      localEngines.push(restarted);
      const afterRestart = await restarted.call('alerts.get');
      assert.equal(afterRestart.enabled, false);
      assert.equal(afterRestart.desktop, false);
      assert.deepEqual(afterRestart.rules, []);
      assert.deepEqual(afterRestart.history, []);
      assert.equal(Object.hasOwn(afterRestart, 'recoveredFrom'), false);
    } finally {
      for (const engine of localEngines) await engine.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('2. alerts.change supports settings, bulk (with deduplication), create, edit, toggle, combine, and remove', async t => {
  const dir = makeTempDir();
  const engines = [];
  registerCleanup(t, dir, () => engines);

  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error('Unexpected fetch URL in offline test: ' + String(url));
  });

  const engine = makeEngine(dir);
  engines.push(engine);

  // settings
  const settingsRes = await engine.call('alerts.change', {
    action: 'settings',
    enabled: false,
    desktop: false,
  });
  assert.equal(Object.hasOwn(settingsRes, 'bulkResult'), false);
  assert.equal(settingsRes.snapshot.enabled, false);
  assert.equal(settingsRes.snapshot.desktop, false);

  // bulk (deduplicates within request and across retries)
  const bulkDraft = {
    action: 'bulk',
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingUp',
    value: 50,
  };
  const bulkFirst = await engine.call('alerts.change', {
    ...bulkDraft,
    instruments: [
      { exchange: 'us', symbol: 'AAPL' },
      { exchange: 'us', symbol: 'AAPL' },
      { exchange: 'kr', symbol: '005930' },
    ],
  });
  assert.deepEqual(bulkFirst.bulkResult, { created: 2, existing: 0 });
  assert.equal(bulkFirst.snapshot.rules.length, 2);
  assert.ok(bulkFirst.snapshot.rules.every(rule => rule.managed === 'batch'));

  const bulkSecond = await engine.call('alerts.change', {
    ...bulkDraft,
    instruments: [
      { exchange: 'kr', symbol: '005930' },
      { exchange: 'us', symbol: 'AAPL' },
      { exchange: 'us', symbol: 'MSFT' },
    ],
  });
  assert.deepEqual(bulkSecond.bulkResult, { created: 1, existing: 2 });
  assert.equal(bulkSecond.snapshot.rules.length, 3);

  const bulkAllExisting = await engine.call('alerts.change', {
    ...bulkDraft,
    instruments: [
      { exchange: 'kr', symbol: '005930' },
      { exchange: 'us', symbol: 'AAPL' },
    ],
  });
  assert.deepEqual(bulkAllExisting.bulkResult, { created: 0, existing: 2 });
  assert.equal(bulkAllExisting.snapshot.rules.length, 3);

  // create
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const createPrice = await engine.call('alerts.change', {
    action: 'create',
    alert: {
      id: 'p1',
      scope,
      source: { kind: 'price', price: 100 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      title: 'BTC > 100',
    },
  });
  assert.equal(Object.hasOwn(createPrice, 'bulkResult'), false);
  const priceKey = 'spot/BTCUSDT/1m/p1';
  const createdPriceRule = createPrice.snapshot.rules.find(r => r.key === priceKey);
  assert.ok(createdPriceRule);
  assert.equal(createdPriceRule.alert.source.price, 100);
  assert.equal(createdPriceRule.alert.state, 'armed');

  const createRsi = await engine.call('alerts.change', {
    action: 'create',
    alert: {
      id: 'r1',
      scope,
      source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 55 },
      condition: 'greaterThan',
      policy: 'onBarClose',
      repeat: 'everyTime',
      title: 'RSI > 55',
    },
    study: { id: 'rsi', settings: { length: 14 } },
  });
  const rsiKey = 'spot/BTCUSDT/1m/r1';
  assert.ok(createRsi.snapshot.rules.some(r => r.key === rsiKey));

  // edit
  const edited = await engine.call('alerts.change', {
    action: 'edit',
    previousState: 'armed',
    alert: {
      id: 'p1',
      scope,
      source: { kind: 'price', price: 125 },
      condition: 'crossingDown',
      policy: 'onBarClose',
      repeat: 'once',
      title: 'BTC < 125',
    },
  });
  const editedRule = edited.snapshot.rules.find(r => r.key === priceKey);
  assert.equal(editedRule.alert.source.price, 125);
  assert.equal(editedRule.alert.condition, 'crossingDown');
  assert.equal(editedRule.alert.policy, 'onBarClose');
  assert.equal(editedRule.alert.repeat, 'once');
  assert.equal(editedRule.alert.title, 'BTC < 125');
  assert.equal(editedRule.alert.state, 'armed');

  // toggle
  const disabledRes = await engine.call('alerts.change', {
    action: 'toggle',
    key: priceKey,
    enabled: false,
  });
  assert.equal(disabledRes.snapshot.rules.find(r => r.key === priceKey).alert.state, 'disabled');

  const enabledRes = await engine.call('alerts.change', {
    action: 'toggle',
    key: priceKey,
    enabled: true,
  });
  assert.equal(enabledRes.snapshot.rules.find(r => r.key === priceKey).alert.state, 'armed');

  // combine
  const combinedRes = await engine.call('alerts.change', {
    action: 'combine',
    keys: [priceKey, rsiKey],
    repeat: 'once',
  });
  const compoundRule = combinedRes.snapshot.rules.find(r => r.managed === 'compound');
  assert.ok(compoundRule);
  assert.equal(compoundRule.alert.source.kind, 'compound');
  assert.equal(compoundRule.alert.repeat, 'once');
  assert.equal(compoundRule.alert.state, 'armed');

  // remove
  const afterRemoveCompound = await engine.call('alerts.change', {
    action: 'remove',
    key: compoundRule.key,
  });
  assert.equal(afterRemoveCompound.snapshot.rules.some(r => r.key === compoundRule.key), false);

  const afterRemoveRsi = await engine.call('alerts.change', {
    action: 'remove',
    key: rsiKey,
  });
  assert.equal(afterRemoveRsi.snapshot.rules.some(r => r.key === rsiKey), false);

  const finalSnap = await engine.call('alerts.get');
  assert.deepEqual(finalSnap, afterRemoveRsi.snapshot);
});

test('3. alerts.change rejects malformed actions and parameters with INVALID_ARGUMENT', async t => {
  const dir = makeTempDir();
  const engines = [];
  registerCleanup(t, dir, () => engines);

  t.mock.method(globalThis, 'fetch', async (url) => {
    throw new Error('Unexpected fetch URL in offline test: ' + String(url));
  });

  const engine = makeEngine(dir);
  engines.push(engine);

  await engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false });

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  await engine.call('alerts.change', {
    action: 'create',
    alert: { id: 'base1', scope, source: { kind: 'price', price: 100 }, condition: 'crossingUp' },
  });
  await engine.call('alerts.change', {
    action: 'create',
    alert: { id: 'expired1', scope, source: { kind: 'price', price: 200 }, condition: 'crossingUp', expiresAt: 1 },
  });
  const bulkRes = await engine.call('alerts.change', {
    action: 'bulk',
    interval: 'D',
    metric: 'price',
    condition: 'greaterThan',
    value: 150,
    instruments: [{ exchange: 'us', symbol: 'AAPL' }],
  });
  const batchKey = bulkRes.snapshot.rules.find(r => r.managed === 'batch').key;

  const assertInvalid = (command, label) => assert.rejects(
    () => engine.call('alerts.change', command),
    err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
    `Expected INVALID_ARGUMENT for ${label}`,
  );

  // Malformed top-level commands
  for (const [label, cmd] of [
    ['null', null],
    ['undefined', undefined],
    ['array', []],
    ['string', 'settings'],
    ['number', 42],
    ['empty object', {}],
    ['unknown action', { action: 'noop' }],
  ]) {
    await assertInvalid(cmd, label);
  }

  // Malformed bulk
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'rsi', condition: 'crossingUp', value: 50, instruments: [] }, 'bulk empty instruments');
  await assertInvalid({
    action: 'bulk',
    interval: 'D',
    metric: 'price',
    condition: 'greaterThan',
    value: 10,
    instruments: Array.from({ length: 101 }, (_, i) => ({ exchange: 'us', symbol: `SYM${i}` })),
  }, 'bulk >100 instruments');
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'rsi', condition: 'crossingUp', value: 101, instruments: [{ exchange: 'us', symbol: 'AAPL' }] }, 'bulk rsi > 100');
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'macd', condition: 'crossingUp', value: 0, instruments: [{ exchange: 'us', symbol: 'AAPL' }] }, 'bulk unsupported metric');
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'price', condition: 'badCond', value: 10, instruments: [{ exchange: 'us', symbol: 'AAPL' }] }, 'bulk bad condition');
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'price', condition: 'greaterThan', value: Number.NaN, instruments: [{ exchange: 'us', symbol: 'AAPL' }] }, 'bulk NaN value');
  await assertInvalid({ action: 'bulk', interval: 'D', metric: 'price', condition: 'greaterThan', value: 10, instruments: [{ exchange: 'kr', symbol: 'INVALID' }] }, 'bulk invalid kr symbol');

  // Malformed create / edit
  await assertInvalid({ action: 'create', alert: { id: 'base1', scope, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } }, 'create duplicate');
  await assertInvalid({ action: 'create', alert: { id: 'badScope', scope: { exchange: 'unknown', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 100 } } }, 'create bad exchange');
  await assertInvalid({ action: 'create', alert: { id: 'badPrice', scope, source: { kind: 'price', price: '100' } } }, 'create non-finite price');
  await assertInvalid({ action: 'create', alert: { id: 'badStudy', scope, source: { kind: 'indicator', instanceId: 'i1', plotKey: 'supertrend', value: 1 }, condition: 'greaterThan' }, study: { id: 'supertrend' } }, 'create unsupported study');
  await assertInvalid({ action: 'edit', alert: { id: 'missing', scope, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } }, 'edit missing rule');
  await assertInvalid({ action: 'edit', alert: { id: batchKey.split('/').at(-1), scope: { exchange: 'us', symbol: 'AAPL', interval: 'D' }, source: { kind: 'price', price: 200 }, condition: 'greaterThan' } }, 'edit batch-managed rule');

  // Malformed toggle / remove
  await assertInvalid({ action: 'toggle', key: 'spot/BTCUSDT/1m/missing', enabled: true }, 'toggle missing key');
  await assertInvalid({ action: 'toggle', key: 'spot/BTCUSDT/1m/base1', enabled: 'true' }, 'toggle non-boolean enabled');
  await assertInvalid({ action: 'toggle', key: 'spot/BTCUSDT/1m/expired1', enabled: true }, 'toggle expired rule');
  await assertInvalid({ action: 'remove', key: 'spot/BTCUSDT/1m/missing' }, 'remove missing key');

  // Malformed combine
  await assertInvalid({ action: 'combine', keys: ['spot/BTCUSDT/1m/base1'] }, 'combine 1 key');
  await assertInvalid({ action: 'combine', keys: ['spot/BTCUSDT/1m/base1', 'spot/BTCUSDT/1m/base1'] }, 'combine duplicate key');
  await assertInvalid({ action: 'combine', keys: ['spot/BTCUSDT/1m/base1', 'spot/BTCUSDT/1m/missing'] }, 'combine missing key');
  await assertInvalid({ action: 'combine', keys: ['spot/BTCUSDT/1m/base1', batchKey] }, 'combine mismatched scope');
  await assertInvalid({ action: 'combine', keys: ['spot/BTCUSDT/1m/base1', 'spot/BTCUSDT/1m/expired1'], repeat: 'forever' }, 'combine invalid repeat');
});

test('4. engine.close() persists pending dirty state cleanly without losing enabled', async t => {
  const dir = makeTempDir();
  const alertFile = join(dir, 'alerts.local.json');
  const engines = [];
  registerCleanup(t, dir, () => engines);

  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  let phase = 1;
  let phase1Symbols = new Set();
  let resolvePhase1Done;
  const phase1Done = new Promise(r => { resolvePhase1Done = r; });

  let resolveBStarted;
  const bStarted = new Promise(r => { resolveBStarted = r; });
  let resolveAFinished;
  const aFinished = new Promise(r => { resolveAFinished = r; });

  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = String(url);
    if (!u.includes('/klines')) {
      throw new Error('Unexpected fetch URL in offline test: ' + u);
    }
    const symbol = new URL(u).searchParams.get('symbol');
    if (phase === 1) {
      phase1Symbols.add(symbol);
      if (phase1Symbols.size === 2) resolvePhase1Done();
      return Response.json(makeKlines(baseMin, 40, () => 100));
    }

    if (symbol === 'BTCUSDT') {
      resolveAFinished();
      return Response.json(makeKlines(baseMin, 40, i => (i === 39 ? 105 : 100)));
    }

    resolveBStarted();
    return new Promise((_resolve, reject) => {
      const abort = () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (init.signal?.aborted) return abort();
      init.signal?.addEventListener('abort', abort, { once: true });
    });
  });

  const engine = makeEngine(dir, { alertPollMs: 40 });
  engines.push(engine);

  await engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false });
  await engine.call('alerts.change', {
    action: 'create',
    alert: {
      id: 'a1',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 101 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
    },
  });
  await engine.call('alerts.change', {
    action: 'create',
    alert: {
      id: 'b1',
      scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' },
      source: { kind: 'price', price: 101 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
    },
  });

  // Enable monitoring -> phase 1 poll registers watchers with flat bars
  await engine.call('alerts.change', { action: 'settings', enabled: true });
  await phase1Done;
  await sleep(15);

  // Switch to phase 2 and wait for the interval poll where BTCUSDT triggers (dirty=true) while ETHUSDT fetch stays in-flight
  phase = 2;
  await Promise.all([aFinished, bStarted]);
  await sleep(15);

  const beforeCloseDisk = JSON.parse(readFileSync(alertFile, 'utf8'));
  assert.equal(beforeCloseDisk.enabled, true);
  assert.equal(beforeCloseDisk.history.length, 0);

  await engine.close();

  const saved = JSON.parse(readFileSync(alertFile, 'utf8'));
  assert.equal(saved.enabled, true);
  assert.equal(saved.history.length, 1);
  assert.equal(saved.history[0].symbol, 'BTCUSDT');
  assert.equal(saved.rules.find(r => r.key === 'spot/BTCUSDT/1m/a1').alert.state, 'triggered');

  // Verify persisted state reloads cleanly in a new engine instance without unhandled rejections
  phase = 1;
  const restarted = makeEngine(dir, { alertPollMs: 60_000 });
  engines.push(restarted);
  const restored = await restarted.call('alerts.get');
  assert.equal(restored.enabled, true);
  assert.equal(restored.history.length, 1);
  assert.equal(restored.rules.find(r => r.key === 'spot/BTCUSDT/1m/a1').alert.state, 'triggered');

  await sleep(20);
  assert.deepEqual(unhandled, []);
});
