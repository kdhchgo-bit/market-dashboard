import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createFootprintProcessor, createHeatmapProcessor } from './orderflow.mjs';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TICK_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/;
const DATE_DIR_RE = /^(\d{4}-\d{2}-\d{2})$/;
const HOURLY_FILE_RE = /^(\d{2})\.(depth|trade)\.jsonl(\.gz)?$/;
const SYNC_CHUNK_THRESHOLD_BYTES = 128 * 1024 * 1024;
const STREAM_YIELD_BUDGET_MS = 8;

export const DEFAULT_WATCHLIST = Object.freeze([
  { market: 'crypto', symbol: 'BTCUSDT' },
  { market: 'crypto', symbol: 'ETHUSDT' },
  { market: 'crypto', symbol: 'SOLUSDT' },
]);

export const DEFAULT_KEEP_DAYS = 14;
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024;
export const DEFAULT_MAX_STREAM_STATE = 512;

function cloneWatchlist(list) {
  return list.map(item => ({ market: item.market, symbol: item.symbol }));
}

function normalizeWatchlist(raw) {
  const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.watchlist) ? raw.watchlist : null);
  if (!arr) return null;
  const valid = [];
  for (const item of arr) {
    if (item && typeof item.market === 'string' && item.market.trim()
        && typeof item.symbol === 'string' && item.symbol.trim()) {
      valid.push({ market: item.market.trim(), symbol: item.symbol.trim() });
    }
  }
  return valid;
}

/**
 * Load watchlist from a JSON config file, falling back to DEFAULT_WATCHLIST on any error.
 */
export function loadWatchlist(configFile) {
  if (!configFile) return cloneWatchlist(DEFAULT_WATCHLIST);
  try {
    const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const normalized = normalizeWatchlist(raw);
    return normalized ? normalized : cloneWatchlist(DEFAULT_WATCHLIST);
  } catch {
    return cloneWatchlist(DEFAULT_WATCHLIST);
  }
}

