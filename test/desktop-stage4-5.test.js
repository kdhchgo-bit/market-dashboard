import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretsStore } from '../electron/secrets-store.mjs';
import { clampBoundsToDisplays, createWindowStateStore } from '../electron/window-state.mjs';
import {
  createRotatingLogger,
  createTrayIconPng,
  createTrayManager,
  redactSecrets,
  syncAutoStart,
} from '../electron/tray-log.mjs';

function createMockSafeStorage(initialAvailable = true) {
  let available = initialAvailable;
  return {
    setAvailable(next) {
      available = Boolean(next);
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plaintext) {
      if (!available) throw new Error('safeStorage encryption is unavailable');
      const payload = Buffer.from(String(plaintext), 'utf8').toString('base64');
      return Buffer.from(`MOCK_ENC:${payload}`, 'utf8');
    },
    decryptString(cipherBuffer) {
      const encoded = Buffer.from(cipherBuffer).toString('utf8');
      if (!encoded.startsWith('MOCK_ENC:')) throw new Error('invalid encrypted payload');
      return Buffer.from(encoded.slice('MOCK_ENC:'.length), 'base64').toString('utf8');
    },
  };
}

function collectPrimitiveValues(value, out = []) {
  if (value === null || typeof value !== 'object') {
    out.push(value);
    return out;
  }
  for (const child of Object.values(value)) {
    collectPrimitiveValues(child, out);
  }
  return out;
}

async function readDecryptedSecrets(store) {
  if (typeof store.loadSecrets === 'function') return store.loadSecrets();
  if (typeof store.getSecrets === 'function') return store.getSecrets();
  throw new Error('secrets store must expose loadSecrets() or getSecrets()');
}

function parsePngChunks(buffer) {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buffer.length >= 8, 'PNG must be at least 8 bytes');
  assert.equal(buffer.subarray(0, 8).equals(magic), true, 'PNG magic header mismatch');

  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    assert.ok(offset + 12 <= buffer.length, 'truncated PNG chunk header');
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= buffer.length, `truncated PNG chunk ${type}`);
    chunks.push({ type, data: buffer.subarray(dataStart, dataEnd) });
    offset = dataEnd + 4;
  }
  return chunks;
}

function writeLoggerEntry(logger, entry) {
  if (typeof logger.log === 'function') return logger.log(entry);
  if (typeof logger.write === 'function') return logger.write(entry);
  if (typeof logger.append === 'function') return logger.append(entry);
  throw new Error('rotating logger must expose log(), write(), or append()');
}

function getLoggerEntries(logger) {
  if (typeof logger.getRecentLogs === 'function') return logger.getRecentLogs();
  if (typeof logger.getEntries === 'function') return logger.getEntries();
  if (typeof logger.entries === 'function') return logger.entries();
  if (typeof logger.getLogs === 'function') return logger.getLogs();
  if (typeof logger.recent === 'function') return logger.recent();
  if (Array.isArray(logger.entries)) return logger.entries;
  throw new Error('rotating logger must expose getRecentLogs(), getEntries(), entries(), getLogs(), or recent()');
}

