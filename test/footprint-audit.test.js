import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { bucketPrice, computeFootprint } from 'openalgo-charts/profile';
import { createFootprintProcessor, groupRows, priceStep } from '../feeds/orderflow.mjs';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import {
  reaggregateFromRawTicks,
  reaggregateFootprintBars,
  computeBarPocAndValueArea,
  computeBarImbalances,
  computeFootprintSummary,
} from '../src/footprint-calc.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  toFootprintPrimitiveOptions,
} from '../src/footprint-settings.js';

// Real historical Binance public aggTrades snapshot:
// Source: https://data-api.binance.vision/api/v3/aggTrades?symbol=LTCUSDT&limit=1000&startTime=1796327760000&endTime=1796327999999
// 4 consecutive completed 1m bars (2026-12-03T19:56:00.000Z .. 2026-12-03T19:59:59.999Z), 175 trades.
// Tuple format: [aggTradeId (a), price (p), qty (q), timestampMs (T), isBuyerMaker (m ? 1 : 0)]
const BINANCE_START_MS = 1796327760000;
const BINANCE_END_MS = 1796327999999;
const BINANCE_LTCUSDT_COMPACT = [[339222439,"39.76000000","0.86900000",1796327760199,0],[339222440,"39.76000000","0.25900000",1796327761941,0],[339222441,"39.77000000","0.15900000",1796327764156,0],[339222442,"39.77000000","0.46200000",1796327770272,0],[339222443,"39.77000000","0.36800000",1796327772368,0],[339222444,"39.76000000","0.15800000",1796327772469,1],[339222445,"39.75000000","0.26200000",1796327774960,1],[339222446,"39.76000000","0.78400000",1796327780541,0],[339222447,"39.77000000","11.69900000",1796327785289,0],[339222448,"39.76000000","0.12900000",1796327789131,1],[339222449,"39.76000000","1.79700000",1796327790931,0],[339222450,"39.77000000","0.64100000",1796327792729,0],[339222451,"39.75000000","5.08900000",1796327794810,1],[339222452,"39.74000000","1.04400000",1796327794927,1],[339222453,"39.74000000","7.24100000",1796327795266,1],[339222454,"39.74000000","6.38600000",1796327795266,1],[339222455,"39.74000000","10.65200000",1796327795839,0],[339222456,"39.74000000","0.73800000",1796327796219,0],[339222457,"39.74000000","0.12900000",1796327800202,0],[339222458,"39.75000000","4.25600000",1796327800327,0],[339222459,"39.75000000","2.26300000",1796327800329,0],[339222460,"39.75000000","0.22400000",1796327801323,1],[339222461,"39.75000000","55.06200000",1796327802024,1],[339222462,"39.76000000","0.21200000",1796327803375,0],[339222463,"39.75000000","7.13400000",1796327804282,1],[339222464,"39.75000000","48.15200000",1796327805752,1],[339222465,"39.75000000","1.20900000",1796327808486,0],[339222466,"39.75000000","0.16800000",1796327812063,0],[339222467,"39.74000000","0.72900000",1796327812175,1],[339222468,"39.73000000","0.50500000",1796327815095,1],[339222469,"39.73000000","2.03400000",1796327815137,1],[339222470,"39.73000000","0.25500000",1796327816215,0],[339222471,"39.73000000","0.57900000",1796327816540,0],[339222472,"39.73000000","22.17600000",1796327817280,1],[339222473,"39.73000000","4.58200000",1796327817283,1],[339222474,"39.73000000","0.12900000",1796327817287,1],[339222475,"39.72000000","0.27200000",1796327826294,1],[339222476,"39.71000000","4.58200000",1796327829559,1],[339222477,"39.71000000","0.88600000",1796327829561,1],[339222478,"39.71000000","0.25100000",1796327829568,0],[339222479,"39.72000000","3.05000000",1796327832447,0],[339222480,"39.72000000","0.26200000",1796327833036,0],[339222481,"39.73000000","0.46100000",1796327833161,0],[339222482,"39.73000000","0.13300000",1796327842113,1],[339222483,"39.72000000","4.71500000",1796327843709,1],[339222484,"39.71000000","55.94800000",1796327852021,1],[339222485,"39.70000000","92.55100000",1796327852021,1],[339222486,"39.70000000","8.38300000",1796327852023,0],[339222487,"39.69000000","6.81500000",1796327852026,1],[339222488,"39.69000000","4.58200000",1796327852027,1],[339222489,"39.69000000","0.33100000",1796327852031,1],[339222490,"39.68000000","15.32100000",1796327852940,1],[339222491,"39.67000000","0.33000000",1796327853220,1],[339222492,"39.67000000","9.68800000",1796327854683,1],[339222493,"39.66000000","10.85600000",1796327854843,1],[339222494,"39.66000000","4.96800000",1796327854844,1],[339222495,"39.66000000","0.34000000",1796327854846,1],[339222496,"39.66000000","0.17000000",1796327854848,1],[339222497,"39.66000000","0.51000000",1796327854851,1],[339222498,"39.66000000","1.71600000",1796327855160,0],[339222499,"39.66000000","0.67000000",1796327855172,0],[339222500,"39.66000000","3.82000000",1796327856890,0],[339222501,"39.66000000","0.52900000",1796327858324,0],[339222502,"39.66000000","0.31000000",1796327860034,0],[339222503,"39.65000000","1.28000000",1796327862283,1],[339222504,"39.65000000","1.19900000",1796327869612,0],[339222505,"39.65000000","1.35100000",1796327871138,0],[339222506,"39.65000000","6.23600000",1796327871628,0],[339222507,"39.66000000","0.22800000",1796327873174,0],[339222508,"39.65000000","1.61800000",1796327875392,0],[339222509,"39.65000000","94.63300000",1796327880867,0],[339222510,"39.66000000","7.79900000",1796327880867,0],[339222511,"39.65000000","63.46400000",1796327881661,0],[339222512,"39.66000000","88.15100000",1796327881661,0],[339222513,"39.65000000","0.44400000",1796327881663,1],[339222514,"39.65000000","4.27100000",1796327881664,1],[339222515,"39.65000000","0.12800000",1796327881813,0],[339222516,"39.64000000","0.50100000",1796327883316,1],[339222517,"39.64000000","12.35600000",1796327883548,0],[339222518,"39.64000000","0.44800000",1796327887565,0],[339222519,"39.64000000","0.13000000",1796327887579,0],[339222520,"39.64000000","0.13300000",1796327889053,1],[339222521,"39.64000000","0.20300000",1796327890412,0],[339222522,"39.64000000","1.28500000",1796327891568,0],[339222523,"39.64000000","1.01000000",1796327891928,0],[339222524,"39.63000000","28.35800000",1796327894757,1],[339222525,"39.63000000","37.59300000",1796327894757,1],[339222526,"39.62000000","4.39100000",1796327894758,1],[339222527,"39.63000000","0.13300000",1796327894758,1],[339222528,"39.63000000","0.25100000",1796327894761,0],[339222529,"39.62000000","0.51200000",1796327894764,1],[339222530,"39.62000000","3.86400000",1796327894764,0],[339222531,"39.61000000","2.25800000",1796327894879,1],[339222532,"39.61000000","0.16700000",1796327896171,1],[339222533,"39.62000000","1.40900000",1796327897097,0],[339222534,"39.62000000","2.11400000",1796327898503,0],[339222535,"39.62000000","1.77000000",1796327898513,0],[339222536,"39.62000000","0.47900000",1796327899341,0],[339222537,"39.62000000","0.60500000",1796327899818,0],[339222538,"39.61000000","0.13300000",1796327901024,1],[339222539,"39.60000000","2.97500000",1796327908353,1],[339222540,"39.60000000","0.64100000",1796327908652,0],[339222541,"39.60000000","104.50700000",1796327908832,1],[339222542,"39.60000000","1.18600000",1796327910138,0],[339222543,"39.60000000","3.60500000",1796327910390,0],[339222544,"39.60000000","1.67400000",1796327910957,0],[339222545,"39.60000000","0.45400000",1796327913288,0],[339222546,"39.60000000","0.47900000",1796327915070,0],[339222547,"39.60000000","14.94700000",1796327915693,0],[339222548,"39.61000000","0.70600000",1796327916003,0],[339222549,"39.61000000","0.26000000",1796327916442,0],[339222550,"39.61000000","0.25800000",1796327920978,0],[339222551,"39.60000000","0.25300000",1796327921269,0],[339222552,"39.60000000","0.82100000",1796327924165,0],[339222553,"39.60000000","50.57500000",1796327925772,0],[339222554,"39.61000000","0.50900000",1796327927003,0],[339222555,"39.62000000","9.50800000",1796327927568,0],[339222556,"39.62000000","25.24000000",1796327929863,0],[339222557,"39.62000000","15.19600000",1796327930094,0],[339222558,"39.63000000","4.58200000",1796327932493,0],[339222559,"39.63000000","8.86400000",1796327932493,0],[339222560,"39.63000000","0.13000000",1796327932497,0],[339222561,"39.63000000","0.16700000",1796327933089,1],[339222562,"39.63000000","1.34400000",1796327935681,0],[339222563,"39.63000000","1.26700000",1796327935725,0],[339222564,"39.63000000","0.16100000",1796327938575,0],[339222565,"39.63000000","62.99600000",1796327944326,1],[339222566,"39.62000000","0.51200000",1796327945231,1],[339222567,"39.61000000","0.58900000",1796327946118,1],[339222568,"39.61000000","0.35300000",1796327949272,0],[339222569,"39.61000000","0.58200000",1796327950540,0],[339222570,"39.61000000","0.96400000",1796327950662,0],[339222571,"39.61000000","1.21900000",1796327951209,0],[339222572,"39.60000000","0.33300000",1796327952432,1],[339222573,"39.60000000","0.45100000",1796327954435,1],[339222574,"39.59000000","5.32200000",1796327954803,1],[339222575,"39.60000000","0.50500000",1796327960073,0],[339222576,"39.60000000","0.65600000",1796327960074,0],[339222577,"39.60000000","0.13000000",1796327960563,0],[339222578,"39.61000000","0.37900000",1796327962675,0],[339222579,"39.60000000","0.50900000",1796327963227,1],[339222580,"39.59000000","0.50000000",1796327969078,1],[339222581,"39.60000000","0.37800000",1796327969385,0],[339222582,"39.59000000","0.84500000",1796327970240,1],[339222583,"39.60000000","0.70700000",1796327971808,0],[339222584,"39.60000000","1.03600000",1796327971809,0],[339222585,"39.60000000","3.54400000",1796327971811,0],[339222586,"39.59000000","17.04000000",1796327973063,1],[339222587,"39.58000000","0.51800000",1796327975182,1],[339222588,"39.57000000","1.00400000",1796327979644,1],[339222589,"39.56000000","1.48600000",1796327979953,1],[339222590,"39.55000000","2.42600000",1796327980223,1],[339222591,"39.55000000","0.25200000",1796327980231,0],[339222592,"39.54000000","0.64900000",1796327980517,1],[339222593,"39.53000000","6.60300000",1796327980525,1],[339222594,"39.52000000","15.02200000",1796327980526,1],[339222595,"39.51000000","11.22800000",1796327980526,1],[339222596,"39.51000000","5.05900000",1796327980526,1],[339222597,"39.52000000","3.89500000",1796327980650,1],[339222598,"39.53000000","1.94700000",1796327980835,0],[339222599,"39.53000000","1.62400000",1796327980840,0],[339222600,"39.53000000","1.29400000",1796327981736,0],[339222601,"39.53000000","2.90500000",1796327981736,0],[339222602,"39.53000000","0.69300000",1796327981738,0],[339222603,"39.53000000","0.35400000",1796327981743,0],[339222604,"39.54000000","0.58000000",1796327982591,0],[339222605,"39.54000000","4.21600000",1796327982951,0],[339222606,"39.54000000","0.39200000",1796327986568,0],[339222607,"39.53000000","0.35300000",1796327991211,1],[339222608,"39.53000000","0.25300000",1796327992439,0],[339222609,"39.54000000","0.19000000",1796327993502,0],[339222610,"39.54000000","0.16700000",1796327995384,1],[339222611,"39.54000000","10.00000000",1796327995855,0],[339222612,"39.53000000","0.16700000",1796327997804,1],[339222613,"39.53000000","4.58200000",1796327997816,1]];

