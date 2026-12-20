import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import { createMarketEngine } from '../market-service.mjs';

const makeBar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
const makeBars = (endTime, count, value = 100, step = 60) =>
  Array.from({ length: count }, (_, i) => makeBar(endTime - (count - 1 - i) * step, value));

function makeTempDir(t, prefix = 'market-desk-alerts-recovery-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const listTmpFiles = dir => readdirSync(dir).filter(name => name.endsWith('.tmp'));
const listCorruptBackups = (dir, base = 'alerts.local.json') =>
  readdirSync(dir).filter(name => name.startsWith(`${base}.corrupt-`)).sort();

test('corrupt alerts.local.json recovery creates .corrupt-<timestamp> backup with exact original bytes and surfaces recoveredFrom in state() and alerts.get', async t => {
  t.mock.method(console, 'error', () => {});

  // 1. Raw non-UTF-8 / NUL / truncated bytes via createMonitor
  const dir1 = makeTempDir(t, 'market-desk-corrupt-raw-');
  const alertFile1 = join(dir1, 'alerts.local.json');
  const rawCorruptBytes = Buffer.from([0x7b, 0x00, 0xff, 0xfe, 0x80, 0xbd, 0x22, 0x72, 0x75, 0x6c, 0x65, 0x73, 0x22, 0x3a]);
  writeFileSync(alertFile1, rawCorruptBytes);

  const monitor = createMonitor(async () => ({ bars: [] }), alertFile1, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  const monitorState = monitor.snapshot();
  assert.equal(monitorState.enabled, true);
  assert.deepEqual(monitorState.rules, []);
  assert.deepEqual(monitorState.history, []);
  assert.equal(typeof monitorState.recoveredFrom, 'string');
  assert.match(
    monitorState.recoveredFrom,
    /alerts\.local\.json\.corrupt-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/
  );
  assert.equal(existsSync(alertFile1), false);
  assert.equal(existsSync(monitorState.recoveredFrom), true);
  assert.deepEqual(listCorruptBackups(dir1), [basename(monitorState.recoveredFrom)]);
  assert.equal(Buffer.compare(readFileSync(monitorState.recoveredFrom), rawCorruptBytes), 0);
  assert.deepEqual(listTmpFiles(dir1), []);

  // 2. Schema-corrupt alerts.local.json via createMarketEngine alerts.get RPC
  const dir2 = makeTempDir(t, 'market-desk-corrupt-rpc-');
  const alertFile2 = join(dir2, 'alerts.local.json');
  const ranksFile = join(dir2, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({ kr: [], us: [], crypto: [] }), 'utf8');

  const schemaCorruptBytes = Buffer.from(
    JSON.stringify({ enabled: false, desktop: false, history: [], rules: [{ key: 'spot/BTCUSDT/1m/bad' }] }),
    'utf8'
  );
  writeFileSync(alertFile2, schemaCorruptBytes);

  let engine = createMarketEngine({
    dataDirectory: dir2,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    onAlertNotify: () => {},
    alertPollMs: 3600000,
    historyPollMs: 3600000,
  });
  let engineClosed = false;
  t.after(async () => {
    if (!engineClosed) await engine.close();
  });

  const alertsGetState = await engine.call('alerts.get');
  assert.equal(alertsGetState.enabled, true);
  assert.deepEqual(alertsGetState.rules, []);
  assert.deepEqual(alertsGetState.history, []);
  assert.equal(typeof alertsGetState.recoveredFrom, 'string');
  assert.match(
    alertsGetState.recoveredFrom,
    /alerts\.local\.json\.corrupt-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/
  );
  assert.equal(existsSync(alertsGetState.recoveredFrom), true);
  assert.equal(Buffer.compare(readFileSync(alertsGetState.recoveredFrom), schemaCorruptBytes), 0);
  assert.deepEqual(listTmpFiles(dir2), []);

  // Subsequent change persists clean alerts.local.json while keeping the backup intact
  await engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false });
  await engine.close();
  engineClosed = true;

  engine = createMarketEngine({
    dataDirectory: dir2,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    onAlertNotify: () => {},
    alertPollMs: 3600000,
    historyPollMs: 3600000,
  });
  t.after(() => engine.close());

  const cleanState = await engine.call('alerts.get');
  assert.equal(cleanState.enabled, false);
  assert.equal(cleanState.recoveredFrom, undefined);
  assert.equal(Buffer.compare(readFileSync(alertsGetState.recoveredFrom), schemaCorruptBytes), 0);
  assert.deepEqual(listTmpFiles(dir2), []);
});

