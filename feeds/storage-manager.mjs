import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DAY_MS = 86_400_000;
const ORPHAN_TMP_AGE_MS = 5 * 60_000;
const DISK_FULL_COOLDOWN_MS = 10_000;
const DEFAULT_CHECK_INTERVAL_MS = 30 * 60_000;
const DEFAULT_LOW_DISK_BYTES = 512 * 1024 * 1024; // 512 MiB
const DEFAULT_LOW_DISK_RATIO = 0.05; // 5% free space

export const MIN_GLOBAL_MAX_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_GLOBAL_MAX_BYTES = 100 * 1024 * 1024 * 1024; // 100 GiB
export const DEFAULT_GLOBAL_MAX_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB

export const DEFAULT_CATEGORY_LIMITS = Object.freeze({
  ticks: Object.freeze({
    keepDays: 14,
    maxBytes: 3 * 1024 * 1024 * 1024, // 3 GiB
    label: '틱·히트맵 히스토리',
  }),
  tradeCache: Object.freeze({
    keepDays: 14,
    maxBytes: 1536 * 1024 * 1024, // 1.5 GiB
    label: '체결·풋프린트/Vision 캐시',
  }),
  orderHistory: Object.freeze({
    keepDays: 7,
    maxBytes: 512 * 1024 * 1024, // 512 MiB
    label: '주문·호가 이력 DB',
  }),
  summaries: Object.freeze({
    keepDays: 30,
    maxBytes: 100 * 1024 * 1024, // 100 MiB
    label: '5분 자동 요약',
  }),
  logs: Object.freeze({
    keepDays: 14,
    maxBytes: 20 * 1024 * 1024, // 20 MiB
    label: '앱 로그',
  }),
});

const PROTECTED_ROOT_FILES = new Set([
  'alerts.local.json',
  'settings.json',
  'web-settings.json',
  'storage-quota.json',
  'heatmap-config.json',
  'heatmap-watch.json',
  'heatmap-watchlist.json',
  'window-state.json',
  'secrets.enc.json',
  'secrets.local.json',
  'service-token.json',
  'watchlist.json',
]);

const PROTECTED_ROOT_PREFIXES = [
  'alerts.',
  'secrets.',
  'window-state.',
  'settings.',
  'web-settings.',
  'storage-quota.',
];

const PROTECTED_ROOT_DIRS = new Set([
  'journal',
  'workspaces',
  'drawings',
  'user-data',
  'IndexedDB',
  'Local Storage',
  'Session Storage',
]);

const DATE_RE = /(\d{4}-\d{2}-\d{2})/;
const HOUR_FILE_RE = /^(\d{2})\.(?:depth|trade)\.jsonl(?:\.gz)?$/;
const TMP_FILE_RE = /\.tmp$/i;

export function isDiskFullError(err) {
  if (!err) return false;
  const code = String(err.code ?? err.errstr ?? '').toUpperCase();
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL') return true;
  const msg = String(err.message ?? '').toLowerCase();
  return msg.includes('enospc')
    || msg.includes('no space left on device')
    || msg.includes('database or disk is full')
    || msg.includes('disk quota exceeded');
}

export function isProtectedUserPath(relPath) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return true;
  const parts = normalized.split('/');
  const top = parts[0];
  if (PROTECTED_ROOT_DIRS.has(top)) return true;
  if (parts.length === 1) {
    if (PROTECTED_ROOT_FILES.has(top)) return true;
    for (const prefix of PROTECTED_ROOT_PREFIXES) {
      if (top.startsWith(prefix)) return true;
    }
  }
  return false;
}

export function classifyRelativePath(relPath) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return 'userData';
  if (isProtectedUserPath(normalized)) return 'userData';
  const top = normalized.split('/')[0];
  if (top === 'ticks') return 'ticks';
  if (top === 'trade-cache' || top === 'backfill-cache') return 'tradeCache';
  if (top === 'summaries') return 'summaries';
  if (top === 'logs') return 'logs';
  if (top.startsWith('order-history.local.sqlite')) return 'orderHistory';
  return 'userData';
}

function toUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function extractSortKey(relPath, mtimeMs) {
  const normalized = relPath.replace(/\\/g, '/');
  const dateMatch = DATE_RE.exec(normalized);
  const date = dateMatch ? dateMatch[1] : '';
  const base = path.basename(normalized);
  const hourMatch = HOUR_FILE_RE.exec(base);
  const hour = hourMatch ? hourMatch[1] : '';
  return { date, hour, mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0 };
}

function walkDirectory(rootDir, baseDir = rootDir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      walkDirectory(fullPath, baseDir, out);
    } else if (entry.isFile()) {
      try {
        const st = fs.statSync(fullPath);
        out.push({
          filePath: fullPath,
          relPath,
          size: st.size,
          mtimeMs: st.mtimeMs,
          category: classifyRelativePath(relPath),
          isTmp: TMP_FILE_RE.test(entry.name),
        });
      } catch {
        // Ignore files removed concurrently.
      }
    }
  }
  return out;
}

function normalizePositiveBytes(value, fallback, min = 0, max = MAX_GLOBAL_MAX_BYTES) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.min(max, Math.floor(num));
}

function normalizeKeepDays(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(3650, Math.floor(num));
}

function scaleCategoryLimits(globalMaxBytes, overrides = {}) {
  const scale = globalMaxBytes / DEFAULT_GLOBAL_MAX_BYTES;
  const out = {};
  for (const [key, def] of Object.entries(DEFAULT_CATEGORY_LIMITS)) {
    const ov = overrides?.[key] && typeof overrides[key] === 'object' ? overrides[key] : {};
    const defaultScaled = Math.max(1024 * 1024, Math.min(globalMaxBytes, Math.floor(def.maxBytes * scale)));
    out[key] = {
      keepDays: normalizeKeepDays(ov.keepDays, def.keepDays),
      maxBytes: normalizePositiveBytes(ov.maxBytes, defaultScaled, 0, globalMaxBytes),
    };
  }
  return out;
}