const BINANCE_RAW_TRADES = BINANCE_LTCUSDT_COMPACT.map(([a, p, q, T, m]) => ({
  a,
  p,
  q,
  T,
  m: m === 1,
}));

const EPS = 1e-9;

function independentFootprint(rawTrades, intervalSec, step) {
  const barMap = new Map();
  for (const r of rawTrades) {
    const tSec = r.T / 1000;
    const barTime = Math.floor(tSec / intervalSec) * intervalSec;
    const price = Number(r.p);
    const qty = Number(r.q);
    // Binance convention: m === true -> buyer is maker -> seller-initiated -> hits bid (bidVol)
    //                     m === false -> buyer is taker -> buyer-initiated -> lifts ask (askVol)
    const side = r.m ? 'bid' : 'ask';
    let b = barMap.get(barTime);
    if (!b) {
      b = {
        time: barTime,
        rowSize: step,
        cells: new Map(),
        open: price,
        high: price,
        low: price,
        close: price,
        delta: 0,
        minDelta: 0,
        maxDelta: 0,
        tradeCount: 0,
        totalVol: 0,
        bidVol: 0,
        askVol: 0,
      };
      barMap.set(barTime, b);
    }
    if (price > b.high) b.high = price;
    if (price < b.low) b.low = price;
    b.close = price;

    const bp = bucketPrice(price, step);
    let cell = b.cells.get(bp);
    if (!cell) {
      cell = { price: bp, bidVol: 0, askVol: 0 };
      b.cells.set(bp, cell);
    }
    if (side === 'bid') {
      cell.bidVol += qty;
      b.bidVol += qty;
      b.delta -= qty;
    } else {
      cell.askVol += qty;
      b.askVol += qty;
      b.delta += qty;
    }
    b.totalVol += qty;
    if (b.delta < b.minDelta) b.minDelta = b.delta;
    if (b.delta > b.maxDelta) b.maxDelta = b.delta;
    b.tradeCount += 1;
  }
  return Array.from(barMap.values())
    .sort((a, b) => a.time - b.time)
    .map(b => ({
      ...b,
      cells: Array.from(b.cells.values()).sort((x, y) => y.price - x.price),
    }));
}