test('repeated corruption preserves earlier .corrupt-* backup files without overwriting, including same-millisecond collisions', t => {
  t.mock.method(console, 'error', () => {});

  // 1. Sequential repeated corruptions with distinct contents
  const dir = makeTempDir(t, 'market-desk-repeat-corrupt-');
  const alertFile = join(dir, 'alerts.local.json');
  const payloads = [
    Buffer.from('{"enabled":true,"rules":[', 'utf8'),
    Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x7b, 0x7d]),
    Buffer.from('{"enabled":true,"rules":"invalid","history":[]}', 'utf8'),
  ];
  const recordedBackups = [];

  for (const payload of payloads) {
    writeFileSync(alertFile, payload);
    const monitor = createMonitor(async () => ({ bars: [] }), alertFile, 3600000, { notify: () => {} });
    const snap = monitor.snapshot();
    monitor.close();

    assert.equal(typeof snap.recoveredFrom, 'string');
    assert.equal(existsSync(snap.recoveredFrom), true);
    recordedBackups.push(snap.recoveredFrom);
  }

  assert.equal(new Set(recordedBackups).size, payloads.length);
  assert.equal(listCorruptBackups(dir).length, payloads.length);
  for (let i = 0; i < payloads.length; i++) {
    assert.equal(Buffer.compare(readFileSync(recordedBackups[i]), payloads[i]), 0);
  }
  assert.deepEqual(listTmpFiles(dir), []);

  // 2. Exact timestamp collision within the same millisecond triggers random hex suffix
  const collisionDir = makeTempDir(t, 'market-desk-collision-corrupt-');
  const collisionFile = join(collisionDir, 'alerts.local.json');
  t.mock.method(Date.prototype, 'toISOString', () => '2026-11-26T13:31:15.123Z');

  const firstPayload = Buffer.from('corrupt-first-same-ms', 'utf8');
  const secondPayload = Buffer.from('corrupt-second-same-ms', 'utf8');

  writeFileSync(collisionFile, firstPayload);
  const firstMonitor = createMonitor(async () => ({ bars: [] }), collisionFile, 3600000, { notify: () => {} });
  const firstBackup = firstMonitor.snapshot().recoveredFrom;
  firstMonitor.close();

  writeFileSync(collisionFile, secondPayload);
  const secondMonitor = createMonitor(async () => ({ bars: [] }), collisionFile, 3600000, { notify: () => {} });
  const secondBackup = secondMonitor.snapshot().recoveredFrom;
  secondMonitor.close();

  assert.notEqual(firstBackup, secondBackup);
  assert.match(basename(firstBackup), /^alerts\.local\.json\.corrupt-2026-11-26T13-31-15-123Z$/);
  assert.match(basename(secondBackup), /^alerts\.local\.json\.corrupt-2026-11-26T13-31-15-123Z-[0-9a-f]{4}$/);
  assert.equal(listCorruptBackups(collisionDir).length, 2);
  assert.equal(Buffer.compare(readFileSync(firstBackup), firstPayload), 0);
  assert.equal(Buffer.compare(readFileSync(secondBackup), secondPayload), 0);
  assert.deepEqual(listTmpFiles(collisionDir), []);
});