function writeAtomicJsonSync(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const payload = JSON.stringify(obj, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function removeEmptyParentDirs(startDir, stopDir) {
  let cur = path.resolve(startDir);
  const root = path.resolve(stopDir);
  while (cur !== root && cur.startsWith(root + path.sep)) {
    try {
      const rem = fs.readdirSync(cur);
      if (rem.length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

export function createStorageManager(options = {}) {
  const dataDirectory = options.dataDirectory;
  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) {
    throw new Error('storageManager: dataDirectory가 필요합니다.');
  }

  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const onLog = typeof options.onLog === 'function' ? options.onLog : null;
  const checkIntervalMs = Number.isFinite(Number(options.checkIntervalMs)) && Number(options.checkIntervalMs) >= 0
    ? Number(options.checkIntervalMs)
    : DEFAULT_CHECK_INTERVAL_MS;
  const minGlobalMaxBytes = Number.isFinite(Number(options.minGlobalMaxBytes)) && Number(options.minGlobalMaxBytes) > 0
    ? Math.floor(Number(options.minGlobalMaxBytes))
    : MIN_GLOBAL_MAX_BYTES;
  const lowDiskBytes = Number.isFinite(Number(options.lowDiskBytes)) && Number(options.lowDiskBytes) >= 0
    ? Math.floor(Number(options.lowDiskBytes))
    : DEFAULT_LOW_DISK_BYTES;
  const statfsImpl = typeof options.statfs === 'function'
    ? options.statfs
    : (typeof fs.statfsSync === 'function' ? target => fs.statfsSync(target) : null);

  const configPath = path.join(dataDirectory, 'storage-quota.json');

  let tickRecorder = options.tickRecorder ?? null;
  let tradeBackfill = options.tradeBackfill ?? null;
  let orderHistory = options.orderHistory ?? null;
  let summaryJournal = options.summaryJournal ?? null;

  let config = loadConfig();
  let lastCleanupAt = null;
  let lastCleanupResult = null;
  let lastDiskFullAt = -Infinity;
  let diskFullEvents = 0;
  let timer = null;
  let closed = false;

  function emitLog(level, message) {
    if (!onLog) return;
    try {
      onLog({ level, scope: 'storage', message });
    } catch {}
  }

  function loadConfig() {
    const initialGlobal = normalizePositiveBytes(
      options.globalMaxBytes,
      DEFAULT_GLOBAL_MAX_BYTES,
      minGlobalMaxBytes,
      MAX_GLOBAL_MAX_BYTES,
    );
    let parsed = null;
    try {
      if (fs.existsSync(configPath)) {
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        parsed = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
      }
    } catch {
      parsed = null;
    }
    const globalMaxBytes = parsed && Number.isFinite(Number(parsed.globalMaxBytes))
      ? normalizePositiveBytes(parsed.globalMaxBytes, initialGlobal, minGlobalMaxBytes, MAX_GLOBAL_MAX_BYTES)
      : initialGlobal;
    const categories = scaleCategoryLimits(globalMaxBytes, parsed?.categories ?? options.categories);
    return { globalMaxBytes, categories };
  }

  function syncSubsystems() {
    try {
      tickRecorder?.setLimits?.({
        keepDays: config.categories.ticks.keepDays,
        maxBytes: config.categories.ticks.maxBytes,
      });
    } catch {}
    try {
      tradeBackfill?.setLimits?.({
        keepDays: config.categories.tradeCache.keepDays,
        maxCacheBytes: config.categories.tradeCache.maxBytes,
      });
    } catch {}
    try {
      summaryJournal?.setLimits?.({
        keepDays: config.categories.summaries.keepDays,
        maxBytes: config.categories.summaries.maxBytes,
      });
    } catch {}
    try {
      orderHistory?.setLimits?.({
        keepDays: config.categories.orderHistory.keepDays,
        maxBytes: config.categories.orderHistory.maxBytes,
      });
    } catch {}
  }

  syncSubsystems();

  function attachSummaryJournal(instance) {
    summaryJournal = instance ?? null;
    syncSubsystems();
  }

  function scanFiles() {
    if (!fs.existsSync(dataDirectory)) return [];
    return walkDirectory(dataDirectory, dataDirectory, []);
  }

  function getDiskSpaceStats() {
    if (!statfsImpl) return { diskFreeBytes: null, diskTotalBytes: null };
    try {
      let target = dataDirectory;
      while (target && !fs.existsSync(target)) {
        const parent = path.dirname(target);
        if (!parent || parent === target) break;
        target = parent;
      }
      const st = statfsImpl(target || dataDirectory);
      if (!st || typeof st !== 'object') return { diskFreeBytes: null, diskTotalBytes: null };
      const bsize = Number(st.bsize ?? st.frsize);
      const bavail = Number(st.bavail ?? st.bfree);
      const blocks = Number(st.blocks);
      const diskFreeBytes = Number.isFinite(bsize) && bsize > 0 && Number.isFinite(bavail) && bavail >= 0
        ? Math.floor(bsize * bavail)
        : null;
      const diskTotalBytes = Number.isFinite(bsize) && bsize > 0 && Number.isFinite(blocks) && blocks > 0
        ? Math.floor(bsize * blocks)
        : null;
      return { diskFreeBytes, diskTotalBytes };
    } catch {
      return { diskFreeBytes: null, diskTotalBytes: null };
    }
  }

  function getStatus() {
    const files = scanFiles();
    const categories = {
      ticks: { bytes: 0, files: 0, evictable: true, label: DEFAULT_CATEGORY_LIMITS.ticks.label, ...config.categories.ticks },
      tradeCache: { bytes: 0, files: 0, evictable: true, label: DEFAULT_CATEGORY_LIMITS.tradeCache.label, ...config.categories.tradeCache },
      orderHistory: { bytes: 0, files: 0, evictable: true, label: DEFAULT_CATEGORY_LIMITS.orderHistory.label, ...config.categories.orderHistory },
      summaries: { bytes: 0, files: 0, evictable: true, label: DEFAULT_CATEGORY_LIMITS.summaries.label, ...config.categories.summaries },
      logs: { bytes: 0, files: 0, evictable: true, label: DEFAULT_CATEGORY_LIMITS.logs.label, ...config.categories.logs },
      userData: { bytes: 0, files: 0, evictable: false, label: '사용자 데이터 (보호됨)' },
    };

    let totalBytes = 0;
    let cacheBytes = 0;
    let userDataBytes = 0;

    for (const f of files) {
      totalBytes += f.size;
      const bucket = categories[f.category] ?? categories.userData;
      bucket.bytes += f.size;
      bucket.files += 1;
      if (bucket.evictable) {
        cacheBytes += f.size;
      } else {
        userDataBytes += f.size;
      }
    }

    const usageRatio = config.globalMaxBytes > 0
      ? Number((cacheBytes / config.globalMaxBytes).toFixed(4))
      : 0;
    const overQuota = cacheBytes > config.globalMaxBytes;
    const { diskFreeBytes, diskTotalBytes } = getDiskSpaceStats();
    const diskLow = diskFreeBytes !== null && (
      diskFreeBytes < lowDiskBytes
      || (diskTotalBytes > 0 && (diskFreeBytes / diskTotalBytes) < DEFAULT_LOW_DISK_RATIO)
    );
    const lowSpace = Boolean(overQuota || diskFullEvents > 0 || diskLow);
    let lowSpaceReason = null;
    if (diskFullEvents > 0 || diskLow) {
      lowSpaceReason = '디스크 여유 공간이 부족합니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하거나 디스크 공간을 확보하세요.';
    } else if (overQuota) {
      lowSpaceReason = '캐시 사용량이 설정 상한을 초과했습니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하세요.';
    }

    return {
      dataDirectory,
      totalBytes,
      cacheBytes,
      userDataBytes,
      globalMaxBytes: config.globalMaxBytes,
      usageRatio,
      overQuota,
      diskFreeBytes,
      diskTotalBytes,
      diskLow,
      lowSpace,
      lowSpaceReason,
      categories,
      config: {
        globalMaxBytes: config.globalMaxBytes,
        minGlobalMaxBytes,
        maxGlobalMaxBytes: MAX_GLOBAL_MAX_BYTES,
        categories: structuredClone(config.categories),
      },
      lastCleanupAt,
      lastCleanupResult,
      diskFullEvents,
    };
  }

  function isEvictableCacheFile(file, todayDate) {
    if (!file || isProtectedUserPath(file.relPath)) return false;
    if (file.category === 'userData' || file.category === 'orderHistory') return false;
    if (file.category === 'logs') {
      // Only rotated backup logs (*.1, *.2, *.gz, *.old, *.bak) are evictable; keep active .log file.
      return /\.(?:\d+|gz|old|bak)$/i.test(file.relPath);
    }
    if (file.category === 'summaries') {
      const base = path.basename(file.relPath);
      if (base === `${todayDate}.jsonl`) return false;
      return true;
    }
    return file.category === 'ticks' || file.category === 'tradeCache';
  }

  function compressPastSummaries(todayDate) {
    const summariesDir = path.join(dataDirectory, 'summaries');
    if (!fs.existsSync(summariesDir)) return { compressedFiles: 0, savedBytes: 0 };
    let compressedFiles = 0;
    let savedBytes = 0;
    let entries;
    try {
      entries = fs.readdirSync(summariesDir);
    } catch {
      return { compressedFiles, savedBytes };
    }
    for (const name of entries) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (!m || m[1] >= todayDate) continue;
      const srcPath = path.join(summariesDir, name);
      const gzPath = `${srcPath}.gz`;
      const tmpPath = `${gzPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      try {
        const raw = fs.readFileSync(srcPath);
        const gz = zlib.gzipSync(raw);
        fs.writeFileSync(tmpPath, gz);
        fs.renameSync(tmpPath, gzPath);
        fs.unlinkSync(srcPath);
        compressedFiles += 1;
        savedBytes += Math.max(0, raw.length - gz.length);
      } catch {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
      }
    }
    return { compressedFiles, savedBytes };
  }

  const resolvedDataRoot = path.resolve(dataDirectory);

  function safeUnlinkCacheFile(filePath, relPath) {
    if (isProtectedUserPath(relPath)) return false;
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(resolvedDataRoot + path.sep)) return false;
    fs.unlinkSync(resolved);
    return true;
  }

  function enforceQuota({ emergency = false, targetRatio = 1.0 } = {}) {
    const nowMs = now();
    const todayDate = toUtcDate(nowMs);
    let deletedFiles = 0;
    let freedBytes = 0;
    let compressedFiles = 0;

    // 1. Clean orphaned .tmp files in cache directories (e.g. interrupted Vision downloads)
    const initialFiles = scanFiles();
    for (const f of initialFiles) {
      if (!f.isTmp) continue;
      if (f.category !== 'ticks' && f.category !== 'tradeCache' && f.category !== 'summaries') continue;
      if (isProtectedUserPath(f.relPath)) continue;
      if (emergency || (nowMs - f.mtimeMs) >= ORPHAN_TMP_AGE_MS) {
        try {
          if (!safeUnlinkCacheFile(f.filePath, f.relPath)) continue;
          deletedFiles += 1;
          freedBytes += f.size;
          removeEmptyParentDirs(path.dirname(f.filePath), dataDirectory);
        } catch {}
      }
    }

    // 2. Compress past-day summaries (.jsonl -> .jsonl.gz)
    if (!emergency) {
      const comp = compressPastSummaries(todayDate);
      compressedFiles += comp.compressedFiles;
      freedBytes += comp.savedBytes;
    }

    // 3. Per-subsystem prune hooks
    try {
      const r = tickRecorder?.prune?.();
      if (r) {
        deletedFiles += r.deletedFiles || 0;
        freedBytes += r.freedBytes || 0;
      }
    } catch {}
    try {
      const r = tradeBackfill?.pruneCache?.();
      if (r) {
        deletedFiles += r.deletedFiles || 0;
        freedBytes += r.freedBytes || 0;
      }
    } catch {}
    try {
      const r = summaryJournal?.prune?.();
      if (r) {
        deletedFiles += r.deletedFiles || 0;
        freedBytes += r.freedBytes || 0;
      }
    } catch {}
    try {
      const r = orderHistory?.pruneToMaxBytes?.(config.categories.orderHistory.maxBytes);
      if (r?.freedBytes > 0) {
        freedBytes += r.freedBytes;
      }
    } catch {}

    // 4. Direct per-category retention & cap enforcement (handles files even when subsystem is detached)
    const postSubFiles = scanFiles();
    for (const catKey of ['ticks', 'tradeCache', 'summaries', 'logs']) {
      const lim = config.categories[catKey];
      const cutoffDate = toUtcDate(nowMs - lim.keepDays * DAY_MS);
      const catFiles = postSubFiles.filter(f => f.category === catKey && isEvictableCacheFile(f, todayDate));
      let catBytes = 0;
      const kept = [];

      for (const f of catFiles) {
        const key = extractSortKey(f.relPath, f.mtimeMs);
        const expiredByDate = key.date && key.date < cutoffDate;
        const expiredByMtime = !key.date && (nowMs - f.mtimeMs) > lim.keepDays * DAY_MS;
        if (expiredByDate || expiredByMtime) {
          try {
            if (!safeUnlinkCacheFile(f.filePath, f.relPath)) {
              kept.push({ ...f, sortKey: key });
              catBytes += f.size;
              continue;
            }
            deletedFiles += 1;
            freedBytes += f.size;
            removeEmptyParentDirs(path.dirname(f.filePath), dataDirectory);
            continue;
          } catch {}
        }
        kept.push({ ...f, sortKey: key });
        catBytes += f.size;
      }

      if (catBytes > lim.maxBytes) {
        kept.sort((a, b) => {
          if (a.sortKey.date !== b.sortKey.date) return a.sortKey.date < b.sortKey.date ? -1 : 1;
          if (a.sortKey.hour !== b.sortKey.hour) return a.sortKey.hour < b.sortKey.hour ? -1 : 1;
          const aRange = a.relPath.endsWith('.ranges.json') ? 0 : 1;
          const bRange = b.relPath.endsWith('.ranges.json') ? 0 : 1;
          if (aRange !== bRange) return aRange - bRange;
          return a.mtimeMs - b.mtimeMs;
        });
        for (const f of kept) {
          if (catBytes <= lim.maxBytes) break;
          try {
            if (!safeUnlinkCacheFile(f.filePath, f.relPath)) continue;
            catBytes -= f.size;
            deletedFiles += 1;
            freedBytes += f.size;
            removeEmptyParentDirs(path.dirname(f.filePath), dataDirectory);
          } catch {}
        }
      }
    }

    // 5. Global cap enforcement across all evictable caches (strictly oldest-first, NEVER user data)
    const ratio = emergency ? 0.7 : Math.max(0.1, Math.min(1.0, Number(targetRatio) || 1.0));
    const effectiveMaxBytes = Math.floor(config.globalMaxBytes * ratio);
    const currentFiles = scanFiles();
    let cacheBytes = 0;
    const evictable = [];

    for (const f of currentFiles) {
      if (f.category === 'userData' || isProtectedUserPath(f.relPath)) continue;
      cacheBytes += f.size;
      if (isEvictableCacheFile(f, todayDate)) {
        evictable.push({ ...f, sortKey: extractSortKey(f.relPath, f.mtimeMs) });
      }
    }

    if (cacheBytes > effectiveMaxBytes) {
      evictable.sort((a, b) => {
        if (a.sortKey.date && b.sortKey.date && a.sortKey.date !== b.sortKey.date) {
          return a.sortKey.date < b.sortKey.date ? -1 : 1;
        }
        if (a.sortKey.hour && b.sortKey.hour && a.sortKey.hour !== b.sortKey.hour) {
          return a.sortKey.hour < b.sortKey.hour ? -1 : 1;
        }
        const aRange = a.relPath.endsWith('.ranges.json') ? 0 : 1;
        const bRange = b.relPath.endsWith('.ranges.json') ? 0 : 1;
        if (aRange !== bRange) return aRange - bRange;
        return a.mtimeMs - b.mtimeMs;
      });

      for (const f of evictable) {
        if (cacheBytes <= effectiveMaxBytes) break;
        if (isProtectedUserPath(f.relPath)) continue;
        try {
          if (!safeUnlinkCacheFile(f.filePath, f.relPath)) continue;
          cacheBytes -= f.size;
          deletedFiles += 1;
          freedBytes += f.size;
          removeEmptyParentDirs(path.dirname(f.filePath), dataDirectory);
        } catch {}
      }

      // If still over cap, trim oldest order-history SQLite rows
      if (cacheBytes > effectiveMaxBytes && typeof orderHistory?.pruneToMaxBytes === 'function') {
        const excess = cacheBytes - effectiveMaxBytes;
        const ohFiles = currentFiles.filter(f => f.category === 'orderHistory');
        const ohBytes = ohFiles.reduce((sum, f) => sum + f.size, 0);
        const ohTarget = Math.max(1024 * 1024, ohBytes - excess);
        try {
          const r = orderHistory.pruneToMaxBytes(ohTarget);
          if (r?.freedBytes > 0) {
            cacheBytes = Math.max(0, cacheBytes - r.freedBytes);
            freedBytes += r.freedBytes;
          }
        } catch {}
      }
    }

    lastCleanupAt = nowMs;
    lastCleanupResult = {
      deletedFiles,
      freedBytes,
      compressedFiles,
      cacheBytes,
      effectiveMaxBytes,
      emergency,
    };

    if (deletedFiles > 0 || compressedFiles > 0) {
      emitLog(
        emergency ? 'warn' : 'info',
        `저장 용량 정리 완료: ${deletedFiles}개 캐시 삭제, ${compressedFiles}개 압축, ${(freedBytes / (1024 * 1024)).toFixed(1)} MB 확보`,
      );
    }

    return lastCleanupResult;
  }

  function handleDiskFull(err, context = '') {
    if (!isDiskFullError(err)) return { handled: false, freedBytes: 0, deletedFiles: 0 };
    const nowMs = now();
    diskFullEvents += 1;
    if (nowMs - lastDiskFullAt < DISK_FULL_COOLDOWN_MS) {
      return { handled: true, throttled: true, freedBytes: 0, deletedFiles: 0 };
    }
    lastDiskFullAt = nowMs;
    emitLog('warn', `디스크 공간 부족 감지(${context || 'storage'}): 오래된 캐시 긴급 정리를 실행합니다.`);
    const res = enforceQuota({ emergency: true });
    return { handled: true, throttled: false, ...res };
  }

  function setConfig(patch = {}) {
    if (!patch || typeof patch !== 'object') {
      throw new Error('저장 용량 설정 형식이 올바르지 않습니다.');
    }
    let nextGlobal = config.globalMaxBytes;
    if (patch.globalMaxBytes !== undefined) {
      const num = Number(patch.globalMaxBytes);
      if (!Number.isFinite(num) || num < minGlobalMaxBytes || num > MAX_GLOBAL_MAX_BYTES) {
        const minMb = Math.round(minGlobalMaxBytes / (1024 * 1024));
        const maxGb = Math.round(MAX_GLOBAL_MAX_BYTES / (1024 * 1024 * 1024));
        throw new Error(`전체 저장 용량 상한은 ${minMb}MB ~ ${maxGb}GB 사이여야 합니다.`);
      }
      nextGlobal = Math.floor(num);
    }

    const categoryOverrides = {};
    const globalChanged = nextGlobal !== config.globalMaxBytes;
    for (const key of Object.keys(DEFAULT_CATEGORY_LIMITS)) {
      const patchCat = patch.categories?.[key] && typeof patch.categories[key] === 'object' ? patch.categories[key] : null;
      const curCat = config.categories?.[key];
      categoryOverrides[key] = {
        ...(patchCat?.keepDays !== undefined ? { keepDays: patchCat.keepDays } : (curCat?.keepDays !== undefined ? { keepDays: curCat.keepDays } : {})),
        ...(patchCat?.maxBytes !== undefined ? { maxBytes: patchCat.maxBytes } : (!globalChanged && curCat?.maxBytes !== undefined ? { maxBytes: curCat.maxBytes } : {})),
      };
    }
    const nextCategories = scaleCategoryLimits(nextGlobal, categoryOverrides);
    const nextConfig = { globalMaxBytes: nextGlobal, categories: nextCategories };

    try {
      writeAtomicJsonSync(configPath, nextConfig);
    } catch (err) {
      if (isDiskFullError(err)) {
        handleDiskFull(err, 'storage-quota.json');
        writeAtomicJsonSync(configPath, nextConfig);
      } else {
        throw err;
      }
    }

    config = nextConfig;
    syncSubsystems();

    // Immediately enforce if current cache exceeds the new cap
    const statusBefore = getStatus();
    if (statusBefore.cacheBytes > config.globalMaxBytes) {
      enforceQuota();
    }

    return getStatus();
  }

  function start() {
    if (closed || timer || checkIntervalMs <= 0) return;
    timer = setInterval(() => {
      if (closed) return;
      try {
        enforceQuota();
      } catch {}
    }, checkIntervalMs);
    timer.unref?.();
  }

  function stop() {
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    getStatus,
    getConfig: () => structuredClone(config),
    setConfig,
    enforceQuota,
    handleDiskFull,
    attachSummaryJournal,
    start,
    stop,
    isProtectedUserPath,
    isDiskFullError,
  };
}
