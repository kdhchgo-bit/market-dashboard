import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BG_RGBA = [0x11, 0x15, 0x1c, 0xff];
const GOLD_RGBA = [0xf7, 0xbf, 0x69, 0xff];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const payload = Buffer.concat([typeBytes, data]);
  const lengthBuf = Buffer.allocUnsafe(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(payload), 0);
  return Buffer.concat([lengthBuf, payload, crcBuf]);
}

/**
 * Create an RGBA PNG tray icon buffer with `#11151c` background and `#f7bf69` `▟` emblem.
 * @param {number} [size=16]
 * @returns {Buffer}
 */
export function createTrayIconPng(size = 16) {
  const dim = Math.max(1, Math.floor(Number(size) || 16));
  const stride = 1 + dim * 4;
  const raw = Buffer.alloc(dim * stride);
  const pad = dim >= 4 ? Math.max(1, Math.floor(dim * 0.1875)) : 0;
  const mid = Math.floor(dim / 2);

  for (let y = 0; y < dim; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    for (let x = 0; x < dim; x += 1) {
      const inBounds = x >= pad && x < dim - pad && y >= pad && y < dim - pad;
      const inEmptyTopLeft = x < mid && y < mid;
      const [r, g, b, a] = inBounds && !inEmptyTopLeft ? GOLD_RGBA : BG_RGBA;
      const offset = rowStart + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(dim, 0);
  ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const SECRET_KEYS = [
  'kiwoomAppKey',
  'kiwoomSecretKey',
  'alpacaKeyId',
  'alpacaSecretKey',
  'databentoApiKey',
  'APCA-API-SECRET-KEY',
  'APCA-API-KEY-ID',
  'KIWOOM_APP_KEY',
  'KIWOOM_SECRET_KEY',
  'ALPACA_KEY_ID',
  'ALPACA_SECRET_KEY',
  'DATABENTO_API_KEY',
  'appkey',
  'secretkey',
  'appSecret',
  'apiKey',
  'apiSecret',
  'accessToken',
  'refreshToken',
  'client_secret',
  'clientSecret',
  'secret_key',
  'api_key',
  'api-key',
  'x-api-key',
  'X-MBX-APIKEY',
  'app_key',
  'access_token',
  'refresh_token',
  'secret',
  'token',
  'password',
].join('|');

const QUOTED_SECRET_RE = new RegExp(`(["']?)\\b(${SECRET_KEYS})\\1(\\s*[:=]\\s*)(["'])([^"']+)\\4`, 'gi');
const UNQUOTED_SECRET_RE = new RegExp(`(["']?)\\b(${SECRET_KEYS})\\1(\\s*[:=]\\s*)([^\\s"',;&}\\]]+)`, 'gi');
const BEARER_RE = /\b(Bearer\s+)([^\s"',;&}\]]+)/gi;
const BASIC_AUTH_RE = /(["']?\bAuthorization["']?\s*[:=]\s*["']?Basic\s+)([^\s"',;&}\]]+)/gi;
const URL_CREDS_RE = /(https?:\/\/[^/\s:@"'#<>]+:)([^@\s/"'#<>]+)(@)/gi;
const QUERY_TOKEN_RE = /([?&](?:t|code)=)([^&\s"'#<>,;}\]]+)/gi;

/**
 * Replace known API key, secret, and Bearer token values with `[REDACTED]`.
 * @param {unknown} text
 * @returns {string}
 */
export function redactSecrets(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(QUOTED_SECRET_RE, '$1$2$1$3$4[REDACTED]$4')
    .replace(UNQUOTED_SECRET_RE, '$1$2$1$3[REDACTED]')
    .replace(BASIC_AUTH_RE, '$1[REDACTED]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(URL_CREDS_RE, '$1[REDACTED]$3')
    .replace(QUERY_TOKEN_RE, '$1[REDACTED]');
}

/**
 * Create an in-memory ring-buffer logger with JSONL persistence and single-backup rotation.
 */
export function createRotatingLogger({
  logDir,
  fileName = 'market-desk.log',
  maxBytes = 2 * 1024 * 1024,
  maxEntries = 500,
  onEntry,
} = {}) {
  const entries = [];
  const cap = Number.isFinite(Number(maxEntries)) ? Math.max(0, Math.floor(Number(maxEntries))) : 500;
  const byteLimit = Number.isFinite(Number(maxBytes)) ? Math.max(1, Math.floor(Number(maxBytes))) : 2 * 1024 * 1024;
  const filePath = logDir ? join(logDir, fileName) : null;
  const backupPath = filePath ? `${filePath}.1` : null;
  let dirReady = false;
  let currentBytes = null;

  function persistLine(line) {
    if (!filePath || !logDir) return;
    try {
      if (!dirReady) {
        mkdirSync(logDir, { recursive: true });
        dirReady = true;
      }
      if (currentBytes === null) {
        try {
          currentBytes = statSync(filePath).size;
        } catch {
          currentBytes = 0;
        }
      }
      appendFileSync(filePath, line, { encoding: 'utf8', mode: 0o600 });
      currentBytes += Buffer.byteLength(line, 'utf8');
      if (currentBytes >= byteLimit) {
        const size = statSync(filePath).size;
        if (size >= byteLimit) {
          renameSync(filePath, backupPath);
          writeFileSync(filePath, '', { encoding: 'utf8', mode: 0o600 });
          currentBytes = 0;
        } else {
          currentBytes = size;
        }
      }
    } catch {
      // File logging failures must not interrupt engine or UI execution.
    }
  }

  function log(level, scope, message) {
    let rawLevel = level;
    let rawScope = scope;
    let rawMessage = message;
    if (level && typeof level === 'object') {
      rawLevel = level.level;
      rawScope = level.scope;
      rawMessage = level.message;
    }

    const entry = {
      level: String(rawLevel ?? 'info'),
      scope: String(rawScope ?? 'app'),
      message: redactSecrets(rawMessage ?? ''),
      at: Date.now(),
    };

    if (cap > 0) {
      entries.push(entry);
      while (entries.length > cap) entries.shift();
    }

    persistLine(`${JSON.stringify(entry)}\n`);
    if (typeof onEntry === 'function') onEntry(entry);
    return entry;
  }

  function getRecentLogs(limit = 500) {
    const n = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 500;
    if (n === 0) return [];
    return entries.slice(-n).map(item => ({ ...item }));
  }

  function getLogFilePath() {
    return filePath;
  }

  return { log, getRecentLogs, getLogFilePath };
}

/**
 * Manage the system tray icon, context menu, and first-hide notification.
 */
export function createTrayManager({
  Tray,
  Menu,
  nativeImage,
  iconSize = 32,
  tooltip = 'Market Desk',
  onOpen,
  onOpenDataDir,
  onQuit,
  onFirstHide,
} = {}) {
  let hiddenNotified = false;
  let destroyed = false;

  function notifyHiddenOnce() {
    if (hiddenNotified) return false;
    hiddenNotified = true;
    onFirstHide?.();
    return true;
  }

  if (!Tray || !nativeImage) {
    return {
      tray: null,
      notifyHiddenOnce,
      destroy() {
        destroyed = true;
      },
    };
  }

  const image = nativeImage.createFromBuffer(createTrayIconPng(iconSize));
  const tray = new Tray(image);
  tray.setToolTip?.(tooltip);

  if (Menu?.buildFromTemplate && tray.setContextMenu) {
    const menu = Menu.buildFromTemplate([
      { label: 'Market Desk 열기', click: () => onOpen?.() },
      { label: '데이터 폴더 열기', click: () => onOpenDataDir?.() },
      { type: 'separator' },
      { label: '종료', click: () => onQuit?.() },
    ]);
    tray.setContextMenu(menu);
  }

  tray.on?.('click', () => onOpen?.());
  tray.on?.('double-click', () => onOpen?.());

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    tray.destroy?.();
  }

  return { tray, notifyHiddenOnce, destroy };
}

/**
 * Sync Electron login item auto-start settings unless explicitly disabled.
 */
export function syncAutoStart(app, openAtLogin, { disabled = false } = {}) {
  if (disabled) return false;
  const enabled = Boolean(openAtLogin);
  app?.setLoginItemSettings?.({ openAtLogin: enabled });
  if (typeof app?.getLoginItemSettings === 'function') {
    const current = app.getLoginItemSettings();
    if (current && typeof current === 'object' && 'openAtLogin' in current) {
      return Boolean(current.openAtLogin);
    }
    if (typeof current === 'boolean') return current;
  }
  return enabled;
}