function independentPocAndVa1Row(cells, vaPct = 0.7) {
  const sorted = [...cells].sort((a, b) => b.price - a.price);
  const vols = sorted.map(c => c.bidVol + c.askVol);
  const totalVolume = vols.reduce((s, v) => s + v, 0);
  let pocIdx = 0;
  for (let i = 1; i < vols.length; i++) {
    if (vols[i] > vols[pocIdx]) pocIdx = i;
  }
  const target = totalVolume * vaPct;
  let upper = pocIdx;
  let lower = pocIdx;
  let acc = vols[pocIdx];
  while (acc < target && (upper > 0 || lower < vols.length - 1)) {
    const upVol = upper > 0 ? vols[upper - 1] : -1;
    const downVol = lower < vols.length - 1 ? vols[lower + 1] : -1;
    if (upVol >= downVol) {
      upper -= 1;
      acc += vols[upper];
    } else {
      lower += 1;
      acc += vols[lower];
    }
  }
  return {
    pocPrice: sorted[pocIdx].price,
    vah: sorted[upper].price,
    val: sorted[lower].price,
    totalVolume,
    valueAreaVolume: acc,
  };
}

function independentDiagonalImbalances(cells, ratio = 3, rowSize, threshold = 0) {
  const sorted = [...cells].sort((a, b) => b.price - a.price);
  const tol = rowSize * 1e-6;
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const below = sorted[i + 1];
    const above = sorted[i - 1];
    // Buy imbalance: ask[P] vs bid[P - rowSize] (if skipped interior row, opposing vol is 0)
    if (below) {
      const oppBid = Math.abs((cur.price - below.price) - rowSize) <= tol ? below.bidVol : 0;
      if (cur.askVol > 0 && cur.askVol >= threshold && cur.askVol >= ratio * oppBid) {
        out.push({ price: cur.price, side: 'buy' });
      }
    }
    // Sell imbalance: bid[P] vs ask[P + rowSize] (if skipped interior row, opposing vol is 0)
    if (above) {
      const oppAsk = Math.abs((above.price - cur.price) - rowSize) <= tol ? above.askVol : 0;
      if (cur.bidVol > 0 && cur.bidVol >= threshold && cur.bidVol >= ratio * oppAsk) {
        out.push({ price: cur.price, side: 'sell' });
      }
    }
  }
  return out;
}

