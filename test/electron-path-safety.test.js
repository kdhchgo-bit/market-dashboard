import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSecretsStore,
  DEFAULT_SETTINGS,
  SECRET_KEYS,
} from '../electron/secrets-store.mjs';
import {
  clampBoundsToDisplays,
  createWindowStateStore,
} from '../electron/window-state.mjs';

function createMockSafeStorage(initialAvailable = true) {
  let available = initialAvailable;
  return {
    isEncryptionAvailable() {
      return available;
    },
    setAvailable(next) {
      available = Boolean(next);
    },
    encryptString(plaintext) {
      if (!available) throw new Error('safeStorage unavailable');
      return Buffer.from(`MOCK:${Buffer.from(plaintext, 'utf8').toString('base64')}`, 'utf8');
    },
    decryptString(buf) {
      if (!available) throw new Error('safeStorage unavailable');
      const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!text.startsWith('MOCK:')) throw new Error('invalid payload');
      return Buffer.from(text.slice(5), 'base64').toString('utf8');
    },
  };
}

async function withTempDir(prefix, fn) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('createSecretsStore.saveSettings filters unknown keys and normalizes alpacaFeed', async () => {
  await withTempDir('market-desk-path-safety-settings-', async (dir) => {
    const store = createSecretsStore({
      userDataDir: dir,
      safeStorage: createMockSafeStorage(true),
    });

    const savedSip = await store.saveSettings({
      closeToTray: false,
      desktopNotifications: 'invalid-bool',
      autoStart: 1,
      alpacaFeed: 'sip',
      unknownKey: 'should-not-persist',
      extraNested: { evil: true },
    });

    assert.deepEqual(savedSip, {
      closeToTray: false,
      desktopNotifications: DEFAULT_SETTINGS.desktopNotifications,
      autoStart: DEFAULT_SETTINGS.autoStart,
      alpacaFeed: 'sip',
    });
    assert.equal('unknownKey' in savedSip, false);
    assert.equal('extraNested' in savedSip, false);

    const rawOnDisk = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(Object.keys(rawOnDisk).sort(), [
      'alpacaFeed',
      'autoStart',
      'closeToTray',
      'desktopNotifications',
    ]);
    assert.equal(rawOnDisk.alpacaFeed, 'sip');

    // Omitting alpacaFeed preserves previously normalized 'sip'
    const preserved = await store.saveSettings({ autoStart: true, anotherUnknown: 42 });
    assert.deepEqual(preserved, {
      closeToTray: false,
      desktopNotifications: DEFAULT_SETTINGS.desktopNotifications,
      autoStart: true,
      alpacaFeed: 'sip',
    });

    // Any alpacaFeed value other than exact 'sip' normalizes to 'iex'
    for (const badFeed of ['iex', 'SIP', 'raw', '', null, 123, { feed: 'sip' }]) {
      const normalized = await store.saveSettings({ alpacaFeed: badFeed });
      assert.equal(normalized.alpacaFeed, 'iex');
    }

    // Non-object patch does not throw and keeps current valid settings
    const afterArrayPatch = await store.saveSettings(['bad']);
    assert.deepEqual(afterArrayPatch, {
      closeToTray: false,
      desktopNotifications: DEFAULT_SETTINGS.desktopNotifications,
      autoStart: true,
      alpacaFeed: 'iex',
    });
  });
});

