import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretsStore, DEFAULT_SETTINGS, SECRET_KEYS } from '../electron/secrets-store.mjs';

function createAesSafeStorage(initialAvailable = true) {
  let available = initialAvailable;
  const masterKey = randomBytes(32);

  return {
    setAvailable(next) {
      available = Boolean(next);
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plaintext) {
      if (!available) {
        throw new Error('safeStorage unavailable');
      }
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([Buffer.from('ENC1'), iv, tag, ciphertext]);
    },
    decryptString(buf) {
      if (!available) {
        throw new Error('safeStorage unavailable');
      }
      if (!Buffer.isBuffer(buf) || buf.length < 4 + 12 + 16 || buf.subarray(0, 4).toString('utf8') !== 'ENC1') {
        throw new Error('corrupt ciphertext header');
      }
      const iv = buf.subarray(4, 16);
      const tag = buf.subarray(16, 32);
      const ciphertext = buf.subarray(32);
      const decipher = createDecipheriv('aes-256-gcm', masterKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    },
  };
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'market-desk-secrets-crypto-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function assertEmptyCredentials(loaded, expectedFeed = DEFAULT_SETTINGS.alpacaFeed) {
  for (const key of SECRET_KEYS) {
    assert.equal(loaded[key], '', `expected ${key} to be empty string`);
  }
  assert.equal(loaded.alpacaFeed, expectedFeed);
}

test('corrupt secrets.enc (truncated, invalid JSON, non-object JSON, empty, random bytes) recovers cleanly without throwing', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createAesSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const secretsPath = join(dir, 'secrets.enc');

    // Seed valid encrypted file first so we can produce a realistic truncated buffer
    await store.saveSecretUpdates({
      kiwoomAppKey: 'KW_SEED',
      kiwoomSecretKey: 'KW_SEED_SEC',
      databentoApiKey: 'DB_SEED',
    });
    const validBuf = await readFile(secretsPath);

    const corruptPayloads = [
      { name: 'empty buffer', data: Buffer.alloc(0) },
      { name: 'truncated ciphertext', data: validBuf.subarray(0, Math.floor(validBuf.length / 2)) },
      { name: 'random bytes', data: randomBytes(96) },
      { name: 'encrypted invalid JSON', data: safeStorage.encryptString('{"kiwoomAppKey": ') },
      { name: 'encrypted JSON array', data: safeStorage.encryptString('["KW_SEED"]') },
      { name: 'encrypted JSON null', data: safeStorage.encryptString('null') },
      { name: 'encrypted JSON string', data: safeStorage.encryptString('"plain-string"') },
    ];

    for (const { name, data } of corruptPayloads) {
      await writeFile(secretsPath, data);
      const loaded = await store.loadSecrets();
      assertEmptyCredentials(loaded);

      const status = await store.getSecretStatus();
      assert.deepEqual(status, {
        kiwoom: false,
        alpaca: false,
        databento: false,
        alpacaFeed: 'iex',
        encryptionAvailable: true,
      }, `status mismatch for ${name}`);
    }

    // Store recovers on subsequent write after corruption
    const recoveredStatus = await store.saveSecretUpdates({ databentoApiKey: 'DB_RECOVERED' });
    assert.equal(recoveredStatus.databento, true);
    const reloaded = await store.loadSecrets();
    assert.equal(reloaded.databentoApiKey, 'DB_RECOVERED');
    assert.equal(reloaded.kiwoomAppKey, '');
  });
});

test('atomic writes leave zero .tmp files across normal, concurrent, and failed writes', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createAesSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });

    await store.saveSettings({ closeToTray: false, alpacaFeed: 'sip' });
    await store.saveSecretUpdates({ kiwoomAppKey: 'KW1', kiwoomSecretKey: 'KS1' });

    // Concurrent queued writes
    await Promise.all([
      store.saveSecretUpdates({ alpacaKeyId: 'AK1', alpacaSecretKey: 'AS1' }),
      store.saveSettings({ autoStart: true }),
      store.saveSecretUpdates({ databentoApiKey: 'DB1' }),
    ]);

    let entries = await readdir(dir);
    assert.deepEqual(entries.filter((name) => name.includes('.tmp')), []);

    // Force writeAtomic rename failure by placing a directory at secrets.enc in a fresh userDataDir
    await withTempDir(async (failDir) => {
      const secretsDirConflict = join(failDir, 'secrets.enc');
      await mkdir(secretsDirConflict);
      const failingStore = createSecretsStore({ userDataDir: failDir, safeStorage });

      await assert.rejects(() => failingStore.saveSecretUpdates({ databentoApiKey: 'FAIL_KEY' }));
      const failEntries = await readdir(failDir);
      assert.deepEqual(failEntries.filter((name) => name.includes('.tmp')), []);
    });

    entries = await readdir(dir);
    assert.deepEqual(entries.filter((name) => name.includes('.tmp')), []);
  });
});