// ============================================================================
// 1. REAL BINANCE PUBLIC AGGTRADES INDEPENDENT NUMERICAL ACCURACY AUDIT
// ============================================================================

test('AUDIT-1: real Binance LTCUSDT aggTrades (REST + Vision CSV) match independent calculation across trade-backfill, orderflow, and footprint-calc', async () => {
  const tickSize = priceStep('spot', Number(BINANCE_RAW_TRADES[0].p));
  const refBars = independentFootprint(BINANCE_RAW_TRADES, 60, tickSize);
  assert.equal(refBars.length, 4);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-audit-real-'));
  try {
    // 1A. Verify feeds/trade-backfill.mjs REST path
    const bfRest = createTradeBackfill({
      dataDirectory: path.join(tmpDir, 'rest'),
      nowMs: () => BINANCE_END_MS + 60_000,
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        const u = new URL(url);
        const fromId = u.searchParams.get('fromId');
        const st = u.searchParams.get('startTime');
        const et = u.searchParams.get('endTime');
        const slice = fromId != null
          ? BINANCE_RAW_TRADES.filter(r => r.a >= Number(fromId)).slice(0, 1000)
          : BINANCE_RAW_TRADES.filter(r => r.T >= Number(st) && r.T <= Number(et)).slice(0, 1000);
        return { ok: true, status: 200, headers: new Headers(), json: async () => slice };
      },
    });
    const restRes = await bfRest.backfill({
      market: 'spot',
      symbol: 'LTCUSDT',
      from: BINANCE_START_MS,
      to: BINANCE_END_MS,
      retainTicks: true,
    });
    assert.equal(restRes.ticks.length, BINANCE_RAW_TRADES.length);

    // 1B. Verify feeds/trade-backfill.mjs Vision daily zip CSV path
    const dateStr = new Date(BINANCE_START_MS).toISOString().slice(0, 10);
    const csvLines = ['agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker'];
    for (const r of BINANCE_RAW_TRADES) {
      csvLines.push(`${r.a},${r.p},${r.q},${r.a},${r.a},${r.T},${r.m}`);
    }
    const zipBytes = zipSync({ [`LTCUSDT-aggTrades-${dateStr}.csv`]: strToU8(csvLines.join('\n') + '\n') });
    const bfVision = createTradeBackfill({
      dataDirectory: path.join(tmpDir, 'vision'),
      nowMs: () => BINANCE_END_MS + 2 * 86_400_000, // treat date as completed UTC day
      sleepImpl: async () => {},
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength),
      }),
    });
    const visionRes = await bfVision.backfill({
      market: 'spot',
      symbol: 'LTCUSDT',
      from: BINANCE_START_MS,
      to: BINANCE_END_MS,
      retainTicks: true,
    });
    assert.equal(visionRes.ticks.length, BINANCE_RAW_TRADES.length);
    for (let i = 0; i < restRes.ticks.length; i++) {
      assert.deepEqual(visionRes.ticks[i], restRes.ticks[i], `Vision vs REST tick[${i}] mismatch`);
    }

    // 1C. Verify feeds/orderflow.mjs (mergeHistoricalTicks & processLiveTrades)
    const procHist = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize });
    const ofBars = procHist.mergeHistoricalTicks(restRes.ticks);
    const procLive = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize });
    const { footprints: liveBars } = procLive.processLiveTrades(restRes.ticks);

    // 1D. Verify src/footprint-calc.js (reaggregateFromRawTicks & computeFootprintSummary)
    const calcBars = reaggregateFromRawTicks(restRes.ticks, { intervalSec: 60, tickSize, rowTicks: 1 });
    const summary = computeFootprintSummary(ofBars, { valueAreaPercent: 0.7 });

    assert.equal(ofBars.length, refBars.length);
    assert.equal(liveBars.length, refBars.length);
    assert.equal(calcBars.length, refBars.length);

    let runningCvd = 0;
    for (let i = 0; i < refBars.length; i++) {
      const ref = refBars[i];
      for (const [label, got] of [['orderflow(hist)', ofBars[i]], ['orderflow(live)', liveBars[i]], ['footprint-calc', calcBars[i]]]) {
        assert.equal(got.time, ref.time, `${label} bar[${i}].time`);
        assert.equal(got.tradeCount, ref.tradeCount, `${label} bar[${i}].tradeCount`);
        assert.ok(Math.abs(got.delta - ref.delta) <= EPS, `${label} bar[${i}].delta`);
        assert.ok(Math.abs(got.minDelta - ref.minDelta) <= EPS, `${label} bar[${i}].minDelta`);
        assert.ok(Math.abs(got.maxDelta - ref.maxDelta) <= EPS, `${label} bar[${i}].maxDelta`);
        assert.equal(got.open, ref.open, `${label} bar[${i}].open`);
        assert.equal(got.high, ref.high, `${label} bar[${i}].high`);
        assert.equal(got.low, ref.low, `${label} bar[${i}].low`);
        assert.equal(got.close, ref.close, `${label} bar[${i}].close`);
        assert.equal(got.cells.length, ref.cells.length, `${label} bar[${i}].cells.length`);
        for (let j = 0; j < ref.cells.length; j++) {
          assert.equal(got.cells[j].price, ref.cells[j].price, `${label} bar[${i}].cell[${j}].price`);
          assert.ok(Math.abs(got.cells[j].bidVol - ref.cells[j].bidVol) <= EPS, `${label} bar[${i}].cell[${j}].bidVol`);
          assert.ok(Math.abs(got.cells[j].askVol - ref.cells[j].askVol) <= EPS, `${label} bar[${i}].cell[${j}].askVol`);
        }
      }

      // Verify POC, Value Area (70%), Imbalances, and Summary/CVD
      const refVa = independentPocAndVa1Row(ref.cells, 0.7);
      const gotVa = computeBarPocAndValueArea(ofBars[i], { valueAreaPercent: 0.7 });
      assert.equal(gotVa.pocPrice, refVa.pocPrice);
      assert.equal(gotVa.vah, refVa.vah);
      assert.equal(gotVa.val, refVa.val);
      assert.ok(Math.abs(gotVa.totalVolume - ref.totalVol) <= EPS);
      assert.ok(Math.abs(gotVa.valueAreaVolume - refVa.valueAreaVolume) <= EPS);

      const refImb = independentDiagonalImbalances(ref.cells, 3, tickSize, 0);
      const gotImb = computeBarImbalances(ofBars[i], { imbalanceRatio: 3, imbalanceThreshold: 0, stackedImbalances: 3 });
      assert.deepEqual(gotImb.diagonal, refImb);

      runningCvd += ref.delta;
      assert.ok(Math.abs(summary[i].volume - ref.totalVol) <= EPS);
      assert.ok(Math.abs(summary[i].bidVolume - ref.bidVol) <= EPS);
      assert.ok(Math.abs(summary[i].askVolume - ref.askVol) <= EPS);
      assert.ok(Math.abs(summary[i].delta - ref.delta) <= EPS);
      assert.ok(Math.abs(summary[i].cvd - runningCvd) <= EPS);
      assert.equal(summary[i].poc, refVa.pocPrice);
      assert.equal(summary[i].vah, refVa.vah);
      assert.equal(summary[i].val, refVa.val);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. NUMERICAL ACCURACY DEFECT REPRODUCTIONS (FOR R03 / R06 / R08 FIXES)
// ============================================================================

test('AUDIT-BUG-N1: reaggregateFootprintBars with minTradeSize filters cell-level sums and leaves minDelta/maxDelta/tradeCount stale', () => {
  // 5 small ask trades of qty=2 each at price 100 -> cell askVol = 10, individual qty = 2
  const ticks = [
    { time: 60, price: 100, qty: 2, side: 'ask', id: 1 },
    { time: 61, price: 100, qty: 2, side: 'ask', id: 2 },
    { time: 62, price: 100, qty: 2, side: 'ask', id: 3 },
    { time: 63, price: 100, qty: 2, side: 'ask', id: 4 },
    { time: 64, price: 100, qty: 2, side: 'ask', id: 5 },
    { time: 65, price: 101, qty: 3, side: 'bid', id: 6 },
  ];
  // Trade-level filter (minTradeSize = 5): ALL 6 trades have qty < 5 -> 0 volume, delta 0
  const fromRaw = reaggregateFromRawTicks(ticks, { intervalSec: 60, tickSize: 1, rowTicks: 1, minTradeSize: 5 });
  assert.equal(fromRaw[0].delta, 0);
  assert.equal(fromRaw[0].tradeCount, 0);

  // Bar-level fallback (src/footprint-calc.js:354-369): cell 100 has summed askVol=10 >= 5 so it SURVIVES,
  // while cell 101 (bidVol=3 < 5) is dropped, AND tradeCount/minDelta/maxDelta stay unfiltered (6 / 0 / 10)!
  const proc = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize: 1 });
  const baseBars = proc.mergeHistoricalTicks(ticks);
  const { bars: fromBars } = reaggregateFootprintBars(baseBars, {
    rowSizeMode: 'manual',
    rowTicks: 1,
    tickSize: 1,
    minTradeSize: 5,
  });
  assert.equal(fromBars[0].delta, 10, 'cell-level sum passes minTradeSize=5 even though every trade had qty=2');
  assert.equal(fromBars[0].tradeCount, 6, 'tradeCount is NOT recomputed after minTradeSize cell filtering');
  assert.notEqual(fromBars[0].delta, fromRaw[0].delta, 'diverges from raw-tick minTradeSize semantics');
});

