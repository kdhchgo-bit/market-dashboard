import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';
import { resample } from '../feeds/public-prices.mjs';
import { maekyungTrades, parseUpbit } from '../feeds/public-trades.mjs';
import { screenCutoff, screenValues } from '../feeds/screener.mjs';
import { timeframe } from '../src/markets.js';
import { bookToBuckets, bookToColumn } from '../vendor/open-dom-heatmap/book.js';

const BASE_SEC = 1795608000; // 2026-11-25T12:00:00Z
const roundMs = value => Number(value.toFixed(3));

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sha256(parts) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(String(part)).update('\n');
  return hash.digest('hex').slice(0, 16);
}

function buildMinuteBars(count, seed, basePrice = 95000) {
  const rand = createPrng(seed);
  const bars = new Array(count);
  let close = basePrice;
  for (let i = 0; i < count; i++) {
    const open = close;
    const delta = (rand() - 0.495) * (basePrice * 0.002);
    close = Math.max(100, Number((open + delta).toFixed(2)));
    const high = Number((Math.max(open, close) + rand() * (basePrice * 0.0007)).toFixed(2));
    const low = Number((Math.min(open, close) - rand() * (basePrice * 0.0007)).toFixed(2));
    const volume = Number((10 + rand() * 500).toFixed(4));
    bars[i] = { time: BASE_SEC + i * 60, open, high, low, close, volume };
  }
  return bars;
}

function buildScreenerCandles(symbolsCount, barCount, seedBase = 0x44d5e6f7) {
  const series = new Array(symbolsCount);
  const bucket = BASE_SEC + (barCount - 1) * 3600;
  for (let s = 0; s < symbolsCount; s++) {
    const rand = createPrng(seedBase + s * 97);
    const bars = new Array(barCount);
    let close = 100 + s * 5;
    for (let i = 0; i < barCount; i++) {
      close = Math.max(1, Number((close * (1 + (rand() - 0.49) * 0.03)).toFixed(4)));
      const volume = Number((1000 + rand() * 9000).toFixed(2));
      bars[i] = { time: BASE_SEC + i * 3600, close, volume };
    }
    series[s] = bars;
  }
  return { series, bucket };
}

function buildOrderBookLevels(levelsPerSide, mid = 95000, step = 10, seed = 0x55e6f708) {
  const rand = createPrng(seed);
  const bids = new Array(levelsPerSide);
  const asks = new Array(levelsPerSide);
  for (let i = 0; i < levelsPerSide; i++) {
    bids[i] = [mid - (i + 1) * step, Number((0.2 + rand() * 12).toFixed(4))];
    asks[i] = [mid + (i + 1) * step, Number((0.2 + rand() * 12).toFixed(4))];
  }
  return { bids, asks };
}

function buildUpbitPayload(count) {
  const rand = createPrng(0x11a2b3c4);
  const rows = [];
  let price = 132000000;
  const seqBase = 1795608000000000000n;
  for (let i = count - 1; i >= 0; i--) {
    price += Math.round((rand() - 0.5) * 4) * 1000;
    const qty = Number((0.005 + rand() * 0.25).toFixed(6));
    const tsMs = (BASE_SEC + Math.floor(i / 4)) * 1000 + (i % 4) * 250;
    const seq = (seqBase + BigInt(i + 1)).toString();
    const askBid = rand() > 0.48 ? 'BID' : 'ASK';
    rows.push(
      `{"market":"KRW-BTC","timestamp":${tsMs},"trade_price":${price},"trade_volume":${qty},"ask_bid":"${askBid}","sequential_id":${seq}}`,
    );
  }
  return '[' + rows.join(',') + ']';
}

