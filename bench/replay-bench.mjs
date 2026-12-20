import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';
import { resample } from '../feeds/public-prices.mjs';
import { maekyungTrades, parseUpbit } from '../feeds/public-trades.mjs';
import { screenValues } from '../feeds/screener.mjs';
import { timeframe } from '../src/markets.js';
import { bookToBuckets } from '../vendor/open-dom-heatmap/book.js';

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

function buildMinuteBars(count, seed = 0x33c4d5e6) {
  const rand = createPrng(seed);
  const bars = new Array(count);
  let close = 95000;
  for (let i = 0; i < count; i++) {
    const open = close;
    const delta = (rand() - 0.495) * 180;
    close = Math.max(1000, Number((open + delta).toFixed(2)));
    const high = Number((Math.max(open, close) + rand() * 60).toFixed(2));
    const low = Number((Math.min(open, close) - rand() * 60).toFixed(2));
    const volume = Number((10 + rand() * 500).toFixed(4));
    bars[i] = { time: BASE_SEC + i * 60, open, high, low, close, volume };
  }
  return bars;
}

function buildScreenerCandles(symbolsCount, barCount) {
  const series = new Array(symbolsCount);
  const bucket = BASE_SEC + (barCount - 1) * 3600;
  for (let s = 0; s < symbolsCount; s++) {
    const rand = createPrng(0x44d5e6f7 + s * 97);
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

function benchUpbitTrades() {
  const payload = buildUpbitPayload(1000);
  const iterations = 25;
  let totalParsed = 0;
  let totalFills = 0;
  let lastBucketCount = 0;
  let lastSumQty = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
    const parsed = parseUpbit(payload).reverse().map(r => ({
      time: r.timestamp / 1000,
      price: r.trade_price,
      qty: r.trade_volume,
      side: r.ask_bid === 'BID' ? 'ask' : 'bid',
      id: r.sequential_id,
    }));
    totalParsed += parsed.length;
    const cursor = {};
    const { buckets } = footprintBatch('upbit', parsed, cursor, BASE_SEC - 60, BASE_SEC - 60);
    lastBucketCount = buckets.size;
    let qtySum = 0;
    for (const row of buckets.values()) {
      totalFills += row.fills;
      qtySum += row.buy + row.sell + row.unknown;
    }
    lastSumQty = qtySum;
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'upbit_trades_parse_footprint',
    iterations,
    tradesPerIter: 1000,
    totalParsed,
    totalFills,
    bucketsPerIter: lastBucketCount,
    elapsedMs,
    checksum: sha256([totalParsed, totalFills, lastBucketCount, lastSumQty.toFixed(6)]),
  };
}

function benchMaekyungTrades() {
  const isin = 'KR7005930003';
  const html = buildMaekyungHtml(isin, '2026-11-25', 200);
  const iterations = 50;
  let totalRows = 0;
  let lastFirstId = '';
  let lastPrice = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
    const rows = maekyungTrades(html, isin);
    totalRows += rows.length;
    lastFirstId = rows[0]?.id ?? '';
    lastPrice = rows.at(-1)?.price ?? 0;
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'maekyung_html_trades',
    iterations,
    rowsPerIter: 200,
    totalRows,
    elapsedMs,
    checksum: sha256([totalRows, lastFirstId, lastPrice]),
  };
}

function benchQuadResample() {
  const bars1m = buildMinuteBars(5000);
  const frames = ['5m', '15m', '1h', '4h'].map(code => ({ code, frame: timeframe(code) }));
  const from = bars1m[0].time;
  const to = bars1m.at(-1).time;
  const iterations = 10;
  const counts = {};
  let totalOutputBars = 0;
  let closeSum = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
    for (const { code, frame } of frames) {
      const out = resample(bars1m, frame, 'crypto', from, to);
      counts[code] = out.length;
      totalOutputBars += out.length;
      if (iter === iterations - 1) {
        for (const b of out) closeSum += b.close;
      }
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'quad_chart_resample_5000x4',
    iterations,
    inputBars: bars1m.length,
    frames: counts,
    totalOutputBars,
    elapsedMs,
    checksum: sha256([totalOutputBars, counts['5m'], counts['15m'], counts['1h'], counts['4h'], closeSum.toFixed(4)]),
  };
}