test('AUDIT-BUG-N2: feeds/orderflow.mjs materializeBucket computes auction from coarse rowSize bucket instead of exact high/low price', () => {
  // rowSize = 10: trades at 100 (bid 5) and 104 (ask 2) both bucket to 100, high = 104.
  // Exact high price 104 traded ONLY ask=2 (bid=0, finished auction).
  // openalgo-charts computeFootprint records highBid=0, highAsk=2 at exact high 104 (tickSize=1, rowTicks=10).
  const ticks = [
    { time: 60, price: 100, qty: 5, side: 'bid', id: 1 },
    { time: 61, price: 104, qty: 2, side: 'ask', id: 2 },
  ];
  const ref = computeFootprint(60, ticks, 1, 10);
  assert.equal(ref.auction.highBid, 0);
  assert.equal(ref.auction.highAsk, 2);

  // feeds/orderflow.mjs:212-213 looks up entry.cells.get(bucketPrice(entry.high, entry.rowSize)),
  // mixing price 100 bidVol=5 into highBid -> false unfinished auction!
  const proc = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize: 10 });
  const [ofBar] = proc.mergeHistoricalTicks(ticks);
  assert.equal(ofBar.auction.highBid, 5, 'false highBid leaked from lower price in same rowSize bucket');
  assert.equal(ofBar.auction.highAsk, 2);
});