test('createSecretsStore.saveSecretUpdates handles whitespace-only and non-string inputs cleanly', async () => {
  await withTempDir('market-desk-path-safety-secrets-', async (dir) => {
    const store = createSecretsStore({
      userDataDir: dir,
      safeStorage: createMockSafeStorage(true),
    });

    // Non-string inputs when no secrets exist must not store coerced values
    const statusAfterNonStrings = await store.saveSecretUpdates({
      kiwoomAppKey: 12345,
      kiwoomSecretKey: true,
      alpacaKeyId: { value: 'abc' },
      alpacaSecretKey: ['xyz'],
      databentoApiKey: 0,
    });

    assert.deepEqual(statusAfterNonStrings, {
      kiwoom: false,
      alpaca: false,
      databento: false,
      alpacaFeed: 'iex',
      encryptionAvailable: true,
    });

    const emptyLoaded = await store.loadSecrets();
    for (const key of SECRET_KEYS) {
      assert.equal(emptyLoaded[key], '');
    }

    // Valid values with surrounding whitespace are trimmed
    await store.saveSecretUpdates({
      kiwoomAppKey: '  kw-app-1  ',
      kiwoomSecretKey: '\tkw-sec-1\n',
      alpacaKeyId: ' alp-id-1 ',
      alpacaSecretKey: ' alp-sec-1 ',
      databentoApiKey: ' db-key-1 ',
      alpacaFeed: 'sip',
    });

    let loaded = await store.loadSecrets();
    assert.equal(loaded.kiwoomAppKey, 'kw-app-1');
    assert.equal(loaded.kiwoomSecretKey, 'kw-sec-1');
    assert.equal(loaded.alpacaKeyId, 'alp-id-1');
    assert.equal(loaded.alpacaSecretKey, 'alp-sec-1');
    assert.equal(loaded.databentoApiKey, 'db-key-1');
    assert.equal(loaded.alpacaFeed, 'sip');

    // Non-string updates leave existing valid secrets intact; whitespace-only clears targeted keys
    await store.saveSecretUpdates({
      kiwoomAppKey: 999,
      kiwoomSecretKey: '   \t\n  ',
      alpacaKeyId: {},
      alpacaSecretKey: ['not-a-string'],
      databentoApiKey: '   ',
      alpacaFeed: 'invalid-feed',
    });

    loaded = await store.loadSecrets();
    assert.equal(loaded.kiwoomAppKey, 'kw-app-1');
    assert.equal(loaded.kiwoomSecretKey, '');
    assert.equal(loaded.alpacaKeyId, 'alp-id-1');
    assert.equal(loaded.alpacaSecretKey, 'alp-sec-1');
    assert.equal(loaded.databentoApiKey, '');
    assert.equal(loaded.alpacaFeed, 'iex');

    const status = await store.getSecretStatus();
    assert.deepEqual(status, {
      kiwoom: false,
      alpaca: true,
      databento: false,
      alpacaFeed: 'iex',
      encryptionAvailable: true,
    });
  });
});

test('createSecretsStore.getSecretStatus never returns secret string properties', async () => {
  await withTempDir('market-desk-path-safety-status-', async (dir) => {
    const store = createSecretsStore({
      userDataDir: dir,
      safeStorage: createMockSafeStorage(true),
    });

    const sampleSecrets = {
      kiwoomAppKey: 'secret-kiwoom-app-value',
      kiwoomSecretKey: 'secret-kiwoom-key-value',
      alpacaKeyId: 'secret-alpaca-id-value',
      alpacaSecretKey: 'secret-alpaca-key-value',
      databentoApiKey: 'secret-databento-key-value',
      alpacaFeed: 'sip',
    };

    const statusFromSave = await store.saveSecretUpdates(sampleSecrets);
    const statusFromGet = await store.getSecretStatus();

    for (const status of [statusFromSave, statusFromGet]) {
      assert.deepEqual(Object.keys(status).sort(), [
        'alpaca',
        'alpacaFeed',
        'databento',
        'encryptionAvailable',
        'kiwoom',
      ]);

      for (const secretKey of SECRET_KEYS) {
        assert.equal(Object.hasOwn(status, secretKey), false);
        assert.equal(status[secretKey], undefined);
      }

      const serialized = JSON.stringify(status);
      for (const secretKey of SECRET_KEYS) {
        assert.equal(serialized.includes(sampleSecrets[secretKey]), false);
      }
      assert.equal(status.kiwoom, true);
      assert.equal(status.alpaca, true);
      assert.equal(status.databento, true);
      assert.equal(status.alpacaFeed, 'sip');
      assert.equal(status.encryptionAvailable, true);
    }
  });
});

