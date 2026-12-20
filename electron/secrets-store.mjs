import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export const DEFAULT_SETTINGS = Object.freeze({
  closeToTray: true,
  desktopNotifications: true,
  autoStart: false,
  alpacaFeed: 'iex',
});

export const SECRET_KEYS = Object.freeze([
  'kiwoomAppKey',
  'kiwoomSecretKey',
  'alpacaKeyId',
  'alpacaSecretKey',
  'databentoApiKey',
]);

const BOOLEAN_SETTING_KEYS = ['closeToTray', 'desktopNotifications', 'autoStart'];

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    closeToTray: typeof source.closeToTray === 'boolean' ? source.closeToTray : DEFAULT_SETTINGS.closeToTray,
    desktopNotifications:
      typeof source.desktopNotifications === 'boolean'
        ? source.desktopNotifications
        : DEFAULT_SETTINGS.desktopNotifications,
    autoStart: typeof source.autoStart === 'boolean' ? source.autoStart : DEFAULT_SETTINGS.autoStart,
    alpacaFeed: source.alpacaFeed === 'sip' ? 'sip' : 'iex',
  };
}

async function writeAtomic(targetPath, data) {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${basename(targetPath)}-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(tmpPath, data, { mode: 0o600 });
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Create a local store for desktop settings (`settings.json`) and
 * Electron safeStorage-encrypted API keys (`secrets.enc`).
 */
export function createSecretsStore({ userDataDir, safeStorage } = {}) {
  function getPaths() {
    if (!userDataDir || typeof userDataDir !== 'string') {
      throw new Error('userDataDir가 필요합니다.');
    }
    return {
      settingsPath: join(userDataDir, 'settings.json'),
      secretsPath: join(userDataDir, 'secrets.enc'),
    };
  }

  let writeQueue = Promise.resolve();
  function enqueueWrite(task) {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => {});
    return next;
  }

  function isEncryptionAvailable() {
    return Boolean(safeStorage?.isEncryptionAvailable?.());
  }

  async function readSettingsRaw() {
    const { settingsPath } = getPaths();
    try {
      const text = await readFile(settingsPath, 'utf8');
      return normalizeSettings(JSON.parse(text));
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async function writeSettingsPatch(patch) {
    const { settingsPath } = getPaths();
    const current = await readSettingsRaw();
    const updates = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const next = { ...current };

    for (const key of BOOLEAN_SETTING_KEYS) {
      if (typeof updates[key] === 'boolean') {
        next[key] = updates[key];
      }
    }
    if (updates.alpacaFeed !== undefined) {
      next.alpacaFeed = updates.alpacaFeed === 'sip' ? 'sip' : 'iex';
    }

    await writeAtomic(settingsPath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  async function readSecretsInternal() {
    const { secretsPath } = getPaths();
    const settings = await readSettingsRaw();
    const empty = {
      kiwoomAppKey: '',
      kiwoomSecretKey: '',
      alpacaKeyId: '',
      alpacaSecretKey: '',
      databentoApiKey: '',
      alpacaFeed: settings.alpacaFeed,
    };

    let buf;
    try {
      buf = await readFile(secretsPath);
    } catch (error) {
      if (error?.code === 'ENOENT') return empty;
      throw error;
    }

    if (!buf || buf.length === 0 || !isEncryptionAvailable()) {
      return empty;
    }

    let parsed;
    try {
      const decrypted = safeStorage.decryptString(buf);
      parsed = JSON.parse(decrypted);
    } catch {
      return empty;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return empty;
    }
    const result = { ...empty };
    for (const key of SECRET_KEYS) {
      if (typeof parsed[key] === 'string') {
        result[key] = parsed[key].trim();
      }
    }
    return result;
  }

  async function getSecretStatusInternal() {
    const secrets = await readSecretsInternal();
    return {
      kiwoom: Boolean(secrets.kiwoomAppKey && secrets.kiwoomSecretKey),
      alpaca: Boolean(secrets.alpacaKeyId && secrets.alpacaSecretKey),
      databento: Boolean(secrets.databentoApiKey),
      alpacaFeed: secrets.alpacaFeed,
      encryptionAvailable: isEncryptionAvailable(),
    };
  }

  return {
    async loadSettings() {
      return readSettingsRaw();
    },

    async saveSettings(patch) {
      return enqueueWrite(() => writeSettingsPatch(patch));
    },

    async loadSecrets() {
      return readSecretsInternal();
    },

    async saveSecretUpdates(patch) {
      return enqueueWrite(async () => {
        if (!isEncryptionAvailable()) {
          throw new Error('이 PC에서 safeStorage 암호화를 사용할 수 없어 API 키를 저장할 수 없습니다.');
        }

        const { secretsPath } = getPaths();
        const updates = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
        const current = await readSecretsInternal();

        const merged = {};
        for (const key of SECRET_KEYS) {
          if (current[key]) {
            merged[key] = current[key];
          }
          const incoming = updates[key];
          if (incoming === undefined) continue;
          if (incoming === null) {
            delete merged[key];
            continue;
          }
          if (typeof incoming === 'string') {
            const trimmed = incoming.trim();
            if (trimmed === '') {
              delete merged[key];
            } else {
              merged[key] = trimmed;
            }
          }
        }

        const encrypted = safeStorage.encryptString(JSON.stringify(merged));
        await writeAtomic(secretsPath, encrypted);

        if (updates.alpacaFeed !== undefined) {
          await writeSettingsPatch({ alpacaFeed: updates.alpacaFeed });
        }

        return getSecretStatusInternal();
      });
    },

    async getSecretStatus() {
      return getSecretStatusInternal();
    },
  };
}