test('AUDIT-BUG-N3: feeds/orderflow.mjs out-of-order reverse backfill after tickBuffer trim leaves open/close/minDelta/maxDelta corrupted', () => {
  // maxTicks = 3: bar 60 gets newer half (t=90..91), then newer bars (t=120..122) trim bar 60 out of tickBuffer.
  // When reverse backfill later merges older half of bar 60 (t=60..61), recomputeDirtyBuckets (feeds/orderflow.mjs:316)
  // sees list.length(2) < oldEntry.tradeCount(4) and SKIPS recompute!
  const proc = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize: 1, maxTicks: 3 });
  proc.mergeHistoricalTicks([
    { time: 90, price: 110, qty: 5, side: 'ask', id: 10 },
    { time: 91, price: 112, qty: 5, side: 'ask', id: 11 },
    { time: 120, price: 120, qty: 1, side: 'ask', id: 20 },
    { time: 121, price: 121, qty: 1, side: 'ask', id: 21 },
    { time: 122, price: 122, qty: 1, side: 'ask', id: 22 },
  ]);
  // Now tickBuffer holds only [120, 121, 122]; bar 60's t=90..91 were trimmed.
  const bars = proc.mergeHistoricalTicks([
    { time: 60, price: 100, qty: 4, side: 'bid', id: 1 },
    { time: 61, price: 101, qty: 4, side: 'bid', id: 2 },
  ]);
  const bar60 = bars.find(b => b.time === 60);
  // True chronological: open=100, close=112, minDelta=-8, maxDelta=2.
  // Corrupted result: open=110, close=101, minDelta=0, maxDelta=10!
  assert.equal(bar60.open, 110, 'open stayed at newer tick');
  assert.equal(bar60.close, 101, 'close overwritten by older tick');
  assert.equal(bar60.minDelta, 0, 'minDelta missed initial -8 drawdown');
  assert.equal(bar60.maxDelta, 10, 'maxDelta inflated to +10');
});

test('AUDIT-BUG-N7: src/footprint-calc.js reaggregateFootprintBars with aggPeriodSec drops auction metadata', () => {
  const proc = createFootprintProcessor({ market: 'spot', interval: '1m', tickSize: 1 });
  const bars1m = proc.mergeHistoricalTicks([
    { time: 60, price: 100, qty: 3, side: 'bid', id: 1 },
    { time: 61, price: 102, qty: 4, side: 'ask', id: 2 },
    { time: 120, price: 103, qty: 5, side: 'ask', id: 3 },
  ]);
  assert.ok(bars1m[0].auction, 'source 1m bars have auction metadata');
  const { bars: bars5m } = reaggregateFootprintBars(bars1m, {
    rowSizeMode: 'manual',
    rowTicks: 1,
    tickSize: 1,
    aggPeriodSec: 300,
  });
  assert.equal(bars5m.length, 1);
  assert.equal(bars5m[0].auction, undefined, 'mergeBarsIntoBuckets (src/footprint-calc.js:294-310) drops auction');
});

