/**
 * Browser storage (localStorage / sessionStorage / IndexedDB) quota measurement
 * and QuotaExceededError-safe write helper.
 *
 * Strictly protects user data (watchlists, settings, alerts, drawings, study code)
 * and only evicts designated cache keys on QuotaExceededError.
 */

export const BROWSER_CACHE_KEY_PREFIXES = Object.freeze([
  'market-desk:depth-history:',
  'market-desk:cache:',
  'market-desk-depth-v1',
]);

export function isQuotaExceededError(err) {
  if (!err) return false;
  const name = String(err.name ?? '');
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (err.code === 22 || err.code === 1014) return true;
  const msg = String(err.message ?? '').toLowerCase();
  return msg.includes('quota') && (msg.includes('exceeded') || msg.includes('full'));
}

export function isBrowserCacheKey(key) {
  const k = String(key ?? '');
  return BROWSER_CACHE_KEY_PREFIXES.some(prefix => k.startsWith(prefix));
}

/**
 * Safely writes to a Web Storage object. On QuotaExceededError, evicts ONLY
 * cache keys (explicitly passed or matching BROWSER_CACHE_KEY_PREFIXES) and retries once.
 * Never deletes user data keys.
 */
export function safeStorageSet(storage, key, value, { evictKeys = [] } = {}) {
  if (!storage || typeof storage.setItem !== 'function') {
    return { ok: false, quotaExceeded: false, evicted: [] };
  }
  const strVal = String(value);
  try {
    storage.setItem(key, strVal);
    return { ok: true, quotaExceeded: false, evicted: [] };
  } catch (err) {
    if (!isQuotaExceededError(err)) {
      return { ok: false, quotaExceeded: false, evicted: [], error: err };
    }

    const evicted = [];
    const candidates = new Set();
    for (const k of evictKeys) {
      if (typeof k === 'string' && k && k !== key && isBrowserCacheKey(k)) {
        candidates.add(k);
      }
    }
    try {
      const len = Number(storage.length) || 0;
      for (let i = 0; i < len; i += 1) {
        const k = typeof storage.key === 'function' ? storage.key(i) : null;
        if (k && k !== key && isBrowserCacheKey(k)) {
          candidates.add(k);
        }
      }
    } catch {}

    for (const victim of candidates) {
      try {
        storage.removeItem?.(victim);
        evicted.push(victim);
      } catch {}
    }

    try {
      storage.setItem(key, strVal);
      return { ok: true, quotaExceeded: true, evicted };
    } catch (retryErr) {
      return { ok: false, quotaExceeded: true, evicted, error: retryErr };
    }
  }
}

function measureWebStorage(storage) {
  let bytes = 0;
  let cacheBytes = 0;
  let userBytes = 0;
  let keys = 0;
  if (!storage) return { bytes, cacheBytes, userBytes, keys };
  try {
    const len = Number(storage.length) || 0;
    for (let i = 0; i < len; i += 1) {
      const k = typeof storage.key === 'function' ? storage.key(i) : null;
      if (k == null) continue;
      const v = storage.getItem?.(k) ?? '';
      // UTF-16 code units occupy ~2 bytes in browser Web Storage
      const entryBytes = (String(k).length + String(v).length) * 2;
      bytes += entryBytes;
      keys += 1;
      if (isBrowserCacheKey(k)) {
        cacheBytes += entryBytes;
      } else {
        userBytes += entryBytes;
      }
    }
  } catch {}
  return { bytes, cacheBytes, userBytes, keys };
}

export async function measureBrowserStorage({
  localStorage: ls = typeof globalThis !== 'undefined' ? globalThis.localStorage : null,
  sessionStorage: ss = typeof globalThis !== 'undefined' ? globalThis.sessionStorage : null,
  navigatorObj = typeof globalThis !== 'undefined' ? globalThis.navigator : null,
} = {}) {
  const local = measureWebStorage(ls);
  const session = measureWebStorage(ss);
  let idb = { usage: null, quota: null };
  try {
    if (typeof navigatorObj?.storage?.estimate === 'function') {
      const est = await navigatorObj.storage.estimate();
      if (est && typeof est === 'object') {
        idb = {
          usage: Number.isFinite(Number(est.usage)) ? Number(est.usage) : null,
          quota: Number.isFinite(Number(est.quota)) ? Number(est.quota) : null,
        };
      }
    }
  } catch {}
  return {
    localStorage: local,
    sessionStorage: session,
    indexedDB: idb,
    totalWebStorageBytes: local.bytes + session.bytes,
  };
}