test('monitor.close() preserves state.enabled = true on disk while persisting pending dirty trigger and expiry state with zero .tmp files', async t => {
  // 1. Pending dirty trigger + history state during in-flight parallel poll
  const dir1 = makeTempDir(t, 'market-desk-close-trigger-');
  const alertFile1 = join(dir1, 'alerts.local.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const baseBars = makeBars(now, 40, 100);

  let phase = 1;
  let resolveBtcLoaded;
  let resolveEthGate;
  const btcLoaded = new Promise(resolve => { resolveBtcLoaded = resolve; });
  const ethGate = new Promise(resolve => { resolveEthGate = resolve; });

  const load1 = async (_exchange, symbol) => {
    if (phase === 1) return { bars: baseBars.map(b => ({ ...b })) };
    if (symbol === 'BTCUSDT') {
      const next = baseBars.map(b => ({ ...b }));
      next[next.length - 1] = makeBar(now, 106);
      resolveBtcLoaded();
      return { bars: next };
    }
    return ethGate;
  };

  let monitor = createMonitor(load1, alertFile1, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({
    action: 'create',
    alert: {
      id: 'btc-cross',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
    },
  });
  monitor.change({
    action: 'create',
    alert: {
      id: 'eth-wait',
      scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' },
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
    },
  });
  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  phase = 2;
  const polling1 = monitor.poll();
  await btcLoaded;
  await new Promise(resolve => setImmediate(resolve));

  // Close synchronously while ETHUSDT is still pending and BTCUSDT has dirtied state
  monitor.close();
  assert.deepEqual(listTmpFiles(dir1), []);

  const savedBeforeEth = JSON.parse(readFileSync(alertFile1, 'utf8'));
  assert.equal(savedBeforeEth.enabled, true);
  assert.equal(savedBeforeEth.history.length, 1);
  assert.equal(savedBeforeEth.history[0].symbol, 'BTCUSDT');
  assert.equal(savedBeforeEth.rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'triggered');

  // Resolving in-flight load after close and calling close() again preserves state and leaves zero .tmp files
  resolveEthGate({ bars: baseBars.map(b => ({ ...b })) });
  await polling1;
  monitor.close();
  assert.deepEqual(listTmpFiles(dir1), []);

  const reopened1 = createMonitor(async () => ({ bars: baseBars.map(b => ({ ...b })) }), alertFile1, 3600000, { notify: () => {} });
  t.after(() => reopened1.close());
  assert.equal(reopened1.snapshot().enabled, true);
  assert.equal(reopened1.snapshot().history.length, 1);
  assert.equal(reopened1.snapshot().rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'triggered');
  assert.equal(reopened1.snapshot().recoveredFrom, undefined);
  assert.deepEqual(listTmpFiles(dir1), []);

  // 2. Pending dirty expiry state during in-flight poll
  const dir2 = makeTempDir(t, 'market-desk-close-expiry-');
  const alertFile2 = join(dir2, 'alerts.local.json');
  let resolveLoadStarted;
  let resolvePendingLoad;
  const loadStarted = new Promise(resolve => { resolveLoadStarted = resolve; });
  const pendingLoad = new Promise(resolve => { resolvePendingLoad = resolve; });

  const monitor2 = createMonitor(async () => {
    resolveLoadStarted();
    return pendingLoad;
  }, alertFile2, 3600000, { notify: () => {} });
  t.after(() => monitor2.close());

  monitor2.change({ action: 'settings', enabled: false, desktop: false });
  monitor2.change({
    action: 'create',
    alert: {
      id: 'exp-pending',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 100 },
      condition: 'crossingUp',
      expiresAt: Date.now() / 1000 + 0.03,
    },
  });
  monitor2.change({
    action: 'create',
    alert: {
      id: 'active-pending',
      scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' },
      source: { kind: 'price', price: 100 },
      condition: 'crossingUp',
    },
  });

  await new Promise(resolve => setTimeout(resolve, 60));
  monitor2.change({ action: 'settings', enabled: true });
  await loadStarted;

  monitor2.close();
  resolvePendingLoad({ bars: [] });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(listTmpFiles(dir2), []);
  const savedExpiry = JSON.parse(readFileSync(alertFile2, 'utf8'));
  assert.equal(savedExpiry.enabled, true);
  assert.equal(savedExpiry.rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'expired');
  assert.equal(savedExpiry.rules.find(r => r.key.includes('ETHUSDT')).alert.state, 'armed');
});