test('AUDIT-BUG-N4: feeds/trade-backfill.mjs readFromTickRecorder coerces missing side to ask, biasing delta upward', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-audit-side-'));
  try {
    const fakeRecorder = {
      readRecords: () => [
        { type: 'trade', t: 1_700_000_000_000, px: 100, qty: 10, side: undefined, id: '1' },
      ],
    };
    const bf = createTradeBackfill({
      dataDirectory: tmpDir,
      tickRecorder: fakeRecorder,
      nowMs: () => 1_700_000_010_000,
      sleepImpl: async () => {},
      fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => [] }),
    });
    const res = await bf.backfill({
      market: 'spot',
      symbol: 'BTCUSDT',
      from: 1_700_000_000_000,
      to: 1_700_000_000_500,
      retainTicks: true,
    });
    // feeds/trade-backfill.mjs:1592 uses normalizeSide(rec.side) ?? 'ask'
    assert.equal(res.ticks[0].side, 'ask', 'unclassified tick silently coerced to ask');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AUDIT-BUG-N5: src/footprint-calc.js computeBarPocAndValueArea 1-row expansion vs TradingView/CME 2-row pair expansion', () => {
  // Asymmetric bar: POC=100 (vol 30), above: 101 (vol 10), 102 (vol 25); below: 99 (vol 12), 98 (vol 1).
  // Total = 78, 70% target = 54.6.
  // 1-row expansion (current): 30 -> compare 101(10) vs 99(12) -> picks 99 (acc=42) -> compare 101(10) vs 98(1) -> picks 101 (acc=52) -> picks 102 (acc=77) -> [99..102]
  // 2-row pair expansion (CME/TV): 30 -> compare (101+102=35) vs (99+98=13) -> picks 101 & 102 (acc=65 >= 54.6) -> [100..102]!
  const bar = {
    time: 60,
    rowSize: 1,
    cells: [
      { price: 102, bidVol: 12, askVol: 13 }, // 25
      { price: 101, bidVol: 5, askVol: 5 },   // 10
      { price: 100, bidVol: 15, askVol: 15 }, // 30 (POC)
      { price: 99, bidVol: 6, askVol: 6 },    // 12
      { price: 98, bidVol: 1, askVol: 0 },    // 1
    ],
  };
  const va = computeBarPocAndValueArea(bar, { valueAreaPercent: 0.7 });
  assert.equal(va.pocPrice, 100);
  assert.equal(va.vah, 102);
  assert.equal(va.val, 99, '1-row expansion includes 99 (whereas 2-row CME/TV stops at VAL=100)');
});

test('AUDIT-BUG-N6: feeds/orderflow.mjs priceStep jumps 10x at power-of-10 price boundary (99999 -> 100000)', () => {
  assert.equal(priceStep('spot', 51568.43), 10);
  assert.equal(priceStep('spot', 99999.99), 10);
  assert.equal(priceStep('spot', 100000.00), 100);
});

// ============================================================================
// 3. EMPTY-BAR PATH REPRODUCTION TESTS (ALL 4 CATEGORIES)
// ============================================================================

test('AUDIT-EMPTY-1 (Reconnect / resyncRequired): processLiveTrades with resyncRequired wipes all backfilled bars', () => {
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 10 });
  proc.mergeHistoricalTicks([
    { time: 60, price: 50000, qty: 1, side: 'ask', id: 1 },
    { time: 120, price: 50010, qty: 1, side: 'bid', id: 2 },
    { time: 180, price: 50020, qty: 1, side: 'ask', id: 3 },
  ]);
  assert.equal(proc.getFootprints().length, 3);

  // feeds/orderflow.mjs:794 calls clear() on resyncRequired, erasing bars 60, 120, 180!
  const { footprints } = proc.processLiveTrades(
    [{ time: 240, price: 50030, qty: 1, side: 'ask', id: 10 }],
    { resyncRequired: true },
  );
  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].time, 240, 'all 3 prior bars were wiped on resyncRequired');
});

test('AUDIT-EMPTY-2 (Tick ID Gap): detectIdGap with default restart policy wipes all existing bars', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    tickSize: 10,
    detectIdGap: true,
    // idGapPolicy defaults to 'restart' (feeds/orderflow.mjs:78)
  });
  proc.processLiveTrades([
    { time: 60, price: 50000, qty: 1, side: 'ask', id: 100 },
    { time: 120, price: 50010, qty: 1, side: 'ask', id: 101 },
  ]);
  assert.equal(proc.getFootprints().length, 2);

  // Gap: id 101 -> 105 triggers restartFootprint() at feeds/orderflow.mjs:815
  const { footprints } = proc.processLiveTrades([
    { time: 180, price: 50020, qty: 1, side: 'bid', id: 105 },
  ]);
  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].time, 180, 'bars 60 and 120 were wiped by id gap restart');
});