test('createWindowStateStore.load validates corrupted fields (x, width, height, maximized)', async () => {
  await withTempDir('market-desk-path-safety-winstate-', async (dir) => {
    const filePath = join(dir, 'window-state.json');
    const primaryOnly = [
      { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    ];

    // Raw JSON with 1e309 parses to Infinity in JS, testing Infinity width handling on load()
    const corruptedJson = `{
  "main": {
    "x": "bad",
    "y": null,
    "width": 1e309,
    "height": -50,
    "maximized": "yes"
  }
}`;
    await writeFile(filePath, corruptedJson, 'utf8');

    const store = createWindowStateStore({
      filePath,
      getDisplays: () => primaryOnly,
    });

    const loaded = await store.load('main', { width: 1200, height: 780 });
    assert.deepEqual(loaded, {
      x: Math.round((1920 - 1200) / 2),
      y: Math.round((1040 - 780) / 2),
      width: 1200,
      height: 780,
    });
    assert.equal('maximized' in loaded, false);

    // Direct clampBoundsToDisplays with corrupted fields also sanitizes safely
    const clampedDirect = clampBoundsToDisplays(
      { x: 'bad', width: Infinity, height: -50, maximized: 'yes' },
      primaryOnly,
    );
    assert.deepEqual(clampedDirect, {
      x: Math.round((1920 - 320) / 2),
      y: Math.round((1040 - 240) / 2),
      width: 320,
      height: 240,
      maximized: true,
    });

    // Invalid height saved into pending queue is also rejected by load()
    store.save('secondary', { x: 'bad', width: Infinity, height: -50, maximized: false, displayId: 99 });
    const secondaryLoaded = await store.load('secondary', { width: 1000, height: 700 });
    assert.deepEqual(secondaryLoaded, {
      x: Math.round((1920 - 1000) / 2),
      y: Math.round((1040 - 700) / 2),
      width: 1000,
      height: 700,
      maximized: false,
      displayId: 1,
    });
  });
});

test('clampBoundsToDisplays handles 3-monitor setup (left negative x, top negative y, primary center)', () => {
  const threeDisplays = [
    // Primary center
    { id: 'primary', workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    // Left monitor (negative X)
    { id: 'left', workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
    // Top monitor (negative Y)
    { id: 'top', workArea: { x: 0, y: -1080, width: 1920, height: 1040 } },
  ];

  // 1. Left negative-X monitor: partial off-left edge snaps cleanly inside left workArea
  assert.deepEqual(
    clampBoundsToDisplays(
      { x: -2100, y: 120, width: 1000, height: 700, displayId: 'left' },
      threeDisplays,
    ),
    { x: -1920, y: 120, width: 1000, height: 700, displayId: 'left' },
  );

  // 2. Top negative-Y monitor: partial off-top edge snaps cleanly inside top workArea
  assert.deepEqual(
    clampBoundsToDisplays(
      { x: 1400, y: -1200, width: 800, height: 600, displayId: 'top' },
      threeDisplays,
    ),
    { x: 1120, y: -1080, width: 800, height: 600, displayId: 'top' },
  );

  // 3. Primary center monitor: partial off-bottom-right snaps inside primary workArea
  assert.deepEqual(
    clampBoundsToDisplays(
      { x: 1500, y: 700, width: 900, height: 600, displayId: 'primary' },
      threeDisplays,
    ),
    { x: 1020, y: 440, width: 900, height: 600, displayId: 'primary' },
  );

  // 4. Completely off-screen bounds fall back to centering on primary display
  assert.deepEqual(
    clampBoundsToDisplays(
      { x: -5000, y: -5000, width: 1280, height: 800, displayId: 'left' },
      threeDisplays,
    ),
    {
      x: Math.round((1920 - 1280) / 2),
      y: Math.round((1040 - 800) / 2),
      width: 1280,
      height: 800,
      displayId: 'primary',
    },
  );

  // 5. Disconnected displays (empty array) returns sanitized fallback without throwing
  assert.deepEqual(
    clampBoundsToDisplays({ x: -400, y: -200, width: 100, height: 100 }, []),
    { x: -400, y: -200, width: 320, height: 240 },
  );
});