function benchScreener() {
  const { series, bucket } = buildScreenerCandles(100, 120);
  const iterations = 20;
  let evaluated = 0;
  let validCount = 0;
  let rsiSum = 0;
  let rvolSum = 0;

  const t0 = performance.now();
  for (let iter = 0; iter < iterations; iter++) {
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
    name: 'screener_100_symbols',
    iterations,
    symbols: series.length,
    evaluated,
    validCount,
    elapsedMs,
    checksum: sha256([evaluated, validCount, rsiSum.toFixed(6), rvolSum.toFixed(6)]),
  };
}

function benchBookHeatmap() {
  const iterations = 500;
  const books = Array.from({ length: 10 }, (_, idx) => buildOrderBookLevels(20, 95000 + idx * 10, 10, 0x55e6f708 + idx));
  const bucket = 10;
  const kLo = 9300;
  const kHi = 9700;
  let totalDepth = 0;
  let nonZeroBuckets = 0;

  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const { bids, asks } = books[i % books.length];
    const { v } = bookToBuckets(bids, asks, { bucket, kLo, kHi });
    for (let j = 0; j < v.length; j++) {
      if (v[j] > 0) {
        nonZeroBuckets++;
        totalDepth += v[j];
      }
    }
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    name: 'heatmap_book_to_buckets_20x500',
    iterations,
    levelsPerSide: 20,
    bucketWidth: kHi - kLo + 1,
    nonZeroBuckets,
    elapsedMs,
    checksum: sha256([iterations, nonZeroBuckets, totalDepth.toFixed(4)]),
  };
}

async function benchOrderHistorySqlite() {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-replay-bench-'));
  const file = join(dir, 'history.sqlite');
  const cycles = 10;
  const symbol = 'BTCUSDT';
  const market = 'crypto';
  const { bids, asks } = buildOrderBookLevels(20, 95000, 10, 0x66f70819);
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
      const cycleTrades = Array.from({ length: tradeBatchSize }, (_, i) => ({
        time: nowSec + Math.floor(i / 20),
        price: 94950 + ((i + c) % 11) * 10,
        qty: 0.25 + (i % 5) * 0.1,
        side: i % 2 === 0 ? 'ask' : 'bid',
        id: nextTradeId++,
      }));

      let polls = 0;
      history = createOrderHistory({
        file,
        now: () => nowSec * 1000,
        periodMs: 3600000,
        fetchBook: async () => ({ bids, asks, source: 'replay-seed' }),
        fetchTrades: async () => {
          polls++;
          return cycleTrades;
        },
      });

      if (c === 0) history.setRecording({ market, symbol, enabled: true });
      while (polls === 0) await settled();
      await settled();

      const snap = history.read({
        market,
        symbol,
        from: BASE_SEC - 60,
        to: nowSec + 120,
        minute: Math.floor(nowSec / 60) * 60,
      });
      totalBooksRead = snap.books.length;
      totalFillsRead = snap.bars.reduce((acc, row) => acc + row.fills, 0);
      lastLevelsCount = snap.levels?.length ?? 0;

      if (c === cycles - 1) history.setRecording({ market, symbol, enabled: false });
      history.close();
      history = undefined;
      nowSec += 15;
    }
    const elapsedMs = roundMs(performance.now() - t0);

    return {
      name: 'order_history_sqlite_cycle',
      cycles,
      tradesPerCycle: tradeBatchSize,
      totalBooksRead,
      totalFillsRead,
      lastLevelsCount,
      elapsedMs,
      checksum: sha256([cycles, totalBooksRead, totalFillsRead, lastLevelsCount]),
      tempCleaned: false,
      tempDir: dir,
    };
  } finally {
    try { history?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  let networkAttempts = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    networkAttempts++;
    throw new Error('Offline replay benchmark must not issue network requests.');
  };

  try {
    const totalStart = performance.now();
    const stages = [
      benchUpbitTrades(),
      benchMaekyungTrades(),
      benchQuadResample(),
      benchScreener(),
      benchBookHeatmap(),
    ];
    const sqliteStage = await benchOrderHistorySqlite();
    sqliteStage.tempCleaned = !existsSync(sqliteStage.tempDir);
    delete sqliteStage.tempDir;
    stages.push(sqliteStage);

    const totalMs = roundMs(performance.now() - totalStart);
    const overallChecksum = sha256(stages.map(s => `${s.name}:${s.checksum}`));

    const report = {
      benchmark: 'market-desk-offline-replay',
      nodeVersion: process.version,
      networkRequests: networkAttempts,
      totalMs,
      overallChecksum,
      stages,
    };

    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await main();