test('AUDIT-EMPTY-3 (Tick ID / Time Gap in tickRecorder): interior gap <= 5 minutes is NOT backfilled, leaving empty 1m bars', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-audit-gap-'));
  try {
    const baseMs = 1_700_000_000_000; // aligned start
    // tickRecorder has trades at t=0s and t=240s (4-minute interior gap -> bars at +60s, +120s, +180s missing!)
    // Because 240_000ms <= TICK_RECORDER_GAP_MS (300_000ms, feeds/trade-backfill.mjs:28,1606),
    // readFromTickRecorder treats [0s..240s] as a single covered segment and NEVER fetches the 3 missing 1m bars!
    const fakeRecorder = {
      readRecords: () => [
        { type: 'trade', t: baseMs, px: 100, qty: 1, side: 'ask', id: 1 },
        { type: 'trade', t: baseMs + 240_000, px: 101, qty: 1, side: 'bid', id: 500 },
      ],
    };
    let restCalls = 0;
    const bf = createTradeBackfill({
      dataDirectory: tmpDir,
      tickRecorder: fakeRecorder,
      nowMs: () => baseMs + 300_000,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        restCalls += 1;
        return { ok: true, status: 200, headers: new Headers(), json: async () => [] };
      },
    });
    const res = await bf.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: baseMs,
      to: baseMs + 240_000,
      retainTicks: true,
    });
    assert.equal(restCalls, 0, '4-minute interior gap was not detected as uncovered');
    assert.equal(res.ticks.length, 2, '3 interior 1m bars remain empty');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AUDIT-EMPTY-4 (Retention Cap): maxTicks trims tickBuffer and maxFootprints evicts oldest bars', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    tickSize: 1,
    maxFootprints: 3,
    maxTicks: 4,
  });
  const ticks = [
    { time: 60, price: 100, qty: 1, side: 'ask', id: 1 },
    { time: 120, price: 101, qty: 1, side: 'ask', id: 2 },
    { time: 180, price: 102, qty: 1, side: 'ask', id: 3 },
    { time: 240, price: 103, qty: 1, side: 'ask', id: 4 },
    { time: 300, price: 104, qty: 1, side: 'ask', id: 5 },
  ];
  const bars = proc.mergeHistoricalTicks(ticks);
  assert.equal(bars.length, 3, 'maxFootprints=3 evicted bars 60 and 120');
  assert.deepEqual(bars.map(b => b.time), [180, 240, 300]);
  assert.equal(proc.getTicks().length, 4, 'maxTicks=4 trimmed oldest tick');
});

test('AUDIT-EMPTY-5 (Interval Downscale after maxTicks trim): 5m -> 1m reaggregate wipes all older bars outside tickBuffer', () => {
  // 4 x 5m bars (0, 300, 600, 900), 3 ticks each = 12 ticks, but maxTicks = 3 (only covers bar 900)
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '5m',
    tickSize: 1,
    maxTicks: 3,
  });
  const ticks = [];
  let id = 1;
  for (const base of [0, 300, 600, 900]) {
    ticks.push({ time: base + 10, price: 100, qty: 1, side: 'ask', id: id++ });
    ticks.push({ time: base + 70, price: 101, qty: 1, side: 'bid', id: id++ });
    ticks.push({ time: base + 130, price: 102, qty: 1, side: 'ask', id: id++ });
  }
  const bars5m = proc.mergeHistoricalTicks(ticks);
  assert.equal(bars5m.length, 4);

  // Downscale 5m -> 1m: feeds/orderflow.mjs:688 (!isUpscaling && tickBuffer.length > 0) triggers rebuildFootprints()
  // which clears barBuckets and rebuilds ONLY from the 3 ticks left in tickBuffer (bar 900)!
  const bars1m = proc.reaggregate('1m');
  assert.equal(bars1m.length, 3, 'only 3 x 1m bars from last 5m bar survive; prior 15 minutes wiped');
  assert.ok(bars1m.every(b => b.time >= 900));
});

test('AUDIT-EMPTY-6 (Sibling Hub Inheritance on Interval Change): inheriting only getTicks() loses older bars on 1m -> 5m switch', () => {
  // Simulates market-service.mjs:1900-1902 where a new hub for 5m inherits sibling1m.getTicks() (trimmed by maxTicks)
  // instead of sibling1m.getFootprints() (full 2000-bar barBuckets).
  const sibling1m = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1, maxTicks: 5 });
  const ticks = [];
  for (let i = 0; i < 15; i++) {
    ticks.push({ time: i * 60 + 5, price: 100 + i, qty: 1, side: 'ask', id: i + 1 });
  }
  sibling1m.mergeHistoricalTicks(ticks);
  assert.equal(sibling1m.getFootprints().length, 15, '1m sibling holds all 15 bars in barBuckets');
  assert.equal(sibling1m.getTicks().length, 5, '1m sibling tickBuffer trimmed to last 5 ticks (5 minutes)');

  // New 5m hub inherits only sibling1m.getTicks()
  const newHub5m = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize: 1, maxTicks: 5 });
  newHub5m.mergeHistoricalTicks(sibling1m.getTicks());
  assert.equal(newHub5m.getFootprints().length, 1, 'only 1 of 3 five-minute bars survives sibling tick inheritance');
});

// ============================================================================
// 4. TRADINGVIEW FOOTPRINT SETTINGS GAP AUDIT
// ============================================================================

test('AUDIT-TV-SETTINGS: identifies TradingView / openalgo-charts footprint options missing from footprint-settings.js', () => {
  const primOpts = toFootprintPrimitiveOptions(DEFAULT_FOOTPRINT_SETTINGS);
  const missingInSettings = [
    'imbalanceThreshold',
    'atrPeriod',
    'atrFactor',
    'showCandle',
    'candleUpColor',
    'candleDownColor',
    'buyColor',
    'sellColor',
    'volumeColor',
    'textColorMode',
    'intensityScope',
    'compactNumbers',
    'volumeDivisor',
    'showEmptyRows',
    'showUnfinishedAuctions',
    'showZones',
    'markDivergence',
    'showVisibleProfile',
    'statsPosition',
    'timezone',
  ];
  for (const key of missingInSettings) {
    assert.equal(Object.hasOwn(DEFAULT_FOOTPRINT_SETTINGS, key), false, `expected ${key} to be currently missing in DEFAULT_FOOTPRINT_SETTINGS`);
    assert.equal(Object.hasOwn(primOpts, key), false, `expected ${key} to be currently missing in toFootprintPrimitiveOptions`);
  }
});
