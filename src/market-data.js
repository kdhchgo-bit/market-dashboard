import { CandleBuilder } from 'openalgo-charts';
import { computeFootprint, createTradeClassifier, FootprintAggregator } from 'openalgo-charts/profile';
import { deskClient } from './desk-client.js';
import { markets, timeframe, candleStart } from './markets.js';
import { formatUserError, stripErrorNoise } from './error-format.js';

const krIdPattern = /^(\d{4}-\d{2}-\d{2})-(\d+)$/;

const isNumericId = v => typeof v === 'bigint'
  || (typeof v === 'number' && Number.isInteger(v))
  || (typeof v === 'string' && /^\d+$/.test(v));

export function compareIds(a, b) {
  if (isNumericId(a) && isNumericId(b)) {
    const ba = BigInt(a), bb = BigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const ma = krIdPattern.exec(a), mb = krIdPattern.exec(b);
    if (ma && mb) {
      if (ma[1] !== mb[1]) return ma[1] < mb[1] ? -1 : 1;
      const ba = BigInt(ma[2]), bb = BigInt(mb[2]);
      return ba < bb ? -1 : ba > bb ? 1 : 0;
    }
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function isIdGap(nextId, prevId) {
  if (nextId == null || prevId == null) return false;
  if (isNumericId(nextId) && isNumericId(prevId)) return BigInt(nextId) > BigInt(prevId) + 1n;
  return nextId > prevId + 1;
}

export function priceStep(market, price) {
  if (market === 'kr') return price < 2000 ? 1 : price < 5000 ? 5 : price < 20000 ? 10 : price < 50000 ? 50 : price < 200000 ? 100 : price < 500000 ? 500 : 1000;
  if (markets[market].group === 'crypto') return 10 ** (Math.floor(Math.log10(price)) - 3);
  return price >= 1 ? 0.01 : 0.0001;
}

// Regroup only the price rows. Trade count and intrabar delta extrema come from the original tape.
export function groupRows(bar, multiplier) {
  if (multiplier === 1) return bar;
  const sides = [];
  for (const { price, bidVol, askVol } of bar.cells) {
    if (bidVol) sides.push({ price, qty: bidVol, side: 'bid' });
    if (askVol) sides.push({ price, qty: askVol, side: 'ask' });
  }
  const { cells, rowSize } = computeFootprint(bar.time, sides, bar.rowSize, multiplier);
  return { ...bar, cells, rowSize };
}

// A snapshot can contain several identical trades in one second. Preserve their multiplicity.
export function unseenPrints(rows, cursor) {
  const counts = new Map();
  return rows.filter(t => {
    if (t.time < cursor.time) return false;
    if (t.time > cursor.time) { cursor.time = t.time; cursor.counts.clear(); counts.clear(); }
    const key = t.price + '/' + t.qty;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if ((cursor.counts.get(key) ?? 0) >= count) return false;
    cursor.counts.set(key, count);
    return true;
  });
}

export function createMarketFeed({ access = {}, client = deskClient, onFootprints, onStatus, onHistory, onQuality, onBarChanged, onDepth, onBackfillStatus, lookbackBars = 260, useEngineFootprint = false, shouldBackfill = () => true, shouldCancelEngineBackfill = () => true } = {}) {
  const MAX_RAW_TICKS = 50_000;
  let key, session, receiver, resync, candles, aggregator, classify, frame, backfillScope, activeBackfill, currentReq;
  let footprints = [], rawTicks = [], lastTime, lastPrintId, historyLoaded, selection, lastBackfillReason;
  const oiByBarTime = new Map();
  const MAX_OI_BAR_CACHE = 2000;
  const keyOf = r => [r.exchange, r.symbol, r.interval].join('/');

  function recordBarOi(bar) {
    if (!bar || typeof bar.time !== 'number' || !Number.isFinite(bar.oi)) return;
    oiByBarTime.set(bar.time, bar.oi);
    if (oiByBarTime.size > MAX_OI_BAR_CACHE) {
      const oldest = oiByBarTime.keys().next().value;
      if (oldest !== undefined) oiByBarTime.delete(oldest);
    }
  }

  function preserveBarOi(bar) {
    if (!bar || typeof bar !== 'object') return bar;
    if (Number.isFinite(bar.oi)) {
      recordBarOi(bar);
      return bar;
    }
    const knownOi = oiByBarTime.get(bar.time);
    return Number.isFinite(knownOi) ? { ...bar, oi: knownOi } : bar;
  }

  function cancelActiveBackfill() {
    backfillScope?.abort();
    backfillScope = undefined;
    activeBackfill = undefined;
    if (!currentReq?.exchange || !currentReq?.symbol) return;
    const allowEngineCancel = typeof shouldCancelEngineBackfill === 'function'
      ? Boolean(shouldCancelEngineBackfill({ market: currentReq.exchange, symbol: currentReq.symbol }))
      : Boolean(shouldCancelEngineBackfill);
    if (!allowEngineCancel) return;
    Promise.resolve(client.cancelBackfill?.({ market: currentReq.exchange, symbol: currentReq.symbol })).catch(() => {});
  }

  function emitBackfillStatus(raw, market = currentReq?.exchange) {
    if (!raw || typeof raw !== 'object') return;
    const meta = (raw.backfill && typeof raw.backfill === 'object') ? raw.backfill : raw;
    const progress = Number.isFinite(meta.progress)
      ? meta.progress
      : (Number.isFinite(raw.progress) ? raw.progress : 0);
    const fetchedTicks = Number.isFinite(meta.fetchedTicks)
      ? meta.fetchedTicks
      : (Number.isFinite(raw.fetchedTicks) ? raw.fetchedTicks : 0);
    const coveredFrom = Number.isFinite(meta.coveredFrom)
      ? meta.coveredFrom
      : (Number.isFinite(raw.coveredFrom) ? raw.coveredFrom : null);
    const coveredTo = Number.isFinite(meta.coveredTo)
      ? meta.coveredTo
      : (Number.isFinite(raw.coveredTo) ? raw.coveredTo : null);
    const partialRanges = Array.isArray(meta.partialRanges)
      ? meta.partialRanges
      : (Array.isArray(raw.partialRanges) ? raw.partialRanges : []);
    const sampleOnly = Boolean(market === 'kr' || market === 'us' || raw.sampleOnly || meta.sampleOnly);
    const reason = meta.reason ?? raw.reason ?? meta.note ?? raw.note;
    const error = meta.error ?? raw.error;
    const barsWithData = Number.isFinite(meta.barsWithData)
      ? meta.barsWithData
      : (Number.isFinite(raw.barsWithData) ? raw.barsWithData : undefined);
    const expectedBars = Number.isFinite(meta.expectedBars)
      ? meta.expectedBars
      : (Number.isFinite(raw.expectedBars) ? raw.expectedBars : undefined);
    const missingBars = Number.isFinite(meta.missingBars)
      ? meta.missingBars
      : (Number.isFinite(raw.missingBars) ? raw.missingBars : undefined);
    const rateLimited = Boolean(meta.rateLimited ?? raw.rateLimited);
    const retryAfterMs = Number.isFinite(meta.retryAfterMs)
      ? meta.retryAfterMs
      : (Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : undefined);
    const etaMs = Number.isFinite(meta.etaMs)
      ? meta.etaMs
      : (Number.isFinite(raw.etaMs) ? raw.etaMs : (Number.isFinite(meta.remainingMs) ? meta.remainingMs : undefined));
    const phase = meta.phase ?? raw.phase;
    const stateVal = meta.state ?? raw.state ?? 'idle';
    const weightLimitPerMin = Number.isFinite(meta.weightLimitPerMin)
      ? meta.weightLimitPerMin
      : (Number.isFinite(raw.weightLimitPerMin) ? raw.weightLimitPerMin : undefined);
    const cleared = stateVal === 'completed' || stateVal === 'cancelled';
    onBackfillStatus?.({
      ...meta,
      state: stateVal,
      ...(phase ? { phase } : {}),
      progress,
      fetchedTicks,
      coveredFrom,
      coveredTo,
      partialRanges,
      sampleOnly,
      ...(weightLimitPerMin !== undefined ? { weightLimitPerMin } : {}),
      ...(barsWithData !== undefined ? { barsWithData } : {}),
      ...(expectedBars !== undefined ? { expectedBars } : {}),
      ...(missingBars !== undefined ? { missingBars } : {}),
      rateLimited: cleared ? false : rateLimited,
      ...(cleared ? { retryAfterMs: 0 } : (retryAfterMs !== undefined ? { retryAfterMs } : {})),
      ...(etaMs !== undefined ? { etaMs, remainingMs: etaMs } : {}),
      ...(reason ? { reason } : {}),
      ...(error ? { error } : {}),
    });
    if (error) {
      onStatus?.(`${markets[market]?.name ?? market} · 백필 오류: ${error}`);
    } else if (reason && reason !== lastBackfillReason) {
      lastBackfillReason = reason;
      onStatus?.(`${markets[market]?.name ?? market} · 풋프린트: ${reason}`);
    } else if (!reason && stateVal === 'running' && Number.isFinite(etaMs) && etaMs >= 2000) {
      const sec = Math.max(1, Math.ceil(etaMs / 1000));
      const etaMsg = `백필 수신 중 (약 ${sec}초 남음)`;
      if (etaMsg !== lastBackfillReason) {
        lastBackfillReason = etaMsg;
        onStatus?.(`${markets[market]?.name ?? market} · 풋프린트: ${etaMsg}`);
      }
    }
  }

  async function requestBackfill({ from, to, priorityFrom, visibleFrom, visibleTo } = {}) {
    if (!currentReq?.symbol || !Object.hasOwn(markets, currentReq.exchange) || !frame?.seconds) return null;
    if (typeof client.backfillFootprint !== 'function') return null;
    const resolvedTo = to != null ? Math.floor(to) : Math.ceil(Date.now() / 1000);
    const resolvedFrom = from != null ? Math.floor(from) : Math.max(0, resolvedTo - frame.seconds * lookbackBars);
    const hasExplicitPriority = priorityFrom != null || visibleFrom != null || visibleTo != null;
    const visFromVal = visibleFrom != null && Number.isFinite(Number(visibleFrom)) ? Math.floor(Number(visibleFrom)) : null;
    const visToVal = visibleTo != null && Number.isFinite(Number(visibleTo)) ? Math.floor(Number(visibleTo)) : null;
    if (
      activeBackfill &&
      activeBackfill.key === key &&
      activeBackfill.from <= resolvedFrom &&
      activeBackfill.to >= resolvedTo &&
      (!hasExplicitPriority || (activeBackfill.visibleFrom === visFromVal && activeBackfill.visibleTo === visToVal))
    ) {
      return activeBackfill.promise;
    }
    const prevScope = backfillScope;
    const nextScope = new AbortController();
    backfillScope = nextScope;
    const { signal } = nextScope;
    const defaultPriorityBars = Math.min(lookbackBars, 30);
    const resolvedPriorityFrom = priorityFrom != null && Number.isFinite(Number(priorityFrom))
      ? Math.max(resolvedFrom, Math.min(resolvedTo, Math.floor(Number(priorityFrom))))
      : (visibleFrom == null && visibleTo == null
        ? Math.max(resolvedFrom, resolvedTo - frame.seconds * defaultPriorityBars)
        : undefined);
    const params = {
      market: currentReq.exchange,
      symbol: currentReq.symbol,
      interval: currentReq.interval,
      from: resolvedFrom,
      to: resolvedTo,
    };
    if (resolvedPriorityFrom != null) params.priorityFrom = resolvedPriorityFrom;
    if (visibleFrom != null && Number.isFinite(Number(visibleFrom))) params.visibleFrom = Math.floor(Number(visibleFrom));
    if (visibleTo != null && Number.isFinite(Number(visibleTo))) params.visibleTo = Math.floor(Number(visibleTo));
    const reqKey = key;
    const entry = { key: reqKey, from: resolvedFrom, to: resolvedTo, visibleFrom: visFromVal, visibleTo: visToVal, promise: null };
    // Start the new RPC before aborting the previous scope so the engine coalesces & reprioritizes in place.
    const pendingRpc = client.backfillFootprint(params, { signal });
    prevScope?.abort();
    const run = (async () => {
      try {
        const result = await pendingRpc;
        if (signal.aborted || key !== reqKey) return null;
        if (result && typeof result === 'object') {
          if (Array.isArray(result.bars) && result.bars.length > 0) {
            const byTime = new Map();
            for (const bar of footprints) {
              if (bar && Number.isFinite(bar.time)) byTime.set(bar.time, bar);
            }
            let changed = false;
            for (const bar of result.bars) {
              if (!bar || !Number.isFinite(bar.time)) continue;
              const prev = byTime.get(bar.time);
              if (!prev) {
                byTime.set(bar.time, bar);
                changed = true;
              } else {
                const prevPartial = Boolean(prev.partial);
                const nextPartial = Boolean(bar.partial);
                const prevTrades = Number.isFinite(prev.tradeCount) ? prev.tradeCount : (Array.isArray(prev.cells) ? prev.cells.length : 0);
                const nextTrades = Number.isFinite(bar.tradeCount) ? bar.tradeCount : (Array.isArray(bar.cells) ? bar.cells.length : 0);
                if ((prevPartial && !nextPartial) || (!nextPartial && nextTrades >= prevTrades && (nextTrades > prevTrades || prev !== bar))) {
                  byTime.set(bar.time, bar);
                  changed = true;
                }
              }
            }
            if (changed) {
              footprints = [...byTime.values()].sort((a, b) => a.time - b.time);
              onFootprints?.(footprints);
            }
          }
          if (result.state != null || result.progress != null || result.backfill) {
            emitBackfillStatus(result, currentReq.exchange);
          } else if (result.reason && result.reason !== lastBackfillReason) {
            lastBackfillReason = result.reason;
            onStatus?.(`${markets[currentReq.exchange]?.name ?? currentReq.exchange} · 풋프린트: ${result.reason}`);
          }
        }
        return result;
      } finally {
        if (activeBackfill === entry) activeBackfill = undefined;
      }
    })();
    entry.promise = run;
    activeBackfill = entry;
    return run;
  }

  function addPrint(tick, req) {
    if (tick.time < lastTime) return;
    if (tick.id != null && lastPrintId != null && compareIds(tick.id, lastPrintId) <= 0) return;
    if (tick.id != null) lastPrintId = tick.id;
    lastTime = tick.time;
    tick.side ??= classify(tick);
    rawTicks.push({ ...tick });
    if (rawTicks.length > MAX_RAW_TICKS + 1024) {
      rawTicks = rawTicks.slice(-MAX_RAW_TICKS);
    }
    aggregator ??= new FootprintAggregator({ mode: 'interval', seconds: 1 }, tick.tickSize ?? priceStep(req.exchange, tick.price));
    const { bar } = aggregator.onTick({ ...tick, time: candleStart(frame, tick.time, req.exchange) });
    if (footprints.at(-1)?.time === bar.time) footprints[footprints.length - 1] = bar;
    else footprints.push(bar);
    if (footprints.length > 650) footprints.shift();
  }

  function select(req) {
    if (key === keyOf(req)) return false;
    cancelActiveBackfill();
    session?.close();
    session = receiver = resync = candles = aggregator = undefined;
    const symbolChanged = !currentReq || currentReq.exchange !== req.exchange || currentReq.symbol !== req.symbol;
    key = keyOf(req);
    currentReq = { exchange: req.exchange, symbol: req.symbol, interval: req.interval };
    selection = req.exchange;
    frame = timeframe(req.interval);
    classify = createTradeClassifier('quote');
    lastTime = -Infinity;
    lastPrintId = undefined;
    historyLoaded = false;
    lastBackfillReason = undefined;
    footprints = [];
    oiByBarTime.clear();
    if (symbolChanged) rawTicks = [];
    onFootprints?.(footprints);
    const allowBackfill = typeof shouldBackfill === 'function' ? Boolean(shouldBackfill()) : Boolean(shouldBackfill);
    if (useEngineFootprint && allowBackfill && typeof client.backfillFootprint === 'function' && currentReq.symbol && Object.hasOwn(markets, currentReq.exchange) && frame?.seconds) {
      void requestBackfill().catch(() => {});
    }
    return true;
  }

  function stop() {
    cancelActiveBackfill();
    session?.close();
    session = receiver = resync = candles = aggregator = classify = frame = undefined;
    key = undefined;
    currentReq = undefined;
    selection = undefined;
    lastTime = -Infinity;
    lastPrintId = undefined;
    historyLoaded = false;
    lastBackfillReason = undefined;
    footprints = [];
    rawTicks = [];
    oiByBarTime.clear();
  }

  async function reaggregateFootprint({ nextInterval, rowSize, tickSize, rowTicks, targetRows } = {}) {
    if (!currentReq?.symbol || !Object.hasOwn(markets, currentReq.exchange)) return null;
    if (useEngineFootprint && typeof client.call === 'function') {
      const requestKey = key;
      const res = await client.call('footprint.reaggregate', {
        market: currentReq.exchange,
        symbol: currentReq.symbol,
        interval: currentReq.interval,
        nextInterval: nextInterval ?? currentReq.interval,
        ...(rowSize != null ? { rowSize } : {}),
        ...(tickSize != null ? { tickSize } : {}),
        ...(rowTicks != null ? { rowTicks } : {}),
        ...(targetRows != null ? { targetRows } : {}),
      });
      if (!requestKey || key !== requestKey) return null;
      if (Array.isArray(res?.bars)) {
        footprints = res.bars;
        onFootprints?.(footprints);
      }
      return res;
    }
    return null;
  }

  return {
    select,
    stop,
    requestBackfill,
    cancelBackfill: cancelActiveBackfill,
    reaggregateFootprint,
    getRawTicks() {
      return rawTicks.length > MAX_RAW_TICKS
        ? rawTicks.slice(-MAX_RAW_TICKS)
        : rawTicks.slice();
    },
    async searchSymbols({ query, signal }) {
      return client.search({ market: selection ?? 'crypto', q: query }, { signal });
    },
    async getBars(req) {
      const to = Math.floor(req.to ?? Date.now() / 1000), period = timeframe(req.interval)?.seconds;
      if (!req?.symbol || !Object.hasOwn(markets, req.exchange) || !period) return [];
      if (keyOf(req) !== key) select(req);
      const start = Math.max(0, Math.floor(req.from ?? to - period * 260));
      const current = keyOf(req);
      // An initial stock chart should open on the most recent session, including after a weekend.
      const first = !historyLoaded && markets[req.exchange]?.group !== 'crypto' && Math.abs(Date.now() / 1000 - to) < 900;
      const from = first ? Math.max(0, start - 7 * 86400, req.interval === '1m' ? to - 7 * 86400 + 60 : 0) : start;
      const reply = await client.getBars(
        { market: req.exchange, symbol: req.symbol, interval: req.interval, from, to },
        { signal: req.signal },
      );
      const data = reply?.bars ?? [];
      const bars = first ? data.slice(-Math.max(1, Math.ceil((to - start) / period))) : data;
      if (key === current) {
        for (const b of bars) recordBarOi(b);
        if (bars.length) historyLoaded = true;
        onHistory?.(reply?.source ?? '', bars.at(-1), reply?.tick ?? 0, reply?.quality);
        onQuality?.(reply?.quality);
      }
      return bars;
    },
    subscribeBars(req, publish, { seedFrom, onResync } = {}) {
      if (!req?.symbol || !Object.hasOwn(markets, req.exchange) || !timeframe(req.interval)) return () => {};
      if (keyOf(req) !== key) select(req);
      receiver = publish;
      resync = onResync;
      const release = () => {
        if (receiver === publish) {
          cancelActiveBackfill();
          session?.close();
          session = receiver = undefined;
        }
      };
      if (seedFrom) recordBarOi(seedFrom);
      if (session) {
        if (seedFrom && candles && !candles.reconcile(seedFrom) && seedFrom.time > (candles.current()?.time ?? -Infinity)) candles.seed(seedFrom);
        return release;
      }
      const market = req.exchange;
      const scope = new AbortController();
      const { signal } = scope;
      let timer, subHandle;
      session = { close() { scope.abort(); subHandle?.close(); clearTimeout(timer); } };
      if (useEngineFootprint && typeof client.subscribeFootprint === 'function') {
        candles = new CandleBuilder({ intervalSec: frame.seconds, lateTickPolicy: 'dropOlderThanPrevBar',
          bucketStart: t => candleStart(frame, t, market) });
        if (seedFrom) candles.seed(seedFrom);
        let opened = false;
        subHandle = client.subscribeFootprint({ market, symbol: req.symbol, interval: req.interval }, {
          onOpen() {
            if (signal.aborted) return;
            if (opened) {
              resync?.();
              const allowBackfill = typeof shouldBackfill === 'function' ? Boolean(shouldBackfill()) : Boolean(shouldBackfill);
              if (allowBackfill && typeof client.backfillFootprint === 'function') {
                void requestBackfill().catch(() => {});
              }
            }
            opened = true;
          },
          onFootprint(ev) {
            if (signal.aborted || !ev) return;
            if (ev.type === 'backfill' || ev.backfill) {
              emitBackfillStatus(ev, market);
            }
            if (Array.isArray(ev.bars)) {
              footprints = ev.bars;
              onFootprints?.(footprints);
            } else if (Array.isArray(ev.changedBars) && ev.changedBars.length > 0) {
              const next = footprints.slice();
              for (let i = 0; i < ev.changedBars.length; i++) {
                const bar = ev.changedBars[i];
                if (!bar || !Number.isFinite(bar.time)) continue;
                let replaced = false;
                for (let j = next.length - 1; j >= 0; j--) {
                  if (next[j].time === bar.time) {
                    next[j] = bar;
                    replaced = true;
                    break;
                  }
                  if (next[j].time < bar.time) {
                    next.splice(j + 1, 0, bar);
                    replaced = true;
                    break;
                  }
                }
                if (!replaced) next.unshift(bar);
              }
              if (next.length > 2000) next.splice(0, next.length - 2000);
              footprints = next;
              onFootprints?.(footprints);
            }
            if (ev.barUpdate?.bar) {
              const { provisional } = ev.barUpdate;
              const bar = preserveBarOi(ev.barUpdate.bar);
              if (candles && !candles.reconcile(bar) && bar.time > (candles.current()?.time ?? -Infinity)) {
                candles.seed(bar);
              }
              receiver?.(bar, { provisional });
              onBarChanged?.(bar);
            }
          },
          onDepth(book) {
            if (!signal.aborted) onDepth?.(book);
          },
          onQuality(q) {
            if (!signal.aborted) onQuality?.(q);
          },
          onStatus(event) {
            if (signal.aborted) return;
            const raw = typeof event === 'string' ? event : (event?.message ?? '');
            onStatus?.(raw ? formatUserError(raw, raw) : '');
          },
          onUnavailable(event) {
            if (signal.aborted) return;
            const note = formatUserError(event?.message, '실시간 체결을 사용할 수 없습니다.');
            onQuality?.({ mode: 'unavailable', note });
            onStatus?.(markets[market].name + ' · ' + note);
          },
          onError(error) {
            if (!signal.aborted) onStatus?.(markets[market].name + ' · ' + formatUserError(error, '체결 오류'));
          },
          onClose(event) {
            if (signal.aborted) return;
            if (event?.recoverable) {
              const rateLimited = event?.reason && /제한|한도|429|rate[\s_-]*limit/i.test(event.reason);
              onStatus?.(rateLimited ? formatUserError(event.reason, '요청 한도 대기 중') : markets[market].name + ' · 체결 재연결 중');
            } else if (event?.reason) {
              onStatus?.(markets[market].name + ' · ' + formatUserError(event.reason, '연결이 종료되었습니다.'));
            }
          },
        });
        return release;
      }
      const crypto = markets[market].group === 'crypto';
      if (!crypto && !access[market]) {
        const cursor = { time: -Infinity, counts: new Map() };
        const korean = market === 'kr';
        const fallbackSource = korean ? '매일경제 지연 체결 표본' : 'Nasdaq 최근 체결 표본';
        let previous, side;
        const poll = async () => {
          try {
            const reply = await client.getPrints({ market, symbol: req.symbol }, { signal });
            if (signal.aborted) return;
            const rows = reply?.prints ?? [];
            const source = reply?.source || fallbackSource;
            if (reply?.quality) onQuality?.(reply.quality);
            const fresh = korean ? rows.filter(t => !previous || compareIds(t.id, previous.id) > 0) : unseenPrints(rows, cursor);
            if (fresh.length && previous && !korean && !rows.some(t => t.time === previous.time && t.price === previous.price && t.qty === previous.qty)) {
              previous = side = undefined;
            }
            for (const tick of fresh) {
              if (korean && previous && (tick.id.slice(0, 10) !== previous.id.slice(0, 10) ||
                  Number(tick.id.slice(11)) - Number(previous.id.slice(11)) !== tick.qty)) previous = side = undefined;
              if (previous && tick.price !== previous.price) side = tick.price > previous.price ? 'ask' : 'bid';
              previous = tick;
              if (side) addPrint({ ...tick, side }, req);
            }
            onFootprints(footprints);
            const last = rows.at(-1);
            onStatus(last ? source + ' ' + rows.length + '건 · 가격으로 방향 추정 · 미분류 제외 · ' + new Date(last.time * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) + ' KST' : source + ' · 공개 체결 없음');
          } catch (e) { if (!signal.aborted) onStatus('공개 체결 조회 실패 · ' + (stripErrorNoise(e?.message) || '잠시 후 다시 시도하세요.')); }
          if (!signal.aborted) { timer = setTimeout(() => { resync?.(); void poll(); }, 30000); timer?.unref?.(); }
        };
        void poll();
        return release;
      }
      candles = new CandleBuilder({ intervalSec: frame.seconds, lateTickPolicy: 'dropOlderThanPrevBar',
        bucketStart: t => candleStart(frame, t, market) });
      if (seedFrom) candles.seed(seedFrom);
      let opened = false, pending, lastLiveId;
      let lastLiveTime = -Infinity;
      let recovery = 0, coverage = '';
      function restartFootprint() {
        footprints = [];
        rawTicks = [];
        aggregator = undefined;
        coverage = ' · 체결 공백 이후 재집계';
        onStatus(markets[market].name + coverage);
      }
      async function recoverTrades(buffer = []) {
        const attempt = ++recovery;
        const previousId = lastPrintId;
        pending = buffer;
        let recent = [];
        try {
          const query = previousId != null
            ? { market, symbol: req.symbol, since: String(previousId) }
            : { market, symbol: req.symbol };
          const reply = await client.getPrints(query, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
          recent = reply?.prints ?? [];
        } catch { /* Live prints still arrive when the recent-trades service is unavailable. */ }
        if (signal.aborted || attempt !== recovery) return;
        const ticks = recent.concat(pending).sort((a, b) => a.time - b.time || (a.id != null && b.id != null ? compareIds(a.id, b.id) : 0));
        pending = undefined;
        if (market === 'upbit' && previousId != null && ticks.length && !ticks.some(t => t.id != null && compareIds(t.id, previousId) <= 0)) restartFootprint();
        for (const tick of ticks) {
          if (market !== 'upbit' && isIdGap(tick.id, lastPrintId)) restartFootprint();
          addPrint(tick, req);
        }
        onFootprints(footprints);
      }
      subHandle = client.subscribeTrades({ market, symbol: req.symbol }, {
        onOpen() {
          if (signal.aborted) return;
          if (opened) resync?.();
          opened = true;
          if (crypto) void recoverTrades(pending);
        },
        onTrades(items = [], meta) {
          if (signal.aborted) return;
          if (meta?.resyncRequired) restartFootprint();
          for (const tick of items) {
            if (tick.time < lastLiveTime || (tick.id != null && lastLiveId != null && compareIds(tick.id, lastLiveId) <= 0)) continue;
            lastLiveTime = tick.time;
            lastLiveId = tick.id;
            if (pending) pending.push(tick);
            else if (crypto && market !== 'upbit' && isIdGap(tick.id, lastPrintId) && !meta?.resyncRequired) {
              void recoverTrades([tick]);
            } else if (tick.time >= lastTime) {
              addPrint(tick, req);
            }
            const update = candles.onTick({ time: tick.time, price: tick.price, ltq: tick.qty });
            if (update) {
              const bar = preserveBarOi(update.bar);
              receiver?.(bar, { provisional: update.provisional });
              onBarChanged?.(bar);
            }
          }
          if (!pending && items.length) onFootprints(footprints);
        },
        onDepth(book) {
          if (!signal.aborted) onDepth?.(book);
        },
        onStatus(event) {
          if (signal.aborted) return;
          const raw = event?.message ?? '';
          onStatus?.((raw ? formatUserError(raw, raw) : '') + coverage);
        },
        onUnavailable(event) {
          if (signal.aborted) return;
          const note = formatUserError(event?.message, '실시간 체결을 사용할 수 없습니다.');
          onQuality?.({ mode: 'unavailable', note });
          onStatus?.(markets[market].name + ' · ' + note);
        },
        onError(error) {
          if (!signal.aborted) onStatus?.(markets[market].name + ' · ' + formatUserError(error, '체결 오류'));
        },
        onClose(event) {
          if (signal.aborted) return;
          if (event?.recoverable) {
            const rateLimited = event?.reason && /제한|한도|429|rate[\s_-]*limit/i.test(event.reason);
            onStatus?.(rateLimited ? formatUserError(event.reason, '요청 한도 대기 중') : markets[market].name + ' · 체결 재연결 중');
          } else if (event?.reason) {
            onStatus?.(markets[market].name + ' · ' + formatUserError(event.reason, '연결이 종료되었습니다.'));
          }
        },
      });
      return release;
    },
  };
}