function buildMaekyungHtml(isin, day, count) {
  const rand = createPrng(0x22b3c4d5);
  const [yyyy, mm, dd] = day.split('-');
  let price = 58400;
  let volume = 1000000;
  const trs = [];
  for (let i = 0; i < count; i++) {
    const secOffset = i * 3;
    const totalSec = 9 * 3600 + secOffset;
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mi = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    price += Math.round((rand() - 0.5) * 4) * 100;
    const qty = 5 + Math.floor(rand() * 250);
    volume += qty;
    trs.push(
      `<tr><td class="time">${hh}:${mi}:${ss}</td><td class="contract">${price.toLocaleString('en-US')}</td>` +
      `<td class="amount">${qty.toLocaleString('en-US')}</td><td class="volume">${volume.toLocaleString('en-US')}</td></tr>`,
    );
  }
  return [
    '<!doctype html><html><head><script>',
    `var stock_code = '${isin}';`,
    '</script></head><body>',
    `<span id="stock_day">${mm}.${dd}</span>`,
    `<a href="/price/hourly?day=${yyyy}-${mm}-${dd}&amp;stock_code=${isin}">hourly</a>`,
    '<table class="table-stock time line">',
    ...trs.reverse(),
    '</table></body></html>',
  ].join('');
}

/**
 * 1. 4분할 차트 리샘플링 (crypto / kr / us 세션 정렬 포함)
 */
function runQuadResample() {
  const datasets = [
    { market: 'crypto', bars: buildMinuteBars(5000, 0x33c4d5e6, 95000) },
    { market: 'kr', bars: buildMinuteBars(5000, 0x33c4d5e7, 58400) },
    { market: 'us', bars: buildMinuteBars(5000, 0x33c4d5e8, 225) },
  ];
  const frames = ['5m', '15m', '1h', '4h'].map(code => ({ code, frame: timeframe(code) }));
  const iterations = 40;
  const counts = {};
  let totalOutputBars = 0;
  let closeSum = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
    for (const { market, bars } of datasets) {
      const from = bars[0].time;
      const to = bars.at(-1).time;
      for (const { code, frame } of frames) {
        const out = resample(bars, frame, market, from, to);
        counts[`${market}:${code}`] = out.length;
        totalOutputBars += out.length;
        if (iter === iterations - 1) {
          for (const b of out) closeSum += b.close;
        }
      }
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'quad_chart_resample',
    iterations,
    markets: datasets.length,
    framesPerMarket: frames.length,
    totalOutputBars,
    elapsedMs,
    checksum: sha256([totalOutputBars, ...Object.entries(counts).map(([k, v]) => `${k}=${v}`), closeSum.toFixed(4)]),
  };
}

/**
 * 2. 호가 히트맵 버킷팅 (실시간 뎁스 컬럼 + 이력 히트맵 버킷)
 */
function runHeatmapBucketing() {
  const iterations = 8000;
  const books = Array.from({ length: 16 }, (_, idx) => buildOrderBookLevels(50, 95000 + idx * 10, 10, 0x55e6f708 + idx));
  const bucket = 10;
  const kLo = 9300;
  const kHi = 9700;
  let totalDepth = 0;
  let nonZeroBuckets = 0;
  let columnCount = 0;

  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const { bids, asks } = books[i % books.length];
    const sliced = bookToBuckets(bids, asks, { bucket, kLo, kHi });
    const col = bookToColumn(bids, asks, { seq: i + 1, bucket, rows: 140 });
    columnCount++;
    for (let j = 0; j < sliced.v.length; j++) {
      if (sliced.v[j] > 0) {
        nonZeroBuckets++;
        totalDepth += sliced.v[j];
      }
    }
    if (col.v) {
      for (let j = 0; j < col.v.length; j++) {
        if (col.v[j] > 0) totalDepth += col.v[j];
      }
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'heatmap_bucketing',
    iterations,
    levelsPerSide: 50,
    columnCount,
    nonZeroBuckets,
    elapsedMs,
    checksum: sha256([iterations, columnCount, nonZeroBuckets, totalDepth.toFixed(4)]),
  };
}

/**
 * 3. 호가·체결 이력 SQLite 수집 및 조회
 */
