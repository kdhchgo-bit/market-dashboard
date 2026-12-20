import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretsStore, DEFAULT_SETTINGS, SECRET_KEYS } from '../electron/secrets-store.mjs';
import { createRotatingLogger, redactSecrets } from '../electron/tray-log.mjs';

// Reversible fake safeStorage (dummy only; no real crypto needed for these boundaries).
function createFakeSafeStorage({ available = true } = {}) {
  const state = { available, failEncrypt: false, encryptCalls: 0 };
  return {
    state,
    isEncryptionAvailable: () => state.available,
    encryptString(plain) {
      state.encryptCalls += 1;
      if (state.failEncrypt) throw new Error('encrypt failed');
      return Buffer.from(`FAKE:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8');
    },
    decryptString(buf) {
      const text = Buffer.from(buf).toString('utf8');
      if (!text.startsWith('FAKE:')) throw new Error('bad header');
      return Buffer.from(text.slice(5), 'base64').toString('utf8');
    },
  };
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'market-desk-extra-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function withTempDirSync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-extra-log-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const parseJsonl = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ---------------------------------------------------------------- secrets-store

test('safeStorage missing, partial, or without isEncryptionAvailable is treated as unavailable', async () => {
  await withTempDir(async (dir) => {
    const variants = [undefined, null, {}, { isEncryptionAvailable: () => 0 }];
    for (const safeStorage of variants) {
      const store = createSecretsStore({ userDataDir: dir, safeStorage });
      assert.equal((await store.getSecretStatus()).encryptionAvailable, false);
      await assert.rejects(() => store.saveSecretUpdates({ databentoApiKey: 'DUMMY_X' }), /safeStorage/);
    }
    assert.equal(existsSync(join(dir, 'secrets.enc')), false, 'nothing may be written when encryption is unavailable');
  });
});

test('unavailable encryption still serves a pre-existing secrets.enc as empty and does not touch it', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createFakeSafeStorage();
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    await store.saveSecretUpdates({ databentoApiKey: 'DUMMY_DB_1' });
    const before = await readFile(join(dir, 'secrets.enc'));

    safeStorage.state.available = false;
    assert.equal((await store.loadSecrets()).databentoApiKey, '');
    await assert.rejects(() => store.saveSecretUpdates({ alpacaFeed: 'sip' }), /safeStorage/);
    assert.deepEqual(await readFile(join(dir, 'secrets.enc')), before);
    // alpacaFeed must not leak into settings when the secret write was rejected
    assert.equal((await store.loadSettings()).alpacaFeed, 'iex');

    safeStorage.state.available = true;
    assert.equal((await store.loadSecrets()).databentoApiKey, 'DUMMY_DB_1');
  });
});

test('encryptString failure leaves the previous secrets.enc intact, no tmp files, and the queue keeps working', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createFakeSafeStorage();
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    await store.saveSecretUpdates({ kiwoomAppKey: 'DUMMY_KW_A', kiwoomSecretKey: 'DUMMY_KW_B' });
    const before = await readFile(join(dir, 'secrets.enc'));

    safeStorage.state.failEncrypt = true;
    const [failed, ok] = await Promise.allSettled([
      store.saveSecretUpdates({ kiwoomAppKey: 'DUMMY_NEW' }),
      store.saveSettings({ autoStart: true }),
    ]);
    assert.equal(failed.status, 'rejected');
    assert.equal(ok.status, 'fulfilled', 'a failed write must not poison the queue');
    assert.deepEqual(await readFile(join(dir, 'secrets.enc')), before);
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('.tmp')), []);

    safeStorage.state.failEncrypt = false;
    await store.saveSecretUpdates({ databentoApiKey: 'DUMMY_DB' });
    const loaded = await store.loadSecrets();
    assert.equal(loaded.kiwoomAppKey, 'DUMMY_KW_A');
    assert.equal(loaded.databentoApiKey, 'DUMMY_DB');
  });
});

test('corrupt settings.json (garbage, array, null, wrong types, empty) falls back to defaults and next save repairs it', async () => {
  await withTempDir(async (dir) => {
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    const settingsPath = join(dir, 'settings.json');
    const payloads = [
      '{not json',
      '[1,2,3]',
      'null',
      '"str"',
      '',
      '\u0000\u0001\u0002',
      JSON.stringify({ closeToTray: 'no', desktopNotifications: 0, autoStart: null, alpacaFeed: 'weird' }),
    ];
    for (const payload of payloads) {
      await writeFile(settingsPath, payload);
      assert.deepEqual(await store.loadSettings(), { ...DEFAULT_SETTINGS }, `payload ${JSON.stringify(payload)}`);
      assert.equal((await store.getSecretStatus()).alpacaFeed, 'iex');
    }

    await writeFile(settingsPath, '{not json');
    const saved = await store.saveSettings({ autoStart: true });
    assert.deepEqual(saved, { ...DEFAULT_SETTINGS, autoStart: true });
    assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), saved);
  });
});

test('settings.json with partial/extra fields is normalized and unknown fields are dropped on save', async () => {
  await withTempDir(async (dir) => {
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ closeToTray: false, alpacaFeed: 'sip', injected: 'x', kiwoomAppKey: 'DUMMY_LEAK' }),
    );
    assert.deepEqual(await store.loadSettings(), {
      closeToTray: false,
      desktopNotifications: true,
      autoStart: false,
      alpacaFeed: 'sip',
    });
    await store.saveSettings({});
    const onDisk = await readFile(join(dir, 'settings.json'), 'utf8');
    assert.equal(onDisk.includes('injected'), false);
    assert.equal(onDisk.includes('DUMMY_LEAK'), false);
  });
});

test('saveSettings ignores non-boolean values and non-object patches; invalid alpacaFeed coerces to iex', async () => {
  await withTempDir(async (dir) => {
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    await store.saveSettings({ closeToTray: false, alpacaFeed: 'sip' });
    for (const bad of [null, undefined, 'x', 42, [true], () => {}]) {
      const result = await store.saveSettings(bad);
      assert.deepEqual(result, { ...DEFAULT_SETTINGS, closeToTray: false, alpacaFeed: 'sip' });
    }
    const result = await store.saveSettings({ closeToTray: 'true', autoStart: 1, desktopNotifications: null });
    assert.equal(result.closeToTray, false);
    assert.equal(result.autoStart, false);
    assert.equal(result.desktopNotifications, true);
    assert.equal((await store.saveSettings({ alpacaFeed: 'SIP' })).alpacaFeed, 'iex');
    assert.equal((await store.saveSettings({ alpacaFeed: 'sip' })).alpacaFeed, 'sip');
    assert.equal((await store.saveSettings({ alpacaFeed: null })).alpacaFeed, 'iex');
  });
});

test('invalid userDataDir (missing, empty, non-string) rejects every async API with a clear error', async () => {
  const bad = [undefined, null, '', 0, 123, {}, ['x']];
  for (const userDataDir of bad) {
    const store = createSecretsStore({ userDataDir, safeStorage: createFakeSafeStorage() });
    await assert.rejects(() => store.loadSettings(), /userDataDir/);
    await assert.rejects(() => store.saveSettings({ autoStart: true }), /userDataDir/);
    await assert.rejects(() => store.loadSecrets(), /userDataDir/);
    await assert.rejects(() => store.getSecretStatus(), /userDataDir/);
    await assert.rejects(() => store.saveSecretUpdates({ databentoApiKey: 'DUMMY' }), /userDataDir/);
  }
  // Call with no argument at all must not throw synchronously.
  const store = createSecretsStore();
  await assert.rejects(() => store.loadSettings(), /userDataDir/);
});

test('userDataDir pointing at a regular file rejects saves and does not corrupt that file', async () => {
  await withTempDir(async (dir) => {
    const filePath = join(dir, 'not-a-dir');
    await writeFile(filePath, 'KEEP');
    const store = createSecretsStore({ userDataDir: filePath, safeStorage: createFakeSafeStorage() });
    await assert.rejects(() => store.saveSettings({ autoStart: true }));
    await assert.rejects(() => store.saveSecretUpdates({ databentoApiKey: 'DUMMY' }));
    assert.equal(await readFile(filePath, 'utf8'), 'KEEP');
    // reads degrade to defaults
    assert.deepEqual(await store.loadSettings(), { ...DEFAULT_SETTINGS });
  });
});

test('nonexistent nested userDataDir is created on first save, and path-traversal-like keys never escape it', async () => {
  await withTempDir(async (dir) => {
    const nested = join(dir, 'a', 'b', 'c');
    const store = createSecretsStore({ userDataDir: nested, safeStorage: createFakeSafeStorage() });
    // read before any write: defaults, no directory creation
    assert.deepEqual(await store.loadSettings(), { ...DEFAULT_SETTINGS });
    assert.equal(existsSync(nested), false);

    await store.saveSecretUpdates({ databentoApiKey: 'DUMMY_DB', '../escape': 'DUMMY_ESC', __proto__: { x: 1 } });
    assert.deepEqual((await readdir(nested)).sort(), ['secrets.enc']);
    assert.deepEqual((await readdir(dir)).sort(), ['a']);
    const loaded = await store.loadSecrets();
    assert.equal(loaded.databentoApiKey, 'DUMMY_DB');
    assert.deepEqual(Object.keys(loaded).sort(), [...SECRET_KEYS, 'alpacaFeed'].sort());
  });
});

test('unknown fields and non-string values inside a decrypted secrets file are dropped on load and on next save', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createFakeSafeStorage();
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const payload = {
      kiwoomAppKey: '  DUMMY_KW  ',
      kiwoomSecretKey: 12345,
      alpacaKeyId: null,
      alpacaSecretKey: ['x'],
      databentoApiKey: 'DUMMY_DB',
      extraField: 'DUMMY_EXTRA',
    };
    await writeFile(join(dir, 'secrets.enc'), safeStorage.encryptString(JSON.stringify(payload)));

    const loaded = await store.loadSecrets();
    assert.equal(loaded.kiwoomAppKey, 'DUMMY_KW');
    assert.equal(loaded.kiwoomSecretKey, '');
    assert.equal(loaded.alpacaKeyId, '');
    assert.equal(loaded.alpacaSecretKey, '');
    assert.equal('extraField' in loaded, false);

    await store.saveSecretUpdates({});
    const stored = JSON.parse(safeStorage.decryptString(await readFile(join(dir, 'secrets.enc'))));
    assert.deepEqual(stored, { kiwoomAppKey: 'DUMMY_KW', databentoApiKey: 'DUMMY_DB' });
  });
});

test('saveSecretUpdates with null/array/primitive patch is a no-op that keeps existing keys', async () => {
  await withTempDir(async (dir) => {
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    await store.saveSecretUpdates({ alpacaKeyId: 'DUMMY_ID', alpacaSecretKey: 'DUMMY_SEC' });
    for (const bad of [null, undefined, 'str', 7, ['alpacaKeyId']]) {
      const status = await store.saveSecretUpdates(bad);
      assert.equal(status.alpaca, true);
    }
    assert.equal((await store.loadSecrets()).alpacaKeyId, 'DUMMY_ID');
  });
});

test('alpacaFeed via saveSecretUpdates lives in settings.json only; secrets never reach settings.json or plaintext disk', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createFakeSafeStorage();
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const secrets = {
      kiwoomAppKey: 'DUMMY_PLAIN_KW_APP',
      kiwoomSecretKey: 'DUMMY_PLAIN_KW_SEC',
      alpacaKeyId: 'DUMMY_PLAIN_AL_ID',
      alpacaSecretKey: 'DUMMY_PLAIN_AL_SEC',
      databentoApiKey: 'DUMMY_PLAIN_DB',
    };
    await store.saveSecretUpdates({ ...secrets, alpacaFeed: 'bogus' });
    assert.equal((await store.loadSettings()).alpacaFeed, 'iex');
    await store.saveSecretUpdates({ alpacaFeed: 'sip' });
    assert.equal((await store.loadSecrets()).alpacaFeed, 'sip');

    const settingsText = await readFile(join(dir, 'settings.json'), 'utf8');
    for (const value of Object.values(secrets)) {
      assert.equal(settingsText.includes(value), false, 'secret leaked into settings.json');
    }
    assert.deepEqual(Object.keys(JSON.parse(settingsText)).sort(), Object.keys(DEFAULT_SETTINGS).sort());
    // alpacaFeed alone must not wipe the keys
    assert.equal((await store.loadSecrets()).databentoApiKey, secrets.databentoApiKey);
  });
});

test('heavy concurrent mixed writes are serialized: last write per key wins, no lost updates, no tmp files', async () => {
  await withTempDir(async (dir) => {
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    const tasks = [];
    for (let i = 0; i < 25; i += 1) {
      tasks.push(store.saveSecretUpdates({ databentoApiKey: `DUMMY_DB_${i}` }));
      tasks.push(store.saveSecretUpdates({ kiwoomAppKey: `DUMMY_KW_${i}` }));
      tasks.push(store.saveSettings(i % 2 === 0 ? { closeToTray: false } : { autoStart: true }));
    }
    await Promise.all(tasks);

    const loaded = await store.loadSecrets();
    assert.equal(loaded.databentoApiKey, 'DUMMY_DB_24');
    assert.equal(loaded.kiwoomAppKey, 'DUMMY_KW_24');
    const settings = await store.loadSettings();
    assert.equal(settings.closeToTray, false);
    assert.equal(settings.autoStart, true);
    assert.deepEqual((await readdir(dir)).sort(), ['secrets.enc', 'settings.json']);
  });
});

test('two store instances on one directory leave a valid, parseable file (last writer wins, no torn data)', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createFakeSafeStorage();
    const a = createSecretsStore({ userDataDir: dir, safeStorage });
    const b = createSecretsStore({ userDataDir: dir, safeStorage });
    // Separate instances have separate queues; on Windows a rename may hit EPERM (reported), so tolerate rejections.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => [
        a.saveSecretUpdates({ databentoApiKey: `DUMMY_A_${i}` }),
        b.saveSecretUpdates({ databentoApiKey: `DUMMY_B_${i}` }),
      ]).flat(),
    );
    assert.ok(results.some((r) => r.status === 'fulfilled'));
    const loaded = await a.loadSecrets();
    assert.match(loaded.databentoApiKey, /^DUMMY_[AB]_\d$/);
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('.tmp')), []);
  });
});

test('secrets.enc being a directory surfaces a non-ENOENT read error instead of silently returning empty', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'secrets.enc'));
    const store = createSecretsStore({ userDataDir: dir, safeStorage: createFakeSafeStorage() });
    await assert.rejects(() => store.loadSecrets());
    await assert.rejects(() => store.getSecretStatus());
  });
});

// -------------------------------------------------------------------- tray-log

test('logger without logDir keeps only the in-memory ring and reports no file path', () => {
  const logger = createRotatingLogger({ maxEntries: 3 });
  assert.equal(logger.getLogFilePath(), null);
  for (let i = 0; i < 5; i += 1) logger.log('info', 'mem', `m${i}`);
  assert.deepEqual(logger.getRecentLogs().map((e) => e.message), ['m2', 'm3', 'm4']);
});

test('logger with unusable logDir (path below a regular file) never throws and still records and notifies', () => {
  withTempDirSync((dir) => {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'x');
    const seen = [];
    const logger = createRotatingLogger({ logDir: join(blocker, 'logs'), onEntry: (e) => seen.push(e.message) });
    assert.doesNotThrow(() => logger.log('error', 'disk', 'still works'));
    assert.deepEqual(seen, ['still works']);
    assert.equal(logger.getRecentLogs(1)[0].message, 'still works');
    assert.equal(readFileSync(blocker, 'utf8'), 'x');
  });
});

test('logger survives the log directory being deleted at runtime without throwing', () => {
  withTempDirSync((dir) => {
    const logDir = join(dir, 'logs');
    const logger = createRotatingLogger({ logDir, fileName: 'gone.log' });
    logger.log('info', 'a', 'first');
    rmSync(logDir, { recursive: true, force: true });
    assert.doesNotThrow(() => logger.log('info', 'a', 'after-delete'));
    assert.equal(logger.getRecentLogs().length, 2);
  });
});

test('maxEntries and maxBytes normalization: 0, negative, fractional, NaN-like inputs', () => {
  const none = createRotatingLogger({ maxEntries: 0 });
  none.log('info', 's', 'x');
  assert.deepEqual(none.getRecentLogs(), []);

  const negative = createRotatingLogger({ maxEntries: -5 });
  negative.log('info', 's', 'x');
  assert.deepEqual(negative.getRecentLogs(), []);

  const frac = createRotatingLogger({ maxEntries: 2.9 });
  for (let i = 0; i < 4; i += 1) frac.log('info', 's', `m${i}`);
  assert.equal(frac.getRecentLogs().length, 2);

  const garbage = createRotatingLogger({ maxEntries: 'abc' });
  for (let i = 0; i < 600; i += 1) garbage.log('info', 's', `m${i}`);
  assert.equal(garbage.getRecentLogs(Infinity).length, 500, 'non-numeric maxEntries falls back to 500');
});

test('getRecentLogs limit handling and returned entries are defensive copies', () => {
  const logger = createRotatingLogger({ maxEntries: 10 });
  for (let i = 0; i < 5; i += 1) logger.log('info', 's', `m${i}`);
  assert.deepEqual(logger.getRecentLogs(0), []);
  assert.deepEqual(logger.getRecentLogs(-3), []);
  assert.deepEqual(logger.getRecentLogs(2).map((e) => e.message), ['m3', 'm4']);
  assert.equal(logger.getRecentLogs(99).length, 5);
  assert.equal(logger.getRecentLogs('abc').length, 5);

  const copy = logger.getRecentLogs(1)[0];
  copy.message = 'tampered';
  assert.equal(logger.getRecentLogs(1)[0].message, 'm4');
});

test('log() accepts object form and defaults level/scope for missing or nullish fields', () => {
  const logger = createRotatingLogger();
  const e1 = logger.log({ level: 'warn', scope: 'obj', message: 'hello' });
  assert.deepEqual([e1.level, e1.scope, e1.message], ['warn', 'obj', 'hello']);
  const e2 = logger.log();
  assert.deepEqual([e2.level, e2.scope, e2.message], ['info', 'app', '']);
  const e3 = logger.log(null, null, null);
  assert.deepEqual([e3.level, e3.scope, e3.message], ['info', 'app', '']);
  assert.equal(typeof e3.at, 'number');
});

test('maxBytes=0 / tiny values clamp to 1 byte: every line rotates, only active + one .1 survive', () => {
  withTempDirSync((dir) => {
    const logger = createRotatingLogger({ logDir: dir, fileName: 't.log', maxBytes: 0 });
    for (let i = 0; i < 4; i += 1) logger.log('info', 'r', `line${i}`);
    assert.deepEqual((require_readdir(dir)).sort(), ['t.log', 't.log.1']);
    assert.equal(readFileSync(join(dir, 't.log'), 'utf8'), '');
    assert.deepEqual(parseJsonl(readFileSync(join(dir, 't.log.1'), 'utf8')).map((r) => r.message), ['line3']);
  });
});

test('a single oversized entry is written whole to the backup, never truncated, and active file restarts empty', () => {
  withTempDirSync((dir) => {
    const logger = createRotatingLogger({ logDir: dir, fileName: 'big.log', maxBytes: 200 });
    const big = 'x'.repeat(5000);
    logger.log('info', 'big', big);
    assert.equal(readFileSync(join(dir, 'big.log'), 'utf8'), '');
    const rec = parseJsonl(readFileSync(join(dir, 'big.log.1'), 'utf8'));
    assert.equal(rec.length, 1);
    assert.equal(rec[0].message.length, 5000);
  });
});

test('pre-existing oversized log rotates on first write and replaces an older .1 backup', () => {
  withTempDirSync((dir) => {
    writeFileSync(join(dir, 'pre.log'), `${JSON.stringify({ message: 'old-active' })}\n`.repeat(50));
    writeFileSync(join(dir, 'pre.log.1'), 'ancient\n');
    const logger = createRotatingLogger({ logDir: dir, fileName: 'pre.log', maxBytes: 500 });
    logger.log('info', 'r', 'new-line');
    const backup = readFileSync(join(dir, 'pre.log.1'), 'utf8');
    assert.equal(backup.includes('ancient'), false);
    assert.equal(backup.includes('old-active'), true);
    assert.equal(backup.includes('new-line'), true);
    assert.equal(readFileSync(join(dir, 'pre.log'), 'utf8'), '');
  });
});

test('each persisted entry is exactly one JSONL line even with newlines, quotes, and unicode in the message', () => {
  withTempDirSync((dir) => {
    const logger = createRotatingLogger({ logDir: dir, fileName: 'j.log' });
    const messages = ['line1\nline2\r\nline3', 'quote " and \\ backslash', '한글 로그 ☃ \u{1F4C8}', ''];
    for (const m of messages) logger.log('info', 'j', m);
    const text = readFileSync(join(dir, 'j.log'), 'utf8');
    assert.equal(text.split('\n').filter(Boolean).length, messages.length);
    assert.deepEqual(parseJsonl(text).map((r) => r.message), messages);
  });
});

test('redaction: case-insensitive keys, single/double quotes, values with spaces, multiple per line, bearer case', () => {
  const cases = [
    ['APPKEY=DUMMY_R1', 'DUMMY_R1'],
    ['ApiKey: DUMMY_R2', 'DUMMY_R2'],
    ["{'accessToken': 'DUMMY_R3'}", 'DUMMY_R3'],
    ['{"secret": "DUMMY R4 WITH SPACE"}', 'SPACE'],
    ['bearer DUMMY_R5', 'DUMMY_R5'],
    ['BEARER   DUMMY_R6', 'DUMMY_R6'],
    ['password=DUMMY_R7&refreshToken=DUMMY_R8;', 'DUMMY_R8'],
    ['KIWOOM_APP_KEY=DUMMY_R9 DATABENTO_API_KEY=DUMMY_R10', 'DUMMY_R10'],
    ['APCA-API-KEY-ID: DUMMY_R11', 'DUMMY_R11'],
    ['APCA-API-SECRET-KEY=DUMMY_R12', 'DUMMY_R12'],
  ];
  for (const [raw, secret] of cases) {
    const out = redactSecrets(raw);
    assert.equal(out.includes(secret), false, `leaked in: ${raw} -> ${out}`);
    assert.ok(out.includes('[REDACTED]'));
  }
  assert.equal(redactSecrets('password=DUMMY_R7&refreshToken=DUMMY_R8;').includes('DUMMY_R7'), false);
  assert.equal(redactSecrets('KIWOOM_APP_KEY=DUMMY_R9 DATABENTO_API_KEY=DUMMY_R10').includes('DUMMY_R9'), false);
});

test('redactSecrets passes through harmless text and coerces non-string input', () => {
  assert.equal(redactSecrets(undefined), '');
  assert.equal(redactSecrets(null), '');
  assert.equal(redactSecrets(42), '42');
  assert.equal(redactSecrets('price=123 symbol=AAPL'), 'price=123 symbol=AAPL');
  assert.equal(redactSecrets('secretary=Jane'), 'secretary=Jane', 'word boundary: secretary is not secret');
  assert.equal(redactSecrets(new Error('appKey=DUMMY_E1')).includes('DUMMY_E1'), false);
  // re-redacting must still never reveal the value
  assert.equal(redactSecrets(redactSecrets('appKey=DUMMY_I1')).includes('DUMMY_I1'), false);
});

test('logger never lets message-embedded keys reach memory, disk, onEntry, or the rotated backup', () => {
  withTempDirSync((dir) => {
    const seen = [];
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'leak.log',
      maxBytes: 300,
      onEntry: (e) => seen.push(e),
    });
    const secrets = ['DUMMY_LK_1', 'DUMMY_LK_2', 'DUMMY_LK_3', 'DUMMY_LK_4', 'DUMMY_LK_5', 'DUMMY_LK_6'];
    logger.log('info', 'a', `appKey=${secrets[0]}`);
    logger.log('info', 'a', { toString: () => `Bearer ${secrets[1]}` });
    logger.log('info', 'a', new Error(`secretKey=${secrets[2]}`));
    logger.log({ level: 'warn', scope: 'a', message: `{"alpacaSecretKey":"${secrets[3]}"}` });
    logger.log('error', 'a', `request failed: databentoApiKey=${secrets[4]}, retrying`);
    logger.log('error', 'a', `Authorization: Bearer ${secrets[5]}`);

    const corpus = [
      JSON.stringify(logger.getRecentLogs()),
      JSON.stringify(seen),
      readFileSync(join(dir, 'leak.log'), 'utf8'),
      existsSync(join(dir, 'leak.log.1')) ? readFileSync(join(dir, 'leak.log.1'), 'utf8') : '',
    ].join('\n');
    for (const s of secrets) assert.equal(corpus.includes(s), false, `${s} leaked`);
    assert.ok(existsSync(join(dir, 'leak.log.1')), 'test should exercise the rotated backup too');
  });
});

test('rotation stays bounded under sustained logging (active + one backup, each bounded by maxBytes + one line)', () => {
  withTempDirSync((dir) => {
    const maxBytes = 2000;
    const logger = createRotatingLogger({ logDir: dir, fileName: 'b.log', maxBytes, maxEntries: 5 });
    for (let i = 0; i < 300; i += 1) logger.log('info', 'load', `entry-${i} ${'p'.repeat(40)}`);
    assert.deepEqual(require_readdir(dir).sort(), ['b.log', 'b.log.1']);
    const lineMax = 200;
    for (const name of ['b.log', 'b.log.1']) {
      assert.ok(Buffer.byteLength(readFileSync(join(dir, name), 'utf8')) < maxBytes + lineMax, `${name} grew unbounded`);
    }
    const all = [...parseJsonl(readFileSync(join(dir, 'b.log.1'), 'utf8')), ...parseJsonl(readFileSync(join(dir, 'b.log'), 'utf8'))];
    assert.ok(all.at(-1).message.startsWith('entry-299'), 'most recent entry must be preserved');
    assert.equal(logger.getRecentLogs(100).length, 5);
  });
});

test('redaction covers client_secret, clientSecret, api_key, x-api-key, token=, Authorization: Basic', () => {
  for (const raw of [
    'client_secret=DUMMY_G1', 'clientSecret=DUMMY_G2', 'api_key=DUMMY_G3', 'x-api-key: DUMMY_G4', 'token=DUMMY_G5',
    'Authorization: Basic DUMMY_G6',
  ]) {
    assert.equal(redactSecrets(raw).includes('DUMMY_G'), false, raw);
  }
});

test('redaction does not mangle ordinary text that merely contains "Basic"', () => {
  assert.equal(redactSecrets('Basic setup finished'), 'Basic setup finished');
});

import { readdirSync } from 'node:fs';
function require_readdir(dir) {
  return readdirSync(dir);
}
