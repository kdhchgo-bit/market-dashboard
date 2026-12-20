import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { candleEnd, candleStart, timeframe } from '../src/markets.js';

const VALID_VIEWS = new Set(['관망', '진입 후보', '청산 후보']);
const VALID_SIDES = new Set(['long', 'short', '-']);
const VALID_QUALITY_MODES = new Set(['realtime', 'delayed', 'sample', 'unavailable']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FIVE_MIN_FRAME = timeframe('5m');

function validationError(message) {
  const err = new Error(message);
  err.code = 'INVALID_ARGUMENT';
  err.status = 400;
  return err;
}

function toIsoTimestamp(value, now) {
  if (value === undefined || value === null) {
    const nowMs = Number(now());
    if (!Number.isFinite(nowMs)) {
      throw validationError('유효한 현재 시각을 계산할 수 없습니다.');
    }
    return new Date(nowMs).toISOString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw validationError('t는 유한한 숫자 또는 ISO 문자열이어야 합니다.');
    }
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      throw validationError('유효하지 않은 t 타임스탬프입니다.');
    }
    return d.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      throw validationError('t는 비어 있지 않은 ISO 문자열이어야 합니다.');
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) {
      throw validationError('유효하지 않은 t ISO 날짜 문자열입니다.');
    }
    return new Date(parsed).toISOString();
  }
  throw validationError('t는 ISO 문자열 또는 숫자여야 합니다.');
}

/**
 * Validate and normalize a trading journal entry.
 * Throws an error with clear message when any required field is invalid.
 */
export function validateJournalEntry(entry, now = Date.now) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw validationError('저널 항목은 객체여야 합니다.');
  }

  if (typeof entry.symbol !== 'string' || !entry.symbol.trim()) {
    throw validationError('symbol은 비어 있지 않은 문자열이어야 합니다.');
  }

  if (!VALID_VIEWS.has(entry.view)) {
    throw validationError("view는 '관망', '진입 후보', '청산 후보' 중 하나여야 합니다.");
  }

  if (!VALID_SIDES.has(entry.side)) {
    throw validationError("side는 'long', 'short', '-' 중 하나여야 합니다.");
  }

  if (
    !Array.isArray(entry.reasons) ||
    entry.reasons.length === 0 ||
    !entry.reasons.every(r => typeof r === 'string' && r.trim().length > 0)
  ) {
    throw validationError('reasons는 비어 있지 않은 문자열 배열이어야 합니다.');
  }

  if (typeof entry.invalidation !== 'string') {
    throw validationError('invalidation은 문자열이어야 합니다.');
  }

  if (
    typeof entry.confidence !== 'number' ||
    !Number.isFinite(entry.confidence) ||
    entry.confidence < 0 ||
    entry.confidence > 1
  ) {
    throw validationError('confidence는 0 이상 1 이하의 유한한 숫자여야 합니다.');
  }

  const dq = entry.data_quality;
  const dqMode = typeof dq === 'string' ? dq : (dq && typeof dq === 'object' && !Array.isArray(dq) ? dq.mode : null);
  if (!VALID_QUALITY_MODES.has(dqMode)) {
    throw validationError("data_quality는 'realtime', 'delayed', 'sample', 'unavailable' 또는 해당 mode를 가진 객체여야 합니다.");
  }

  const t = toIsoTimestamp(entry.t, now);

  return {
    ...entry,
    symbol: entry.symbol.trim(),
    reasons: entry.reasons.map(r => r.trim()),
    t,
  };
}

function normalizeWatchlist(watchlist) {
  if (!Array.isArray(watchlist)) return [];
  const out = [];
  for (const item of watchlist) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ market: 'crypto', symbol: item.trim() });
    } else if (item && typeof item === 'object' && typeof item.symbol === 'string' && item.symbol.trim()) {
      out.push({
        market: typeof item.market === 'string' && item.market.trim() ? item.market.trim() : 'crypto',
        symbol: item.symbol.trim(),
      });
    }
  }
  return out;
}

async function callEngine(engine, method, params) {
  if (!engine) return null;
  if (typeof engine.call === 'function') {
    return engine.call(method, params);
  }
  const [ns, fn] = method.split('.');
  if (engine[ns] && typeof engine[ns][fn] === 'function') {
    return engine[ns][fn](params);
  }
  return null;
}

function readJsonlFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  let text;
  try {
    text = filePath.endsWith('.gz')
      ? zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8')
      : fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      // Skip malformed/truncated tail line.
    }
  }
  return rows;
}

function appendJsonlLine(filePath, record) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
}

function normalizeNumericCursor(value) {
  return value >= 1e12 ? Math.floor(value / 1000) : value;
}

function parseSinceCursor(since) {
  if (since === undefined || since === null || since === '') return 0;
  if (typeof since === 'number') {
    return Number.isFinite(since) ? normalizeNumericCursor(since) : 0;
  }
  if (typeof since === 'string') {
    const num = Number(since);
    if (Number.isFinite(num)) return normalizeNumericCursor(num);
    const parsed = Date.parse(since);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return 0;
}

/**
 * Create a 5-minute bar summary scheduler and trading journal manager.
 */
export function createSummaryJournal(options = {}) {
  const {
    dataDirectory = null,
    now = () => Date.now(),
    watchlist: initialWatchlist = [],
    onGenerateSummary = null,
    engine = null,
    maxSummaries = 5000,
    maxResyncEvents = 1000,
    keepDays: initialKeepDays = 30,
    maxBytes: initialMaxBytes = 100 * 1024 * 1024,
    onDiskFull = null,
  } = options;
  let keepDays = Number.isFinite(Number(initialKeepDays)) && Number(initialKeepDays) >= 0
    ? Math.floor(Number(initialKeepDays))
    : 30;
  let maxBytes = Number.isFinite(Number(initialMaxBytes)) && Number(initialMaxBytes) >= 0
    ? Math.floor(Number(initialMaxBytes))
    : 100 * 1024 * 1024;
  const summaryCap = Number.isFinite(Number(maxSummaries)) && Math.trunc(Number(maxSummaries)) > 0
    ? Math.trunc(Number(maxSummaries))
    : 5000;
  const resyncCap = Number.isFinite(Number(maxResyncEvents)) && Math.trunc(Number(maxResyncEvents)) > 0
    ? Math.trunc(Number(maxResyncEvents))
    : 1000;

  const summariesDir = dataDirectory ? path.join(dataDirectory, 'summaries') : null;
  const journalDir = dataDirectory ? path.join(dataDirectory, 'journal') : null;

  const summaryMap = new Map();
  const inMemoryJournal = new Map();
  const resyncEvents = [];

  let timer = null;
  let running = false;
  let activeTick = null;
  let lastPruneDate = null;
  let writesSincePrune = 0;

  function summaryKey(item) {
    const mkt = item.market || 'crypto';
    return `${mkt}:${item.symbol}:${item.barStart}:${item.barEnd}`;
  }

  function rememberSummary(item) {
    const key = summaryKey(item);
    if (summaryMap.has(key)) summaryMap.delete(key);
    summaryMap.set(key, item);
    while (summaryMap.size > summaryCap) {
      const oldestKey = summaryMap.keys().next().value;
      summaryMap.delete(oldestKey);
    }
  }

  function loadExistingSummaries() {
    if (!summariesDir || !fs.existsSync(summariesDir)) return;
    let files;
    try {
      files = fs.readdirSync(summariesDir).filter(name => name.endsWith('.jsonl') || name.endsWith('.jsonl.gz')).sort();
    } catch {
      return;
    }
    for (const file of files) {
      const rows = readJsonlFile(path.join(summariesDir, file));
      for (const row of rows) {
        if (row && typeof row.symbol === 'string' && Number.isFinite(row.barEnd)) {
          rememberSummary(row);
        }
      }
    }
  }

  loadExistingSummaries();

  function resolveWatchlist() {
    if (typeof initialWatchlist === 'function') {
      return normalizeWatchlist(initialWatchlist());
    }
    const configured = normalizeWatchlist(initialWatchlist);
    if (configured.length > 0) return configured;
    if (engine?.tickRecorder && typeof engine.tickRecorder.getWatchlist === 'function') {
      return normalizeWatchlist(engine.tickRecorder.getWatchlist());
    }
    return [];
  }

  function computeLastClosedBar(nowMs, market = 'crypto') {
    const nowSec = Math.floor(nowMs / 1000);
    const currentStart = candleStart(FIVE_MIN_FRAME, nowSec, market);
    const barStart = candleStart(FIVE_MIN_FRAME, Math.max(0, currentStart - 1), market);
    const barEnd = candleEnd(FIVE_MIN_FRAME, barStart, market);
    return { barStart, barEnd };
  }

  function hasResyncInWindow(market, symbol, barStart, barEnd) {
    return resyncEvents.some(ev => {
      if (ev.market && ev.market !== market) return false;
      if (ev.symbol && ev.symbol !== symbol) return false;
      return ev.atSec >= barStart && ev.atSec <= barEnd;
    });
  }

  function markResync({ market = null, symbol = null, at = now(), reason = 'resync' } = {}) {
    const atMs = typeof at === 'string' ? Date.parse(at) : Number(at);
    const atSec = Number.isFinite(atMs)
      ? (atMs > 1e12 ? Math.floor(atMs / 1000) : Math.floor(atMs))
      : Math.floor(now() / 1000);
    const event = { market, symbol, atSec, reason };
    resyncEvents.push(event);
    if (resyncEvents.length > resyncCap) {
      resyncEvents.splice(0, resyncEvents.length - resyncCap);
    }
    return event;
  }

  async function buildEngineSummary({ market, symbol, barStart, barEnd, resyncOccurred, holdRecommendation }) {
    const [barsRes, printsRes, depthRes, alertsRes] = await Promise.allSettled([
      callEngine(engine, 'bars.get', { market, symbol, interval: '5m', from: barStart, to: barEnd }),
      callEngine(engine, 'prints.get', { market, symbol }),
      callEngine(engine, 'depth.snapshot', { market, symbol }),
      callEngine(engine, 'alerts.get', {}),
    ]);

    const barsData = barsRes.status === 'fulfilled' ? barsRes.value : null;
    const printsData = printsRes.status === 'fulfilled' ? printsRes.value : null;
    const depthData = depthRes.status === 'fulfilled' ? depthRes.value : null;
    const alertsData = alertsRes.status === 'fulfilled' ? alertsRes.value : null;

    const bars = Array.isArray(barsData?.bars) ? barsData.bars : [];
    const latestBar = bars.at(-1) ?? null;
    const prints = Array.isArray(printsData?.prints) ? printsData.prints : [];
    const bids = Array.isArray(depthData?.bids) ? depthData.bids : [];
    const asks = Array.isArray(depthData?.asks) ? depthData.asks : [];
    const alertsList = Array.isArray(alertsData?.alerts)
      ? alertsData.alerts
      : (Array.isArray(alertsData) ? alertsData : []);
    const symbolAlerts = alertsList.filter(a => !a?.symbol || a.symbol === symbol);

    const quality = barsData?.quality ?? depthData?.quality ?? printsData?.quality ?? { mode: 'unavailable' };

    return {
      t: new Date(barEnd * 1000).toISOString(),
      market,
      symbol,
      barStart,
      barEnd,
      bar: latestBar,
      printsCount: prints.length,
      lastPrice: (Number.isFinite(latestBar?.close) && latestBar.close > 0)
        ? latestBar.close
        : ((Number.isFinite(prints.at(-1)?.price) && prints.at(-1).price > 0) ? prints.at(-1).price : null),
      depth: {
        bestBid: (Number.isFinite(Number(bids[0]?.[0])) && Number(bids[0]?.[0]) > 0) ? bids[0][0] : null,
        bestAsk: (Number.isFinite(Number(asks[0]?.[0])) && Number(asks[0]?.[0]) > 0) ? asks[0][0] : null,
        bidLevels: bids.length,
        askLevels: asks.length,
      },
      alertsCount: symbolAlerts.length,
      quality,
      resyncOccurred: Boolean(resyncOccurred),
      holdRecommendation: Boolean(holdRecommendation || resyncOccurred),
    };
  }

  async function runTick() {
    const nowMs = now();
    const items = resolveWatchlist();
    const created = [];

    for (const { market, symbol } of items) {
      const { barStart, barEnd } = computeLastClosedBar(nowMs, market);
      const key = summaryKey({ market, symbol, barStart, barEnd });
      if (summaryMap.has(key)) continue;

      const resyncFlag = hasResyncInWindow(market, symbol, barStart, barEnd);
      const ctx = {
        market,
        symbol,
        barStart,
        barEnd,
        resyncOccurred: resyncFlag,
        holdRecommendation: resyncFlag,
      };

      let rawSummary;
      if (typeof onGenerateSummary === 'function') {
        rawSummary = await onGenerateSummary(ctx);
      } else {
        rawSummary = await buildEngineSummary(ctx);
      }

      if (!rawSummary || typeof rawSummary !== 'object') continue;

      const finalResync = Boolean(resyncFlag || rawSummary.resyncOccurred);
      const summary = {
        ...rawSummary,
        market: rawSummary.market ?? market,
        symbol: rawSummary.symbol ?? symbol,
        barStart: rawSummary.barStart ?? barStart,
        barEnd: rawSummary.barEnd ?? barEnd,
        t: rawSummary.t ?? new Date((rawSummary.barEnd ?? barEnd) * 1000).toISOString(),
        resyncOccurred: finalResync,
        holdRecommendation: Boolean(finalResync || rawSummary.holdRecommendation),
      };

      rememberSummary(summary);
      if (summariesDir) {
        const dateStr = new Date(summary.barEnd * 1000).toISOString().slice(0, 10);
        const target = path.join(summariesDir, `${dateStr}.jsonl`);
        try {
          appendJsonlLine(target, summary);
        } catch (err) {
          const code = String(err?.code ?? '').toUpperCase();
          if (code === 'ENOSPC' || code === 'EDQUOT') {
            try { if (typeof onDiskFull === 'function') onDiskFull(err, 'summaries'); else prune(); } catch {}
            try { appendJsonlLine(target, summary); } catch {}
          } else {
            throw err;
          }
        }
      }
      created.push(summary);
    }

    if (summariesDir && created.length > 0) {
      const todayDate = new Date(nowMs).toISOString().slice(0, 10);
      writesSincePrune += created.length;
      if (lastPruneDate !== todayDate || writesSincePrune >= 12) {
        lastPruneDate = todayDate;
        writesSincePrune = 0;
        try { prune(); } catch {}
      }
    }

    return created;
  }

  function tick() {
    if (activeTick) return activeTick;
    activeTick = Promise.resolve()
      .then(() => runTick())
      .finally(() => {
        activeTick = null;
      });
    return activeTick;
  }

  function scheduleNextTick() {
    if (!running) return;
    const nowMs = now();
    const stepMs = FIVE_MIN_FRAME.seconds * 1000;
    const nextBoundaryMs = (Math.floor(nowMs / stepMs) + 1) * stepMs;
    const delayMs = Math.max(1, nextBoundaryMs + 200 - nowMs);
    timer = setTimeout(async () => {
      if (!running) return;
      try {
        await tick();
      } catch {
        // Keep scheduler alive on transient generation failures.
      }
      scheduleNextTick();
    }, delayMs);
    timer.unref?.();
  }

  function start() {
    if (running) return;
    running = true;
    scheduleNextTick();
  }

  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function listSummaries({ symbol, market, since = 0, limit = 50 } = {}) {
    const sinceSec = parseSinceCursor(since);
    const maxItems = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));

    const filtered = [];
    for (const item of summaryMap.values()) {
      if (symbol && item.symbol !== symbol) continue;
      if (market && item.market !== market) continue;
      if (Number(item.barEnd) > sinceSec) {
        filtered.push(item);
      }
    }

    filtered.sort((a, b) => {
      if (a.barEnd !== b.barEnd) return a.barEnd - b.barEnd;
      if (a.barStart !== b.barStart) return a.barStart - b.barStart;
      return String(a.symbol).localeCompare(String(b.symbol));
    });

    let summaries;
    if (filtered.length <= maxItems) {
      summaries = filtered;
    } else {
      const cutBarEnd = filtered[maxItems - 1].barEnd;
      if (filtered[maxItems].barEnd !== cutBarEnd) {
        summaries = filtered.slice(0, maxItems);
      } else {
        // Avoid splitting a shared barEnd group across pages; fall back to the full group if it exceeds maxItems.
        let end = maxItems - 1;
        while (end > 0 && filtered[end - 1].barEnd === cutBarEnd) {
          end -= 1;
        }
        if (end > 0) {
          summaries = filtered.slice(0, end);
        } else {
          let groupEnd = maxItems;
          while (groupEnd < filtered.length && filtered[groupEnd].barEnd === cutBarEnd) {
            groupEnd += 1;
          }
          summaries = filtered.slice(0, groupEnd);
        }
      }
    }
    const nextCursor = summaries.length > 0 ? summaries[summaries.length - 1].barEnd : sinceSec;
    return { summaries, nextCursor };
  }

  function appendJournal(entry) {
    const validated = validateJournalEntry(entry, now);
    const dateStr = validated.t.slice(0, 10);
    if (journalDir) {
      const target = path.join(journalDir, `${dateStr}.jsonl`);
      try {
        appendJsonlLine(target, validated);
      } catch (err) {
        const code = String(err?.code ?? '').toUpperCase();
        if ((code === 'ENOSPC' || code === 'EDQUOT') && typeof onDiskFull === 'function') {
          try { onDiskFull(err, 'journal'); } catch {}
          appendJsonlLine(target, validated);
        } else {
          throw err;
        }
      }
    } else {
      const list = inMemoryJournal.get(dateStr) ?? [];
      list.push(validated);
      inMemoryJournal.set(dateStr, list);
    }
    return validated;
  }

  function readJournal({ date, limit = 100 } = {}) {
    const targetDate = date ?? new Date(now()).toISOString().slice(0, 10);
    if (typeof targetDate !== 'string' || !DATE_RE.test(targetDate)) {
      throw validationError('date는 YYYY-MM-DD 형식이어야 합니다.');
    }
    const maxItems = Math.max(1, Math.min(5000, Math.floor(Number(limit) || 100)));
    const entries = journalDir
      ? readJsonlFile(path.join(journalDir, `${targetDate}.jsonl`))
      : [...(inMemoryJournal.get(targetDate) ?? [])];
    return entries.slice(-maxItems);
  }

  function prune() {
    // Strictly prunes ONLY auto-generated summaries/; NEVER touches user journal/.
    if (!summariesDir || !fs.existsSync(summariesDir)) {
      return { deletedFiles: 0, freedBytes: 0, compressedFiles: 0, totalBytes: 0 };
    }
    const nowMs = now();
    const todayDate = new Date(nowMs).toISOString().slice(0, 10);
    const cutoffDate = new Date(nowMs - keepDays * 86_400_000).toISOString().slice(0, 10);
    let deletedFiles = 0;
    let freedBytes = 0;
    let compressedFiles = 0;
    let names = [];
    try { names = fs.readdirSync(summariesDir); } catch { return { deletedFiles: 0, freedBytes: 0, compressedFiles: 0, totalBytes: 0 }; }
    const kept = [];
    let totalBytes = 0;
    for (const name of names) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/.exec(name);
      if (!m) continue;
      const date = m[1];
      let filePath = path.join(summariesDir, name);
      let isGz = Boolean(m[2]);
      let size = 0;
      let mtimeMs = 0;
      try { const st = fs.statSync(filePath); size = st.size; mtimeMs = st.mtimeMs; } catch { continue; }
      if (date < cutoffDate) {
        try { fs.unlinkSync(filePath); deletedFiles += 1; freedBytes += size; continue; } catch {}
      }
      if (!isGz && date < todayDate) {
        const gzPath = `${filePath}.gz`;
        const tmpPath = `${gzPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        try {
          const raw = fs.readFileSync(filePath);
          const gz = zlib.gzipSync(raw);
          fs.writeFileSync(tmpPath, gz);
          fs.renameSync(tmpPath, gzPath);
          fs.unlinkSync(filePath);
          compressedFiles += 1;
          freedBytes += Math.max(0, raw.length - gz.length);
          filePath = gzPath;
          size = gz.length;
          isGz = true;
        } catch {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        }
      }
      kept.push({ date, filePath, size, mtimeMs, isToday: date === todayDate });
      totalBytes += size;
    }
    if (totalBytes > maxBytes) {
      kept.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.mtimeMs - b.mtimeMs));
      for (const f of kept) {
        if (totalBytes <= maxBytes) break;
        if (f.isToday) continue;
        try {
          fs.unlinkSync(f.filePath);
          totalBytes -= f.size;
          deletedFiles += 1;
          freedBytes += f.size;
        } catch {}
      }
    }
    return { deletedFiles, freedBytes, compressedFiles, totalBytes };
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

  return {
    start,
    stop,
    tick,
    prune,
    setLimits,
    markResync,
    listSummaries,
    appendJournal,
    readJournal,
    validateJournalEntry: entry => validateJournalEntry(entry, now),
  };
}