function safeSegment(value) {
  const cleaned = String(value ?? '').replace(/[\x00-\x1f\x7f]/g, '').replace(/[\\/:*?"<>|]/g, '_').trim();
  if (!cleaned || /^\.+$/.test(cleaned) || cleaned.includes('..')) return '_invalid_';
  return cleaned;
}

function toUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function toUtcHour(ms) {
  return new Date(ms).toISOString().slice(11, 13);
}

function toUtcDateHour(ms) {
  const iso = new Date(ms).toISOString();
  return { date: iso.slice(0, 10), hour: iso.slice(11, 13), dateHour: `${iso.slice(0, 10)}T${iso.slice(11, 13)}` };
}

function toTimestampMs(value, fallbackMs) {
  if (value == null) return fallbackMs;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : fallbackMs;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : fallbackMs;
}

function resolveRecordTime(record, fallbackMs) {
  if (record?.t != null) return toTimestampMs(record.t, fallbackMs);
  if (record?.time != null) {
    const num = Number(record.time);
    if (Number.isFinite(num)) return num < 1e12 ? num * 1000 : num;
  }
  return fallbackMs;
}

function normalizeTradeSide(side) {
  if (side === 'buy') return 'ask';
  if (side === 'sell') return 'bid';
  return side ?? undefined;
}

function fastExtractTimestamp(line) {
  const idx = line.indexOf('"t":');
  if (idx === -1) return NaN;
  let pos = idx + 4;
  while (pos < line.length && (line.charCodeAt(pos) === 32 || line.charCodeAt(pos) === 9)) pos += 1;
  let end = pos;
  while (end < line.length) {
    const ch = line.charCodeAt(end);
    if ((ch >= 48 && ch <= 57) || ch === 46 || ch === 45 || ch === 101 || ch === 69 || ch === 43) {
      end += 1;
    } else {
      break;
    }
  }
  if (end === pos) return NaN;
  return Number(line.slice(pos, end));
}

function fastExtractType(line) {
  const idx = line.indexOf('"type":"');
  if (idx === -1) return null;
  const start = idx + 8;
  const end = line.indexOf('"', start);
  if (end === -1 || end - start > 16) return null;
  return line.slice(start, end);
}

function yieldToEventLoop() {
  return new Promise(resolve => setImmediate(resolve));
}

function gunzipBestEffort(buf, onError = null) {
  try {
    return zlib.gunzipSync(buf).toString('utf8');
  } catch (err) {
    if (typeof onError === 'function') onError(err);
    // Recover valid prefix if the gzip stream was truncated at the tail on crash.
    const gunzip = zlib.createGunzip();
    if (typeof gunzip._processChunk !== 'function') return '';
    const chunks = [];
    const step = 1024;
    for (let i = 0; i < buf.length; i += step) {
      const slice = buf.subarray(i, i + step);
      try {
        const out = gunzip._processChunk(slice, zlib.constants.Z_SYNC_FLUSH);
        if (out?.length) chunks.push(out);
      } catch {
        break;
      }
    }
    try { gunzip.close(); } catch {}
    return Buffer.concat(chunks).toString('utf8');
  }
}

function fsyncDirBestEffort(dirPath) {
  let dirFd = null;
  try {
    dirFd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Directory fsync is unsupported on Windows and some filesystems.
  } finally {
    if (dirFd !== null) {
      try { fs.closeSync(dirFd); } catch {}
    }
  }
}

function writeFileFsyncRenameSync(tmpPath, destPath, data) {
  const fd = fs.openSync(tmpPath, 'w');
  try {
    let offset = 0;
    while (offset < data.length) {
      offset += fs.writeSync(fd, data, offset, data.length - offset);
    }
    if (typeof fs.fdatasyncSync === 'function') {
      fs.fdatasyncSync(fd);
    } else {
      fs.fsyncSync(fd);
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, destPath);
  fsyncDirBestEffort(path.dirname(destPath));
}

function canonicalLineKey(line) {
  try {
    return JSON.stringify(JSON.parse(line));
  } catch {
    return line;
  }
}

function forEachLineSync(filePath, isGz, onLine, onError) {
  try {
    const stat = fs.statSync(filePath);
    if (!isGz && stat.size >= SYNC_CHUNK_THRESHOLD_BYTES) {
      const fd = fs.openSync(filePath, 'r');
      const chunkBuf = Buffer.allocUnsafe(1024 * 1024);
      let carry = '';
      try {
        let bytesRead;
        while ((bytesRead = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, null)) > 0) {
          const text = carry + chunkBuf.toString('utf8', 0, bytesRead);
          let start = 0;
          let nl = text.indexOf('\n', start);
          while (nl !== -1) {
            const line = text.slice(start, nl).trim();
            if (line) onLine(line);
            start = nl + 1;
            nl = text.indexOf('\n', start);
          }
          carry = text.slice(start);
        }
        const tail = carry.trim();
        if (tail) onLine(tail);
      } finally {
        fs.closeSync(fd);
      }
      return;
    }

    const text = isGz
      ? gunzipBestEffort(fs.readFileSync(filePath), onError)
      : fs.readFileSync(filePath, 'utf8');
    if (!text) return;
    let start = 0;
    let nl = text.indexOf('\n', start);
    while (nl !== -1) {
      const line = text.slice(start, nl).trim();
      if (line) onLine(line);
      start = nl + 1;
      nl = text.indexOf('\n', start);
    }
    const tail = text.slice(start).trim();
    if (tail) onLine(tail);
  } catch (err) {
    if (typeof onError === 'function') onError(err);
  }
}

async function forEachLineAsync(filePath, isGz, onLine, { signal, deadlineMs, onError } = {}) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (err) {
    if (typeof onError === 'function') onError(err);
    return { aborted: false, timedOut: false, hadError: true };
  }
  if (stat.size === 0) {
    return { aborted: false, timedOut: false, hadError: false };
  }

  let aborted = false;
  let timedOut = false;
  let hadError = false;
  let yieldedBytes = 0;
  let lastYieldAt = Date.now();
  let carry = '';

  const rs = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  const stream = isGz ? rs.pipe(zlib.createGunzip({ chunkSize: 64 * 1024 })) : rs;

  const cleanupStreams = () => {
    try { rs.destroy(); } catch {}
    if (stream !== rs) {
      try { stream.destroy(); } catch {}
    }
  };

  if (isGz) {
    rs.on('error', err => {
      hadError = true;
      if (typeof onError === 'function') onError(err);
    });
  }

  try {
    for await (const chunk of stream) {
      if (signal?.aborted) {
        aborted = true;
        cleanupStreams();
        break;
      }
      if (deadlineMs != null && Date.now() >= deadlineMs) {
        timedOut = true;
        cleanupStreams();
        break;
      }
      yieldedBytes += chunk.length;
      const text = carry + chunk.toString('utf8');
      let start = 0;
      let nl = text.indexOf('\n', start);
      while (nl !== -1) {
        const line = text.slice(start, nl).trim();
        if (line) {
          const cont = onLine(line);
          if (cont === false) {
            aborted = Boolean(signal?.aborted);
            cleanupStreams();
            return { aborted, timedOut, hadError };
          }
        }
        start = nl + 1;
        if (Date.now() - lastYieldAt >= STREAM_YIELD_BUDGET_MS) {
          await yieldToEventLoop();
          lastYieldAt = Date.now();
          if (signal?.aborted) {
            aborted = true;
            cleanupStreams();
            return { aborted, timedOut, hadError };
          }
          if (deadlineMs != null && Date.now() >= deadlineMs) {
            timedOut = true;
            cleanupStreams();
            return { aborted, timedOut, hadError };
          }
        }
        nl = text.indexOf('\n', start);
      }
      carry = text.slice(start);
      if (Date.now() - lastYieldAt >= STREAM_YIELD_BUDGET_MS) {
        await yieldToEventLoop();
        lastYieldAt = Date.now();
      }
    }
    if (!aborted && !timedOut) {
      const tail = carry.trim();
      if (tail) onLine(tail);
    }
  } catch (err) {
    if (signal?.aborted) {
      aborted = true;
    } else {
      hadError = true;
      if (typeof onError === 'function') onError(err);
    }
  } finally {
    cleanupStreams();
  }

  if (isGz && stat.size > 0 && yieldedBytes === 0 && !aborted && !timedOut && !hadError) {
    hadError = true;
    if (typeof onError === 'function') {
      onError(new Error(`Empty or unreadable gzip stream: ${path.basename(filePath)}`));
    }
  }

  return { aborted, timedOut, hadError };
}

function listSymbolTickFiles(symbolDir, market, symbol) {
  const files = [];
  if (!fs.existsSync(symbolDir)) return files;
  let entries;
  try {
    entries = fs.readdirSync(symbolDir, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    if (entry.isFile()) {
      const match = TICK_FILE_RE.exec(entry.name);
      if (!match) continue;
      const filePath = path.join(symbolDir, entry.name);
      try {
        const stat = fs.statSync(filePath);
        files.push({
          market,
          symbol,
          date: match[1],
          hour: null,
          streamType: null,
          groupKey: match[1],
          isGz: Boolean(match[2]),
          filePath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // Ignore files removed concurrently.
      }
    } else if (entry.isDirectory()) {
      const dirMatch = DATE_DIR_RE.exec(entry.name);
      if (!dirMatch) continue;
      const date = dirMatch[1];
      const dateDir = path.join(symbolDir, entry.name);
      let subEntries;
      try {
        subEntries = fs.readdirSync(dateDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        if (!sub.isFile()) continue;
        const hMatch = HOURLY_FILE_RE.exec(sub.name);
        if (!hMatch) continue;
        const hour = hMatch[1];
        const streamType = hMatch[2];
        const filePath = path.join(dateDir, sub.name);
        try {
          const stat = fs.statSync(filePath);
          files.push({
            market,
            symbol,
            date,
            hour,
            streamType,
            groupKey: `${date}/${hour}.${streamType}`,
            isGz: Boolean(hMatch[3]),
            filePath,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        } catch {
          // Ignore files removed concurrently.
        }
      }
    }
  }
  return files;
}

function listTickFiles(ticksRoot) {
  const files = [];
  if (!fs.existsSync(ticksRoot)) return files;
  let markets;
  try {
    markets = fs.readdirSync(ticksRoot, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const mEntry of markets) {
    if (!mEntry.isDirectory()) continue;
    const marketDir = path.join(ticksRoot, mEntry.name);
    let symbols;
    try {
      symbols = fs.readdirSync(marketDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sEntry of symbols) {
      if (!sEntry.isDirectory()) continue;
      const symbolDir = path.join(marketDir, sEntry.name);
      files.push(...listSymbolTickFiles(symbolDir, mEntry.name, sEntry.name));
    }
  }
  return files;
}

function columnRecordToBook(rec) {
  const bids = [];
  const asks = [];
  const bucket = Number(rec.bucket);
  const kb = Number(rec.kb);
  const mid = Number(rec.mid);
  const vals = rec.v;
  if (bucket > 0 && Number.isFinite(kb) && Number.isFinite(mid) && mid > 0 && vals && vals.length > 0) {
    for (let i = 0; i < vals.length; i++) {
      const q = Number(vals[i]);
      if (!(q > 0)) continue;
      const p = Number(((kb + i) * bucket).toPrecision(12));
      if (p <= mid) bids.push([p, q]);
      else asks.push([p, q]);
    }
  }
  if (rec.far && Number(rec.far.step) > 0) {
    const step = Number(rec.far.step);
    if (Array.isArray(rec.far.bids)) {
      for (const [k, q] of rec.far.bids) {
        if (q > 0) bids.push([Number((Number(k) * step).toPrecision(12)), Number(q)]);
      }
    }
    if (Array.isArray(rec.far.asks)) {
      for (const [k, q] of rec.far.asks) {
        if (q > 0) asks.push([Number((Number(k) * step).toPrecision(12)), Number(q)]);
      }
    }
  }
  bids.sort((a, b) => b[0] - a[0]);
  asks.sort((a, b) => a[0] - b[0]);
  return { bids, asks };
}

/**
 * Create a P2 tick-level trade and orderbook-depth recorder/replayer.
 */
export function createTickRecorder(options = {}) {
  const dataDirectory = path.resolve(options.dataDirectory ?? path.join(process.cwd(), 'data'));
  const ticksRoot = path.join(dataDirectory, 'ticks');
  const configFile = options.configFile ?? path.join(dataDirectory, 'tick-watch.json');
  let keepDays = Number.isFinite(options.keepDays) && options.keepDays >= 0
    ? options.keepDays
    : DEFAULT_KEEP_DAYS;
  let maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes >= 0
    ? options.maxBytes
    : DEFAULT_MAX_BYTES;
  const onDiskFull = typeof options.onDiskFull === 'function' ? options.onDiskFull : null;
  const maxStreamState = Number.isFinite(options.maxStreamState) && options.maxStreamState > 0
    ? Math.floor(options.maxStreamState)
    : DEFAULT_MAX_STREAM_STATE;
  const storageLayout = options.storageLayout === 'hourly' ? 'hourly' : 'daily';
  const asyncRotate = options.asyncRotate !== undefined
    ? Boolean(options.asyncRotate)
    : (storageLayout === 'hourly');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const writeFn = typeof options.writeFn === 'function' ? options.writeFn : null;
  const watchlistOnly = options.watchlistOnly === true;

  const watchlist = Array.isArray(options.watchlist)
    ? (normalizeWatchlist(options.watchlist) ?? cloneWatchlist(DEFAULT_WATCHLIST))
    : loadWatchlist(configFile);
  const watchSet = new Set(watchlist.map(w => `${w.market}\0${w.symbol}`));

  let enabled = options.enabled !== false;
  let closed = false;
  let lastError = null;
  const counts = {
    trades: 0,
    depths: 0,
    rotations: 0,
    errors: 0,
    skipped: 0,
    prunedFiles: 0,
    prunedBytes: 0,
    pruneSkipped: 0,
  };
  const streamState = new Map();
  const pendingRotations = new Set();
  const rotatingPaths = new Set();

  function touchStreamState(key, value) {
    if (streamState.has(key)) {
      streamState.delete(key);
    }
    streamState.set(key, value);
    while (streamState.size > maxStreamState) {
      const oldestKey = streamState.keys().next().value;
      streamState.delete(oldestKey);
    }
  }

  function recordError(op, err) {
    counts.errors += 1;
    lastError = {
      op,
      code: err?.code ?? null,
      message: err?.message ?? String(err),
      time: now(),
    };
  }

  function symbolDirPath(market, symbol) {
    return path.join(ticksRoot, safeSegment(market), safeSegment(symbol));
  }

  function rotateFileSync(prevFilePath) {
    if (!prevFilePath || !fs.existsSync(prevFilePath)) return;
    const gzPath = `${prevFilePath}.gz`;
    const tmpPath = `${gzPath}.tmp`;
    try {
      const raw = fs.readFileSync(prevFilePath);
      let combined = raw;
      if (fs.existsSync(gzPath)) {
        const existingText = gunzipBestEffort(fs.readFileSync(gzPath), err => recordError('rotate', err));
        if (existingText) {
          const existingCounts = new Map();
          for (const rawLine of existingText.split('\n')) {
            const line = rawLine.trim();
            if (!line) continue;
            const key = canonicalLineKey(line);
            existingCounts.set(key, (existingCounts.get(key) ?? 0) + 1);
          }
          const newLines = [];
          for (const rawLine of raw.toString('utf8').split('\n')) {
            const line = rawLine.trim();
            if (!line) continue;
            const key = canonicalLineKey(line);
            const c = existingCounts.get(key) ?? 0;
            if (c > 0) {
              existingCounts.set(key, c - 1);
              continue;
            }
            newLines.push(rawLine);
          }
          const prefix = existingText.endsWith('\n') ? existingText : `${existingText}\n`;
          const suffix = newLines.length ? `${newLines.join('\n')}\n` : '';
          combined = Buffer.from(`${prefix}${suffix}`, 'utf8');
        }
      }
      const gz = zlib.gzipSync(combined);
      writeFileFsyncRenameSync(tmpPath, gzPath, gz);
      fs.unlinkSync(prevFilePath);
      counts.rotations += 1;
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      recordError('rotate', err);
    }
  }

  async function rotateFileAsync(prevFilePath) {
    if (!prevFilePath || rotatingPaths.has(prevFilePath) || !fs.existsSync(prevFilePath)) return;
    rotatingPaths.add(prevFilePath);
    const gzPath = `${prevFilePath}.gz`;
    const tmpPath = `${gzPath}.${process.pid}.${Date.now()}.tmp`;

    try {
      const gzip = zlib.createGzip({ level: zlib.constants.Z_DEFAULT_COMPRESSION, chunkSize: 64 * 1024 });
      const ws = fs.createWriteStream(tmpPath);
      const finished = new Promise((resolve, reject) => {
        ws.once('finish', resolve);
        ws.once('error', reject);
        gzip.once('error', reject);
      });
      gzip.pipe(ws);

      const writeChunk = async str => {
        if (!gzip.write(str, 'utf8')) {
          await new Promise(resolve => gzip.once('drain', resolve));
        }
      };

      const existingCounts = fs.existsSync(gzPath) ? new Map() : null;
      if (existingCounts) {
        const pendingWrites = [];
        await forEachLineAsync(gzPath, true, line => {
          const key = canonicalLineKey(line);
          existingCounts.set(key, (existingCounts.get(key) ?? 0) + 1);
          pendingWrites.push(`${line}\n`);
        }, { onError: err => recordError('rotate', err) });
        let lastYield = Date.now();
        for (const outLine of pendingWrites) {
          await writeChunk(outLine);
          if (Date.now() - lastYield >= STREAM_YIELD_BUDGET_MS) {
            await yieldToEventLoop();
            lastYield = Date.now();
          }
        }
      }

      const newLines = [];
      await forEachLineAsync(prevFilePath, false, line => {
        if (existingCounts) {
          const key = canonicalLineKey(line);
          const c = existingCounts.get(key) ?? 0;
          if (c > 0) {
            existingCounts.set(key, c - 1);
            return;
          }
        }
        newLines.push(`${line}\n`);
      }, { onError: err => recordError('rotate', err) });

      let lastYield = Date.now();
      for (const outLine of newLines) {
        await writeChunk(outLine);
        if (Date.now() - lastYield >= STREAM_YIELD_BUDGET_MS) {
          await yieldToEventLoop();
          lastYield = Date.now();
        }
      }

      gzip.end();
      await finished;

      // Best-effort fsync before atomic rename
      try {
        const fd = await fs.promises.open(tmpPath, 'r+');
        try {
          await fd.datasync();
        } finally {
          await fd.close();
        }
      } catch {}

      await fs.promises.rename(tmpPath, gzPath);
      fsyncDirBestEffort(path.dirname(gzPath));
      if (fs.existsSync(prevFilePath)) {
        await fs.promises.unlink(prevFilePath);
      }
      counts.rotations += 1;
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      recordError('rotate', err);
    } finally {
      rotatingPaths.delete(prevFilePath);
    }
  }

  let writtenBytesSincePrune = 0;

  function maybeAutoPrune(addedBytes = 0) {
    if (closed) return;
    writtenBytesSincePrune += addedBytes;
    const threshold = maxBytes > 0
      ? Math.max(64 * 1024, Math.min(4 * 1024 * 1024, Math.floor(maxBytes / 4)))
      : 4 * 1024 * 1024;
    if (writtenBytesSincePrune >= threshold) {
      writtenBytesSincePrune = 0;
      try { prune(); } catch {}
    }
  }

  function scheduleRotate(prevFilePath) {
    if (!prevFilePath) return;
    if (!asyncRotate) {
      rotateFileSync(prevFilePath);
      return;
    }
    const p = rotateFileAsync(prevFilePath).finally(() => {
      pendingRotations.delete(p);
      if (!closed) {
        try { prune(); } catch {}
      }
    });
    pendingRotations.add(p);
  }

  async function flushRotations() {
    while (pendingRotations.size > 0) {
      await Promise.allSettled([...pendingRotations]);
    }
  }

  function writeRecord(market, symbol, record) {
    if (!enabled || closed) {
      counts.skipped += 1;
      return false;
    }
    if (watchlistOnly && !watchSet.has(`${market}\0${symbol}`)) {
      counts.skipped += 1;
      return false;
    }

    const { date, hour, dateHour } = toUtcDateHour(record.t);
    const streamType = record.type === 'trade' ? 'trade' : 'depth';
    const baseDir = symbolDirPath(market, symbol);
    const dir = storageLayout === 'hourly' ? path.join(baseDir, date) : baseDir;
    const filePath = storageLayout === 'hourly'
      ? path.join(dir, `${hour}.${streamType}.jsonl`)
      : path.join(dir, `${date}.jsonl`);
    const periodKey = storageLayout === 'hourly' ? dateHour : date;
    const stateKey = storageLayout === 'hourly'
      ? `${market}\0${symbol}\0${streamType}`
      : `${market}\0${symbol}`;
    const line = `${JSON.stringify(record)}\n`;

    const prev = streamState.get(stateKey);
    if (prev && periodKey > prev.periodKey) {
      scheduleRotate(prev.filePath);
      touchStreamState(stateKey, { date, hour, periodKey, filePath });
    } else if (!prev) {
      touchStreamState(stateKey, { date, hour, periodKey, filePath });
    } else {
      // Same period or late out-of-order record: keep latest active streamState and refresh LRU.
      touchStreamState(stateKey, prev);
    }

    try {
      if (writeFn) {
        writeFn(filePath, line);
      } else {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(filePath, line, 'utf8');
      }
      maybeAutoPrune(Buffer.byteLength(line, 'utf8'));
      return true;
    } catch (err) {
      const code = String(err?.code ?? '').toUpperCase();
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        try {
          if (onDiskFull) onDiskFull(err, 'tick-recorder');
          else prune();
        } catch {}
        try {
          if (writeFn) {
            writeFn(filePath, line);
          } else {
            fs.mkdirSync(dir, { recursive: true });
            fs.appendFileSync(filePath, line, 'utf8');
          }
          return true;
        } catch (retryErr) {
          recordError('write', retryErr);
          return false;
        }
      }
      recordError('write', err);
      return false;
    }
  }

  function recordTrade(market, symbol, trade = {}) {
    const t = resolveRecordTime(trade, now());
    const px = Number(trade.px ?? trade.price);
    const qty = Number(trade.qty ?? trade.size ?? trade.ltq ?? 0);
    const side = trade.side ?? null;
    const sideSrc = trade.sideSrc === 'inferred' || trade.sideSrc === 'exchange'
      ? trade.sideSrc
      : (side ? 'exchange' : 'inferred');
    const id = trade.id ?? null;

    const ok = writeRecord(market, symbol, {
      type: 'trade',
      t,
      px,
      qty,
      side,
      sideSrc,
      id,
    });
    if (ok) counts.trades += 1;
    return ok;
  }

  function recordDepth(market, symbol, depth = {}) {
    const t = resolveRecordTime(depth, now());
    let record;

    if (depth.kind === 'column' && Number(depth.bucket) > 0 && Number.isFinite(Number(depth.kb)) && depth.v) {
      const vArr = Array.isArray(depth.v) ? depth.v : Array.from(depth.v);
      record = {
        type: 'depth',
        t,
        kind: 'column',
        bucket: Number(depth.bucket),
        kb: Number(depth.kb),
        v: vArr,
        ...(Number.isFinite(Number(depth.mid)) ? { mid: Number(depth.mid) } : {}),
        ...(Number.isFinite(Number(depth.bestBid)) ? { bestBid: Number(depth.bestBid) } : {}),
        ...(Number.isFinite(Number(depth.bestAsk)) ? { bestAsk: Number(depth.bestAsk) } : {}),
      };
      if (depth.far !== undefined) {
        record.far = depth.far;
      }
    } else {
      const kind = depth.kind === 'delta' ? 'delta' : 'snapshot';
      const bids = Array.isArray(depth.bids) ? depth.bids : [];
      const asks = Array.isArray(depth.asks) ? depth.asks : [];
      record = {
        type: 'depth',
        t,
        kind,
        bids,
        asks,
      };
      if (depth.far !== undefined) {
        record.far = depth.far;
      }
    }

    const ok = writeRecord(market, symbol, record);
    if (ok) counts.depths += 1;
    return ok;
  }

  function prune() {
    let deletedFiles = 0;
    let freedBytes = 0;
    const skippedActive = new Set();
    const activePaths = new Set();
    for (const state of streamState.values()) {
      if (state?.filePath) activePaths.add(state.filePath);
    }
    for (const p of rotatingPaths) {
      activePaths.add(p);
    }
    try {
      const files = listTickFiles(ticksRoot);
      const cutoffDate = toUtcDate(now() - keepDays * DAY_MS);
      const kept = [];
      const touchedDirs = new Set();
      let totalBytes = 0;

      for (const file of files) {
        if (file.date < cutoffDate) {
          if (activePaths.has(file.filePath)) {
            skippedActive.add(file.filePath);
            kept.push(file);
            totalBytes += file.size;
            continue;
          }
          try {
            fs.unlinkSync(file.filePath);
            deletedFiles += 1;
            freedBytes += file.size;
            if (file.hour !== null) touchedDirs.add(path.dirname(file.filePath));
          } catch (err) {
            recordError('prune', err);
            kept.push(file);
            totalBytes += file.size;
          }
        } else {
          kept.push(file);
          totalBytes += file.size;
        }
      }

      if (totalBytes > maxBytes) {
        kept.sort((a, b) => {
          if (a.date !== b.date) return a.date < b.date ? -1 : 1;
          const ah = a.hour ?? '';
          const bh = b.hour ?? '';
          if (ah !== bh) return ah < bh ? -1 : 1;
          if (a.isGz !== b.isGz) return a.isGz ? -1 : 1;
          return a.mtimeMs - b.mtimeMs;
        });
        for (const file of kept) {
          if (totalBytes <= maxBytes) break;
          if (activePaths.has(file.filePath)) {
            skippedActive.add(file.filePath);
            continue;
          }
          try {
            fs.unlinkSync(file.filePath);
            totalBytes -= file.size;
            deletedFiles += 1;
            freedBytes += file.size;
            if (file.hour !== null) touchedDirs.add(path.dirname(file.filePath));
          } catch (err) {
            recordError('prune', err);
          }
        }
      }

      for (const d of touchedDirs) {
        try {
          const rem = fs.readdirSync(d);
          if (rem.length === 0) fs.rmdirSync(d);
        } catch {}
      }

      counts.prunedFiles += deletedFiles;
      counts.prunedBytes += freedBytes;
      counts.pruneSkipped += skippedActive.size;
      return { deletedFiles, freedBytes, totalBytes, skippedFiles: skippedActive.size };
    } catch (err) {
      recordError('prune', err);
      counts.prunedFiles += deletedFiles;
      counts.prunedBytes += freedBytes;
      counts.pruneSkipped += skippedActive.size;
      return { deletedFiles, freedBytes, totalBytes: 0, skippedFiles: skippedActive.size };
    }
  }

  function resolveCandidateFiles(market, symbol, fromMs, toMs, typesSet) {
    const dir = symbolDirPath(market, symbol);
    if (!fs.existsSync(dir)) return [];

    const fromDate = Number.isFinite(fromMs) ? toUtcDate(fromMs) : null;
    const toDate = Number.isFinite(toMs) ? toUtcDate(toMs) : null;
    const fromDateHour = Number.isFinite(fromMs) ? toUtcDateHour(fromMs).dateHour : null;
    const toDateHour = Number.isFinite(toMs) ? toUtcDateHour(toMs).dateHour : null;

    let all;
    try {
      all = listSymbolTickFiles(dir, market, symbol);
    } catch (err) {
      recordError('read', err);
      return [];
    }

    const files = [];
    for (const file of all) {
      if (fromDate && file.date < fromDate) continue;
      if (toDate && file.date > toDate) continue;
      if (file.hour !== null) {
        const dh = `${file.date}T${file.hour}`;
        if (fromDateHour && dh < fromDateHour) continue;
        if (toDateHour && dh > toDateHour) continue;
      }
      if (typesSet && file.streamType && !typesSet.has(file.streamType)) continue;
      files.push(file);
    }

    files.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const ah = a.hour ?? '';
      const bh = b.hour ?? '';
      if (ah !== bh) return ah < bh ? -1 : 1;
      const at = a.streamType ?? '';
      const bt = b.streamType ?? '';
      if (at !== bt) return at < bt ? -1 : 1;
      if (a.isGz !== b.isGz) return a.isGz ? -1 : 1;
      return 0;
    });
    return files;
  }

  function readRecords({ market, symbol, from, to, types } = {}) {
    if (!market || !symbol) return [];
    const fromMs = from != null ? toTimestampMs(from, -Infinity) : -Infinity;
    const toMs = to != null ? toTimestampMs(to, Infinity) : Infinity;
    const typesSet = Array.isArray(types) && types.length > 0 ? new Set(types) : null;
    const files = resolveCandidateFiles(market, symbol, fromMs, toMs, typesSet);
    if (!files.length) return [];

    const groupKinds = new Map();
    for (const file of files) {
      const mask = groupKinds.get(file.groupKey) ?? 0;
      groupKinds.set(file.groupKey, mask | (file.isGz ? 1 : 2));
    }

    const records = [];
    let currentGroup = null;
    let gzLineCounts = null;
    for (const file of files) {
      if (file.groupKey !== currentGroup) {
        currentGroup = file.groupKey;
        gzLineCounts = groupKinds.get(currentGroup) === 3 ? new Map() : null;
      }
      forEachLineSync(
        file.filePath,
        file.isGz,
        line => {
          if (typesSet) {
            const fastType = fastExtractType(line);
            if (fastType && !typesSet.has(fastType)) return;
          }
          if (gzLineCounts === null) {
            const fastT = fastExtractTimestamp(line);
            if (Number.isFinite(fastT) && (fastT < fromMs || fastT > toMs)) return;
          }
          try {
            const rec = JSON.parse(line);
            if (!rec || typeof rec !== 'object' || typeof rec.t !== 'number') return;
            if (typesSet && !typesSet.has(rec.type)) return;
            if (gzLineCounts !== null) {
              const key = JSON.stringify(rec);
              if (file.isGz) {
                gzLineCounts.set(key, (gzLineCounts.get(key) ?? 0) + 1);
              } else {
                const c = gzLineCounts.get(key) ?? 0;
                if (c > 0) {
                  gzLineCounts.set(key, c - 1);
                  return;
                }
              }
            }
            if (rec.t < fromMs || rec.t > toMs) return;
            records.push(rec);
          } catch {
            // Skip truncated or malformed JSON lines.
          }
        },
        err => recordError('read', err),
      );
    }

    records.sort((a, b) => a.t - b.t);
    return records;
  }

  /**
   * Streaming async reader that skips out-of-range lines before JSON.parse,
   * yields to the event loop periodically, honors AbortSignal & maxDurationMs,
   * and exposes read errors / partial status explicitly.
   */
  async function streamRecords({
    market,
    symbol,
    from,
    to,
    types,
    signal,
    maxDurationMs,
    newestFirst = false,
    depthSlotMs = 0,
    onRecord,
  } = {}) {
    if (!market || !symbol) {
      return { count: 0, partial: false, partialReason: null, errors: [], aborted: false, truncatedByBudget: false };
    }
    const fromMs = from != null ? toTimestampMs(from, -Infinity) : -Infinity;
    const toMs = to != null ? toTimestampMs(to, Infinity) : Infinity;
    const typesSet = Array.isArray(types) && types.length > 0 ? new Set(types) : null;
    const files = resolveCandidateFiles(market, symbol, fromMs, toMs, typesSet);
    if (!files.length) {
      return { count: 0, partial: false, partialReason: null, errors: [], aborted: false, truncatedByBudget: false };
    }

    const deadlineMs = Number.isFinite(Number(maxDurationMs)) && Number(maxDurationMs) > 0
      ? Date.now() + Number(maxDurationMs)
      : null;

    const groupKinds = new Map();
    for (const file of files) {
      const mask = groupKinds.get(file.groupKey) ?? 0;
      groupKinds.set(file.groupKey, mask | (file.isGz ? 1 : 2));
    }

    const readErrors = [];
    let count = 0;
    let aborted = false;
    let truncatedByBudget = false;
    let currentGroup = null;
    let gzLineCounts = null;
    // 시간 칸(depthSlotMs)마다 반드시 마지막 호가(최대 t)만 남기고, 중간 호가 줄은 JSON.parse 를 생략한다.
    const bestDepthSlotTime = depthSlotMs > 0 ? new Map() : null;

    // 최신 날짜·시간부터. 같은 날짜·시간 안의 파일 순서(gz → plain)는 중복 제거를 위해 유지한다.
    const ordered = newestFirst
      ? [...files].sort((a, b) => {
          const ak = `${a.date}T${a.hour ?? ''}`;
          const bk = `${b.date}T${b.hour ?? ''}`;
          return ak === bk ? 0 : (ak < bk ? 1 : -1);
        })
      : files;

    let stoppedByConsumer = false;
    for (const file of ordered) {
      if (stoppedByConsumer) break;
      if (signal?.aborted) {
        aborted = true;
        break;
      }
      if (deadlineMs != null && Date.now() >= deadlineMs) {
        truncatedByBudget = true;
        break;
      }
      if (file.groupKey !== currentGroup) {
        currentGroup = file.groupKey;
        gzLineCounts = groupKinds.get(currentGroup) === 3 ? new Map() : null;
      }

      const useDeferredDepthSlots = bestDepthSlotTime !== null && gzLineCounts === null;
      const filePendingDepthSlots = useDeferredDepthSlots ? new Map() : null;

      const res = await forEachLineAsync(
        file.filePath,
        file.isGz,
        line => {
          const fastType = fastExtractType(line);
          if (typesSet && fastType && !typesSet.has(fastType)) return true;
          if (gzLineCounts === null) {
            const fastT = fastExtractTimestamp(line);
            if (Number.isFinite(fastT)) {
              if (fastT < fromMs || fastT > toMs) return true;
              if (useDeferredDepthSlots && fastType === 'depth') {
                const slot = Math.floor(fastT / depthSlotMs);
                const prevEmittedT = bestDepthSlotTime.get(slot);
                if (prevEmittedT !== undefined && fastT < prevEmittedT) return true;
                const pending = filePendingDepthSlots.get(slot);
                if (!pending || fastT >= pending.t) {
                  filePendingDepthSlots.set(slot, { t: fastT, line });
                }
                return true;
              }
            }
          }
          try {
            const rec = JSON.parse(line);
            if (!rec || typeof rec !== 'object' || typeof rec.t !== 'number') return true;
            if (typesSet && !typesSet.has(rec.type)) return true;
            if (gzLineCounts !== null) {
              const key = JSON.stringify(rec);
              if (file.isGz) {
                gzLineCounts.set(key, (gzLineCounts.get(key) ?? 0) + 1);
              } else {
                const c = gzLineCounts.get(key) ?? 0;
                if (c > 0) {
                  gzLineCounts.set(key, c - 1);
                  return true;
                }
              }
            }
            if (rec.t < fromMs || rec.t > toMs) return true;
            if (bestDepthSlotTime !== null && rec.type === 'depth' && (rec.kind === 'column' || rec.kind === 'snapshot')) {
              const slot = Math.floor(rec.t / depthSlotMs);
              const prevEmittedT = bestDepthSlotTime.get(slot);
              if (prevEmittedT !== undefined && rec.t < prevEmittedT) return true;
              bestDepthSlotTime.set(slot, rec.t);
            }
            count += 1;
            if (typeof onRecord === 'function') {
              const keepGoing = onRecord(rec);
              if (keepGoing === false) {
                stoppedByConsumer = true;
                return false;
              }
              return keepGoing;
            }
          } catch {
            // Skip truncated or malformed JSON lines.
          }
          return true;
        },
        {
          signal,
          deadlineMs,
          onError: err => {
            recordError('read', err);
            readErrors.push({
              file: path.basename(file.filePath),
              code: err?.code ?? null,
              message: err?.message ?? String(err),
            });
          },
        },
      );

      // 파일 내 시간 칸별 마지막(최대 t) 호가 줄만 JSON.parse 해 전달한다.
      if (filePendingDepthSlots && filePendingDepthSlots.size > 0 && !res.aborted && !stoppedByConsumer) {
        for (const [slot, entry] of filePendingDepthSlots) {
          try {
            const rec = JSON.parse(entry.line);
            if (!rec || typeof rec !== 'object' || typeof rec.t !== 'number') continue;
            if (typesSet && !typesSet.has(rec.type)) continue;
            if (rec.t < fromMs || rec.t > toMs) continue;
            const prevEmittedT = bestDepthSlotTime.get(slot);
            if (prevEmittedT !== undefined && rec.t < prevEmittedT) continue;
            bestDepthSlotTime.set(slot, rec.t);
            count += 1;
            if (typeof onRecord === 'function') {
              if (onRecord(rec) === false) {
                stoppedByConsumer = true;
                break;
              }
            }
          } catch {
            // Skip malformed JSON line.
          }
        }
      }

      if (res.aborted) {
        aborted = true;
        break;
      }
      if (res.timedOut) {
        truncatedByBudget = true;
        break;
      }
    }

    const partial = readErrors.length > 0 || truncatedByBudget;
    let partialReason = null;
    if (readErrors.length > 0) {
      partialReason = '이력 읽기 실패';
    } else if (truncatedByBudget) {
      partialReason = '이력 조회 시간 제한으로 일부만 표시';
    }

    return {
      count,
      partial,
      partialReason,
      errors: readErrors,
      aborted,
      truncatedByBudget,
    };
  }

  function replayOrderflow({ market, symbol, interval = '1m', from, to, tickSize } = {}) {
    const records = readRecords({ market, symbol, from, to });
    const fp = createFootprintProcessor({ market, interval, tickSize });
    const hm = createHeatmapProcessor({ market });

    const bookBids = new Map();
    const bookAsks = new Map();
    let hasSnapshot = false;

    for (const rec of records) {
      if (rec.type === 'trade') {
        if (!(rec.px > 0) || !(rec.qty >= 0)) continue;
        fp.addPrint({
          time: Math.floor(rec.t / 1000),
          price: rec.px,
          qty: rec.qty,
          side: normalizeTradeSide(rec.side),
          id: rec.id ?? undefined,
          tickSize,
        });
      } else if (rec.type === 'depth') {
        if (rec.kind === 'column') {
          const { bids, asks } = columnRecordToBook(rec);
          if (bids.length && asks.length) {
            hm.push({ bids, asks }, rec.t);
          }
          continue;
        }
        if (rec.kind === 'snapshot') {
          bookBids.clear();
          bookAsks.clear();
          hasSnapshot = true;
        } else if (!hasSnapshot) {
          continue;
        }
        if (Array.isArray(rec.bids)) {
          for (const level of rec.bids) {
            const p = Number(level?.[0]);
            const q = Number(level?.[1]);
            if (!(p > 0)) continue;
            if (q > 0) bookBids.set(p, q);
            else bookBids.delete(p);
          }
        }
        if (Array.isArray(rec.asks)) {
          for (const level of rec.asks) {
            const p = Number(level?.[0]);
            const q = Number(level?.[1]);
            if (!(p > 0)) continue;
            if (q > 0) bookAsks.set(p, q);
            else bookAsks.delete(p);
          }
        }
        const bids = [...bookBids.entries()].sort((a, b) => b[0] - a[0]);
        const asks = [...bookAsks.entries()].sort((a, b) => a[0] - b[0]);
        if (bids.length && asks.length) {
          hm.push({ bids, asks }, rec.t);
        }
      }
    }

    return {
      footprintBars: fp.getFootprints(),
      heatmapColumns: hm.getColumns(),
    };
  }

  function getWatchlist() {
    return cloneWatchlist(watchlist);
  }

  function getStatus() {
    let totalBytes = 0;
    try {
      for (const file of listTickFiles(ticksRoot)) {
        totalBytes += file.size;
      }
    } catch (err) {
      recordError('status', err);
    }
    return {
      enabled: enabled && !closed,
      storageLayout,
      watchlist: getWatchlist(),
      totalBytes,
      streamStateSize: streamState.size,
      lastError: lastError ? { ...lastError } : null,
      counts: { ...counts },
    };
  }

  function setLimits(next = {}) {
    if (Number.isFinite(Number(next.keepDays)) && Number(next.keepDays) >= 0) {
      keepDays = Math.floor(Number(next.keepDays));
    }
    if (Number.isFinite(Number(next.maxBytes)) && Number(next.maxBytes) >= 0) {
      maxBytes = Math.floor(Number(next.maxBytes));
    }
    return { keepDays, maxBytes };
  }

  function close() {
    closed = true;
    enabled = false;
    streamState.clear();
  }

  return {
    recordTrade,
    recordDepth,
    prune,
    setLimits,
    readRecords,
    streamRecords,
    flushRotations,
    replayOrderflow,
    getWatchlist,
    getStatus,
    close,
  };
}