test('secrets-store encrypts/decrypts roundtrip, exposes boolean-only status, and updates/deletes keys selectively', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-secrets-'));
  try {
    const safeStorage = createMockSafeStorage(true);
    const store1 = createSecretsStore({ userDataDir: dir, safeStorage });

    await store1.saveSecretUpdates({
      kiwoomAppKey: 'KW_APP_PLAIN_123',
      kiwoomSecretKey: 'KW_SEC_PLAIN_456',
      alpacaKeyId: 'ALP_KEY_PLAIN_789',
      alpacaSecretKey: 'ALP_SEC_PLAIN_000',
    });

    const encPath = join(dir, 'secrets.enc');
    assert.equal(existsSync(encPath), true);
    const encRaw = readFileSync(encPath, 'utf8');
    assert.equal(encRaw.includes('KW_APP_PLAIN_123'), false);
    assert.equal(encRaw.includes('KW_SEC_PLAIN_456'), false);
    assert.equal(encRaw.includes('ALP_KEY_PLAIN_789'), false);
    assert.equal(encRaw.includes('ALP_SEC_PLAIN_000'), false);

    const status1 = await store1.getSecretStatus();
    assert.equal(typeof status1, 'object');
    assert.notEqual(status1, null);
    const statusJson1 = JSON.stringify(status1);
    assert.equal(statusJson1.includes('KW_APP_PLAIN_123'), false);
    assert.equal(statusJson1.includes('KW_SEC_PLAIN_456'), false);
    assert.equal(statusJson1.includes('ALP_KEY_PLAIN_789'), false);
    assert.equal(statusJson1.includes('ALP_SEC_PLAIN_000'), false);

    const { alpacaFeed: alpacaFeed1, ...boolStatus1 } = status1;
    assert.ok(['iex', 'sip'].includes(alpacaFeed1));
    for (const val of collectPrimitiveValues(boolStatus1)) {
      assert.equal(typeof val, 'boolean');
    }
    assert.equal(status1.kiwoom, true);
    assert.equal(status1.alpaca, true);
    assert.equal(status1.databento, false);
    assert.equal(status1.encryptionAvailable, true);

    const store2 = createSecretsStore({ userDataDir: dir, safeStorage });
    const loaded2 = await readDecryptedSecrets(store2);
    assert.equal(loaded2.kiwoomAppKey, 'KW_APP_PLAIN_123');
    assert.equal(loaded2.kiwoomSecretKey, 'KW_SEC_PLAIN_456');
    assert.equal(loaded2.alpacaKeyId, 'ALP_KEY_PLAIN_789');
    assert.equal(loaded2.alpacaSecretKey, 'ALP_SEC_PLAIN_000');

    await store2.saveSecretUpdates({
      kiwoomAppKey: '',
      kiwoomSecretKey: undefined,
    });

    const store3 = createSecretsStore({ userDataDir: dir, safeStorage });
    const loaded3 = await readDecryptedSecrets(store3);
    assert.equal(Boolean(loaded3.kiwoomAppKey), false);
    assert.equal(loaded3.kiwoomSecretKey, 'KW_SEC_PLAIN_456');
    assert.equal(loaded3.alpacaKeyId, 'ALP_KEY_PLAIN_789');
    assert.equal(loaded3.alpacaSecretKey, 'ALP_SEC_PLAIN_000');

    const status3 = await store3.getSecretStatus();
    const { alpacaFeed: alpacaFeed3, ...boolStatus3 } = status3;
    assert.ok(['iex', 'sip'].includes(alpacaFeed3));
    for (const val of collectPrimitiveValues(boolStatus3)) {
      assert.equal(typeof val, 'boolean');
    }
    assert.equal(status3.kiwoom, false);
    assert.equal(status3.alpaca, true);
    assert.equal(status3.databento, false);
    assert.equal(status3.encryptionAvailable, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('secrets-store rejects saveSecretUpdates when safeStorage encryption is unavailable and leaves no plaintext', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-secrets-unavail-'));
  try {
    const safeStorage = createMockSafeStorage(false);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });

    await assert.rejects(() => store.saveSecretUpdates({
      kiwoomAppKey: 'PLAIN_KEY_MUST_NOT_PERSIST',
      kiwoomSecretKey: 'PLAIN_SEC_MUST_NOT_PERSIST',
    }));

    const encPath = join(dir, 'secrets.enc');
    if (existsSync(encPath)) {
      const content = readFileSync(encPath, 'utf8');
      assert.equal(content.includes('PLAIN_KEY_MUST_NOT_PERSIST'), false);
      assert.equal(content.includes('PLAIN_SEC_MUST_NOT_PERSIST'), false);
    }

    safeStorage.setAvailable(true);
    await store.saveSecretUpdates({ kiwoomAppKey: 'INITIAL_SAFE_KEY' });
    safeStorage.setAvailable(false);

    await assert.rejects(() => store.saveSecretUpdates({
      kiwoomAppKey: 'SECOND_PLAIN_MUST_NOT_PERSIST',
    }));
    const encAfter = readFileSync(encPath, 'utf8');
    assert.equal(encAfter.includes('SECOND_PLAIN_MUST_NOT_PERSIST'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('secrets-store loads default settings, saves updates, and falls back when settings.json is corrupted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-settings-'));
  try {
    const safeStorage = createMockSafeStorage(true);
    const store1 = createSecretsStore({ userDataDir: dir, safeStorage });

    const defaults = await store1.loadSettings();
    assert.equal(typeof defaults, 'object');
    assert.notEqual(defaults, null);
    const defaultSnapshot = structuredClone(defaults);

    const boolKey = Object.keys(defaults).find(key => typeof defaults[key] === 'boolean');
    const updatedInput = boolKey
      ? { ...defaults, [boolKey]: !defaults[boolKey] }
      : { ...defaults, autoStart: true };
    await store1.saveSettings(updatedInput);

    const store2 = createSecretsStore({ userDataDir: dir, safeStorage });
    const reloaded = await store2.loadSettings();
    if (boolKey) {
      assert.equal(reloaded[boolKey], !defaultSnapshot[boolKey]);
    } else {
      assert.equal(reloaded.autoStart, true);
    }

    writeFileSync(join(dir, 'settings.json'), '{corrupted-json', 'utf8');
    const store3 = createSecretsStore({ userDataDir: dir, safeStorage });
    const fallback = await store3.loadSettings();
    assert.deepEqual(fallback, defaultSnapshot);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clampBoundsToDisplays keeps bounds on connected displays and clamps disconnected monitor coords into primary workArea', () => {
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const secondary = { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };

  const preserved = clampBoundsToDisplays(
    { x: 2100, y: 100, width: 1000, height: 700 },
    [primary, secondary],
  );
  assert.deepEqual(
    { x: preserved.x, y: preserved.y, width: preserved.width, height: preserved.height },
    { x: 2100, y: 100, width: 1000, height: 700 },
  );

  const clampedRight = clampBoundsToDisplays(
    { x: 3000, y: 100, width: 1200, height: 800 },
    [primary],
  );
  assert.ok(clampedRight.x >= primary.workArea.x);
  assert.ok(clampedRight.y >= primary.workArea.y);
  assert.ok(clampedRight.width <= primary.workArea.width);
  assert.ok(clampedRight.height <= primary.workArea.height);
  assert.ok(clampedRight.x + clampedRight.width <= primary.workArea.x + primary.workArea.width);
  assert.ok(clampedRight.y + clampedRight.height <= primary.workArea.y + primary.workArea.height);

  const clampedLeft = clampBoundsToDisplays(
    { x: -2400, y: -400, width: 1000, height: 700 },
    [primary],
  );
  assert.ok(clampedLeft.x >= primary.workArea.x);
  assert.ok(clampedLeft.y >= primary.workArea.y);
  assert.ok(clampedLeft.x + clampedLeft.width <= primary.workArea.x + primary.workArea.width);
  assert.ok(clampedLeft.y + clampedLeft.height <= primary.workArea.y + primary.workArea.height);
});

test('createWindowStateStore saves, flushes, reloads across instances, and falls back on corrupted window-state.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-wstate-'));
  try {
    const filePath = join(dir, 'window-state.json');
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const getDisplays = () => [primary];

    const store1 = createWindowStateStore({ filePath, getDisplays });
    store1.save('main', { x: 140, y: 80, width: 1280, height: 820, maximized: false });
    await store1.flush();
    assert.equal(existsSync(filePath), true);

    const store2 = createWindowStateStore({ filePath, getDisplays });
    const loaded = await store2.load('main');
    assert.equal(loaded.x, 140);
    assert.equal(loaded.y, 80);
    assert.equal(loaded.width, 1280);
    assert.equal(loaded.height, 820);

    writeFileSync(filePath, '{corrupted-window-state', 'utf8');
    const store3 = createWindowStateStore({ filePath, getDisplays });
    const fallback = await store3.load('main');
    assert.equal(typeof fallback, 'object');
    assert.notEqual(fallback, null);
    assert.equal(Number.isFinite(fallback.x), true);
    assert.equal(Number.isFinite(fallback.y), true);
    assert.ok(fallback.width > 0 && fallback.width <= primary.workArea.width);
    assert.ok(fallback.height > 0 && fallback.height <= primary.workArea.height);
    assert.ok(fallback.x >= primary.workArea.x);
    assert.ok(fallback.y >= primary.workArea.y);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createTrayIconPng(16) returns valid 16x16 PNG with IHDR, IDAT, and IEND chunks', () => {
  const png = Buffer.from(createTrayIconPng(16));
  const chunks = parsePngChunks(png);
  const types = chunks.map(c => c.type);

  assert.equal(types[0], 'IHDR');
  assert.ok(types.includes('IDAT'));
  assert.equal(types[types.length - 1], 'IEND');

  const ihdr = chunks[0].data;
  assert.equal(ihdr.readUInt32BE(0), 16);
  assert.equal(ihdr.readUInt32BE(4), 16);
});

test('redactSecrets masks credential query pairs, Bearer tokens, and JSON secrets with [REDACTED]', () => {
  const samples = [
    { input: 'kiwoomAppKey=MY_KW_APP_SECRET&symbol=005930', leak: 'MY_KW_APP_SECRET', keep: 'symbol=005930' },
    { input: 'Authorization: Bearer abc123', leak: 'abc123', keep: 'Authorization:' },
    { input: 'kiwoomSecretKey=KW_SEC_999 alpacaKeyId=ALP_ID_888', leak: 'KW_SEC_999', keep: '' },
    { input: 'alpacaSecretKey=ALP_SEC_777 databentoApiKey=DB_KEY_666', leak: 'ALP_SEC_777', keep: '' },
    { input: '{"kiwoomAppKey":"JSON_KW_555"}', leak: 'JSON_KW_555', keep: '' },
  ];

  for (const { input, leak, keep } of samples) {
    const out = redactSecrets(input);
    assert.equal(out.includes(leak), false);
    assert.equal(out.includes('[REDACTED]'), true);
    if (keep) assert.equal(out.includes(keep), true);
  }

  assert.equal(redactSecrets('alpacaKeyId=ALP_ID_888').includes('ALP_ID_888'), false);
  assert.equal(redactSecrets('databentoApiKey=DB_KEY_666').includes('DB_KEY_666'), false);
  assert.equal(redactSecrets('market engine ready 005930'), 'market engine ready 005930');
});

test('createRotatingLogger writes logs, rotates to .log.1 past maxBytes, caps ring buffer at maxEntries, and redacts secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-log-'));
  try {
    const logger = createRotatingLogger({ logDir: dir, maxBytes: 512, maxEntries: 10 });

    for (let i = 0; i < 15; i++) {
      const secretPart = (i === 10 || i === 13) ? ' kiwoomAppKey=LOG_SECRET_KEY_111 Bearer logToken222' : '';
      writeLoggerEntry(logger, {
        level: 'info',
        scope: 'engine',
        message: `entry-${String(i).padStart(2, '0')} padding-payload-for-rotation-check${secretPart}`,
        at: 1700000000000 + i * 1000,
      });
    }

    if (typeof logger.flush === 'function') await logger.flush();

    const files = readdirSync(dir);
    const activeLog = files.find(name => name.endsWith('.log'));
    const rotatedLog = files.find(name => name.endsWith('.log.1'));
    assert.ok(activeLog, 'expected primary .log file to be created');
    assert.ok(rotatedLog, 'expected rotated .log.1 file when exceeding maxBytes');

    const combinedDisk = files.map(name => readFileSync(join(dir, name), 'utf8')).join('\n');
    assert.equal(combinedDisk.includes('LOG_SECRET_KEY_111'), false);
    assert.equal(combinedDisk.includes('logToken222'), false);
    assert.equal(combinedDisk.includes('[REDACTED]'), true);

    const entries = getLoggerEntries(logger);
    assert.ok(Array.isArray(entries));
    assert.equal(entries.length, 10);
    const serializedEntries = JSON.stringify(entries);
    assert.equal(serializedEntries.includes('entry-00'), false);
    assert.equal(serializedEntries.includes('entry-14'), true);
    assert.equal(serializedEntries.includes('LOG_SECRET_KEY_111'), false);
    assert.equal(serializedEntries.includes('logToken222'), false);

    if (typeof logger.close === 'function') await logger.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('syncAutoStart skips setLoginItemSettings when disabled and exports createTrayManager', () => {
  assert.equal(typeof createTrayManager, 'function');

  const calls = [];
  const mockApp = {
    setLoginItemSettings(options) {
      calls.push(options);
    },
    getLoginItemSettings() {
      return { openAtLogin: false };
    },
  };

  syncAutoStart(mockApp, true, { disabled: true });
  assert.equal(calls.length, 0);

  syncAutoStart(mockApp, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.openAtLogin, true);
});