test('safeStorage unavailable fallback behavior and getSecretStatus plaintext masking', async () => {
  await withTempDir(async (dir) => {
    const secrets = {
      kiwoomAppKey: 'SECRET_KW_APP_VALUE',
      kiwoomSecretKey: 'SECRET_KW_SEC_VALUE',
      alpacaKeyId: 'SECRET_ALP_ID_VALUE',
      alpacaSecretKey: 'SECRET_ALP_SEC_VALUE',
      databentoApiKey: 'SECRET_DB_VALUE',
      alpacaFeed: 'sip',
    };

    const safeStorage = createAesSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const statusWhileAvailable = await store.saveSecretUpdates(secrets);

    // getSecretStatus exposes only booleans and alpacaFeed; never plaintext secrets
    assert.deepEqual(statusWhileAvailable, {
      kiwoom: true,
      alpaca: true,
      databento: true,
      alpacaFeed: 'sip',
      encryptionAvailable: true,
    });
    const serializedStatus = JSON.stringify(statusWhileAvailable);
    for (const key of SECRET_KEYS) {
      assert.equal(serializedStatus.includes(secrets[key]), false);
    }

    // Encrypted file on disk must not contain plaintext
    const diskBytes = await readFile(join(dir, 'secrets.enc'), 'utf8');
    for (const key of SECRET_KEYS) {
      assert.equal(diskBytes.includes(secrets[key]), false);
    }

    // Flip safeStorage to unavailable
    safeStorage.setAvailable(false);

    const loadedWhenUnavailable = await store.loadSecrets();
    assertEmptyCredentials(loadedWhenUnavailable, 'sip');

    const statusWhenUnavailable = await store.getSecretStatus();
    assert.deepEqual(statusWhenUnavailable, {
      kiwoom: false,
      alpaca: false,
      databento: false,
      alpacaFeed: 'sip',
      encryptionAvailable: false,
    });

    await assert.rejects(
      () => store.saveSecretUpdates({ databentoApiKey: 'SHOULD_NOT_WRITE' }),
      /safeStorage/,
    );
    const diskAfterReject = await readFile(join(dir, 'secrets.enc'), 'utf8');
    assert.equal(diskAfterReject.includes('SHOULD_NOT_WRITE'), false);

    // Settings still remain readable/writable when safeStorage is missing completely
    const noSafeStorageStore = createSecretsStore({ userDataDir: dir });
    const settingsAfter = await noSafeStorageStore.saveSettings({ desktopNotifications: false });
    assert.equal(settingsAfter.desktopNotifications, false);
    assert.equal((await noSafeStorageStore.getSecretStatus()).encryptionAvailable, false);
    assertEmptyCredentials(await noSafeStorageStore.loadSecrets(), 'sip');
  });
});

test('set, update, and delete individual provider keys preserve sibling providers', async () => {
  await withTempDir(async (dir) => {
    const safeStorage = createAesSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });

    // 1. Set all providers
    await store.saveSecretUpdates({
      kiwoomAppKey: 'KW_APP_1',
      kiwoomSecretKey: 'KW_SEC_1',
      alpacaKeyId: 'ALP_ID_1',
      alpacaSecretKey: 'ALP_SEC_1',
      databentoApiKey: 'DB_KEY_1',
      alpacaFeed: 'sip',
    });

    // 2. Update single key (with whitespace) + non-string/undefined ignored; siblings stay intact
    await store.saveSecretUpdates({
      kiwoomAppKey: '  KW_APP_2  ',
      kiwoomSecretKey: undefined,
      alpacaKeyId: 12345,
    });

    let loaded = await store.loadSecrets();
    assert.deepEqual(loaded, {
      kiwoomAppKey: 'KW_APP_2',
      kiwoomSecretKey: 'KW_SEC_1',
      alpacaKeyId: 'ALP_ID_1',
      alpacaSecretKey: 'ALP_SEC_1',
      databentoApiKey: 'DB_KEY_1',
      alpacaFeed: 'sip',
    });

    // 3. Delete databento via null and kiwoomSecretKey via whitespace; alpaca and kiwoomAppKey preserved
    const statusAfterDelete = await store.saveSecretUpdates({
      kiwoomSecretKey: '   ',
      databentoApiKey: null,
    });
    assert.deepEqual(statusAfterDelete, {
      kiwoom: false,
      alpaca: true,
      databento: false,
      alpacaFeed: 'sip',
      encryptionAvailable: true,
    });

    loaded = await store.loadSecrets();
    assert.deepEqual(loaded, {
      kiwoomAppKey: 'KW_APP_2',
      kiwoomSecretKey: '',
      alpacaKeyId: 'ALP_ID_1',
      alpacaSecretKey: 'ALP_SEC_1',
      databentoApiKey: '',
      alpacaFeed: 'sip',
    });

    // 4. Delete alpacaKeyId via empty string; alpacaSecretKey and kiwoomAppKey preserved
    const statusFinal = await store.saveSecretUpdates({
      alpacaKeyId: '',
    });
    assert.deepEqual(statusFinal, {
      kiwoom: false,
      alpaca: false,
      databento: false,
      alpacaFeed: 'sip',
      encryptionAvailable: true,
    });

    loaded = await store.loadSecrets();
    assert.deepEqual(loaded, {
      kiwoomAppKey: 'KW_APP_2',
      kiwoomSecretKey: '',
      alpacaKeyId: '',
      alpacaSecretKey: 'ALP_SEC_1',
      databentoApiKey: '',
      alpacaFeed: 'sip',
    });
  });
});