async function runOrderHistorySqlite() {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-fast-scan-'));
  const file = join(dir, 'history.sqlite');
  const cycles = 20;
  const instruments = [
    { market: 'crypto', symbol: 'BTCUSDT', mid: 95000, step: 10 },
    { market: 'upbit', symbol: 'KRW-BTC', mid: 132000000, step: 1000 },
  ];
  const booksByKey = new Map(
    instruments.map((inst, idx) => [
      `${inst.market}/${inst.symbol}`,
      buildOrderBookLevels(20, inst.mid, inst.step, 0x66f70819 + idx),
    ]),
  );
  const tradeBatchSize = 100;
  let nowSec = BASE_SEC;
  let nextTradeId = 1000000;
  let totalBooksRead = 0;
  let totalFillsRead = 0;
  let lastLevelsCount = 0;
  let history;

  const settled = () => new Promise(resolve => setImmediate(resolve));

  try {
    const t0 = performance.now();
    for (let c = 0; c < cycles; c++) {
      const cycleTradesByKey = new Map();
      for (const inst of instruments) {
        const key = `${inst.market}/${inst.symbol}`;
        cycleTradesByKey.set(
          key,
          Array.from({ length: tradeBatchSize }, (_, i) => ({
            time: nowSec + Math.floor(i / 20),
            price: inst.mid - 5 * inst.step + ((i + c) % 11) * inst.step,
            qty: 0.25 + (i % 5) * 0.1,
            side: i % 2 === 0 ? 'ask' : 'bid',
            id: nextTradeId++,
          })),
        );
      }

      const polls = new Map();
      history = createOrderHistory({
        file,
        now: () => nowSec * 1000,
        periodMs: 3600000,
        fetchBook: async (market, symbol) => ({
          ...booksByKey.get(`${market}/${symbol}`),
          source: 'fast-scan-seed',
        }),
        fetchTrades: async (market, symbol) => {
          const key = `${market}/${symbol}`;
          polls.set(key, (polls.get(key) ?? 0) + 1);
          return cycleTradesByKey.get(key);
        },
      });

      if (c === 0) {
        for (const inst of instruments) {
          history.setRecording({ market: inst.market, symbol: inst.symbol, enabled: true });
        }
      }
      while (instruments.some(inst => (polls.get(`${inst.market}/${inst.symbol}`) ?? 0) === 0)) {
        await settled();
      }
      await settled();

      for (const inst of instruments) {
        const snap = history.read({
          market: inst.market,
          symbol: inst.symbol,
          from: BASE_SEC - 60,
          to: nowSec + 120,
          minute: Math.floor(nowSec / 60) * 60,
        });
        totalBooksRead += snap.books.length;
        totalFillsRead += snap.bars.reduce((acc, row) => acc + row.fills, 0);
        lastLevelsCount = snap.levels?.length ?? 0;
      }

      if (c === cycles - 1) {
        for (const inst of instruments) {
          history.setRecording({ market: inst.market, symbol: inst.symbol, enabled: false });
        }
      }
      history.close();
      history = undefined;
      nowSec += 15;
    }
    const elapsedMs = roundMs(performance.now() - t0);

    return {
      name: 'order_history_sqlite',
      cycles,
      instruments: instruments.length,
      tradesPerCycle: tradeBatchSize * instruments.length,
      totalBooksRead,
      totalFillsRead,
      lastLevelsCount,
      elapsedMs,
      checksum: sha256([cycles, totalBooksRead, totalFillsRead, lastLevelsCount]),
      tempDir: dir,
    };
  } finally {
    try { history?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 4. 스크리너 (RSI + 상대거래량 평가)
 */
function runScreenerEvaluation() {
  const { series } = buildScreenerCandles(100, 120);
  const exchanges = ['crypto', 'kr', 'us'];
  const intervals = ['15m', '1h', 'D'];
  const iterations = 180;
  let evaluated = 0;
  let validCount = 0;
  let rsiSum = 0;
  let rvolSum = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
    const exchange = exchanges[iter % exchanges.length];
    const interval = intervals[iter % intervals.length];
    const cutoff = screenCutoff(exchange, interval, BASE_SEC + 119 * 3600);
    const bucket = Math.max(cutoff, BASE_SEC + 119 * 3600);
    for (let s = 0; s < series.length; s++) {
      const out = screenValues(series[s], bucket);
      evaluated++;
      if (out.rsi != null && out.relativeVolume != null) {
        validCount++;
        if (iter === iterations - 1) {
          rsiSum += out.rsi;
          rvolSum += out.relativeVolume;
        }
      }
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'screener_evaluation',
    iterations,
    symbols: series.length,
    evaluated,
    validCount,
    elapsedMs,
    checksum: sha256([evaluated, validCount, rsiSum.toFixed(6), rvolSum.toFixed(6)]),
  };
}

/**
 * 5. Upbit / 매일경제 체결 파싱 + 풋프린트 버킷 집계
 */
function runTradesParsing() {
  const upbitPayload = buildUpbitPayload(500);
  const isin = 'KR7005930003';
  const maekyungHtml = buildMaekyungHtml(isin, '2026-11-25', 200);
  const upbitIterations = 40;
  const maekyungIterations = 120;

  let upbitParsed = 0;
  let upbitFills = 0;
  let upbitQtySum = 0;
  let maekyungRows = 0;
  let maekyungFills = 0;
  let lastMaekyungId = '';

  const t0 = performance.now();
  for (let iter = 0; iter < upbitIterations; iter++) {
    const parsed = parseUpbit(upbitPayload).reverse().map(r => ({
      time: r.timestamp / 1000,
      price: r.trade_price,
      qty: r.trade_volume,
      side: r.ask_bid === 'BID' ? 'ask' : 'bid',
      id: r.sequential_id,
    }));
    upbitParsed += parsed.length;
    const { buckets } = footprintBatch('upbit', parsed, {}, BASE_SEC - 60, BASE_SEC - 60);
    for (const row of buckets.values()) {
      upbitFills += row.fills;
      if (iter === upbitIterations - 1) {
        upbitQtySum += row.buy + row.sell + row.unknown;
      }
    }
  }

  for (let iter = 0; iter < maekyungIterations; iter++) {
    const rows = maekyungTrades(maekyungHtml, isin);
    maekyungRows += rows.length;
    lastMaekyungId = rows.at(-1)?.id ?? '';
    const { buckets } = footprintBatch('kr', rows, {}, BASE_SEC - 86400, BASE_SEC - 86400);
    for (const row of buckets.values()) {
      maekyungFills += row.fills;
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'trades_parsing_upbit_maekyung',
    upbitIterations,
    maekyungIterations,
    upbitParsed,
    upbitFills,
    maekyungRows,
    maekyungFills,
    elapsedMs,
    checksum: sha256([upbitParsed, upbitFills, upbitQtySum.toFixed(6), maekyungRows, maekyungFills, lastMaekyungId]),
  };
}

async function main() {
  let networkAttempts = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    networkAttempts++;
    throw new Error('Offline fast-scan driver must not issue network requests.');
  };

  try {
    const totalStart = performance.now();
    const stages = [
      runQuadResample(),
      runHeatmapBucketing(),
      await runOrderHistorySqlite(),
      runScreenerEvaluation(),
      runTradesParsing(),
    ];

    const sqliteStage = stages.find(s => s.name === 'order_history_sqlite');
    const tempCleaned = !existsSync(sqliteStage.tempDir);
    delete sqliteStage.tempDir;
    sqliteStage.tempCleaned = tempCleaned;

    const totalMs = roundMs(performance.now() - totalStart);
    const stageSumMs = stages.reduce((sum, s) => sum + s.elapsedMs, 0);
    for (const stage of stages) {
      stage.sharePct = stageSumMs > 0 ? Number(((stage.elapsedMs / stageSumMs) * 100).toFixed(1)) : 0;
    }

    assert.equal(networkAttempts, 0);
    assert.equal(tempCleaned, true);

    const report = {
      driver: 'market-desk-fast-scan',
      nodeVersion: process.version,
      deterministic: true,
      networkRequests: networkAttempts,
      tempCleaned,
      totalMs,
      overallChecksum: sha256(stages.map(s => `${s.name}:${s.checksum}`)),
      stages,
    };

    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await main();
