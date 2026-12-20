import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import { createChartWorkspace, resolveInstrumentInput } from '../src/chart-workspace.js';

function padAscii(str, len) {
  return String(str).padEnd(len, ' ').slice(0, len);
}

function makeKrMasterLine(symbol, isin, name, group = 'ST') {
  const head = Buffer.from(padAscii(symbol, 9) + padAscii(isin, 12), 'ascii');
  const nameBuf = Buffer.alloc(40, 0x20);
  const rawName = Buffer.from(name, 'ascii');
  rawName.copy(nameBuf, 0, 0, Math.min(rawName.length, 40));
  const tail = Buffer.from(padAscii(group, 4), 'ascii');
  return Buffer.concat([head, nameBuf, tail]);
}

function makeKrMasterZip(filename, lines) {
  const body = Buffer.concat(lines.map(l => Buffer.concat([l, Buffer.from([10])])));
  return zipSync({ [filename]: new Uint8Array(body) });
}

function makeUsNasdaqTraded(rows) {
  const header = 'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares';
  const lines = rows.map(r => `Y|${r.symbol}|${r.name}|${r.venue}| |${r.etf ? 'Y' : 'N'}|100|N| |${r.symbol}|${r.symbol}|N`);
  return [header, ...lines].join('\n');
}

test('T12-1: feeds/catalog.mjs applies venue filter before 40-item slice, supports KR:/AMEX: prefixes, and trims leading whitespace', async t => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  // 50 KOSPI symbols + 5 KOSDAQ symbols all containing "00"
  const kospiLines = [
    makeKrMasterLine('005930', 'KR7005930003', 'SAMSUNG ELEC'),
  ];
  for (let i = 1; i <= 50; i++) {
    const code = `00${String(i).padStart(4, '0')}`;
    kospiLines.push(makeKrMasterLine(code, `KR7${code}0001`, `KOSPI CORP ${i}`));
  }
  const kosdaqLines = [];
  for (let i = 1; i <= 5; i++) {
    const code = `9000${String(i).padStart(2, '0')}`;
    kosdaqLines.push(makeKrMasterLine(code, `KR7${code}0002`, `KOSDAQ TECH ${i}`));
  }
  const konexLines = [
    makeKrMasterLine('800001', 'KR7800001003', 'KONEX BIO 1'),
  ];

  // 50 NASDAQ symbols + 4 NYSE symbols + 2 AMEX (NYSE American / NYSE Arca) symbols
  const usRows = [
    { symbol: 'AAPL', name: 'Apple Inc.', venue: 'Q', etf: false },
    { symbol: 'SENS', name: 'Senseonics Holdings', venue: 'A', etf: false },
    { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', venue: 'P', etf: true },
    { symbol: 'KO', name: 'Coca-Cola Company', venue: 'N', etf: false },
  ];
  for (let i = 1; i <= 50; i++) {
    usRows.push({ symbol: `MIXQ${String(i).padStart(2, '0')}`, name: `NASDAQ MIX ${i}`, venue: 'Q', etf: false });
  }
  for (let i = 1; i <= 4; i++) {
    usRows.push({ symbol: `MIXN${String(i).padStart(2, '0')}`, name: `NYSE MIX ${i}`, venue: 'N', etf: false });
  }

  const kospiZip = makeKrMasterZip('kospi_code.mst', kospiLines);
  const kosdaqZip = makeKrMasterZip('kosdaq_code.mst', kosdaqLines);
  const konexZip = makeKrMasterZip('konex_code.mst', konexLines);
  const usText = makeUsNasdaqTraded(usRows);

  globalThis.fetch = async url => {
    const s = String(url);
    if (s.includes('kospi_code.mst.zip')) return new Response(kospiZip, { status: 200 });
    if (s.includes('kosdaq_code.mst.zip')) return new Response(kosdaqZip, { status: 200 });
    if (s.includes('konex_code.mst.zip')) return new Response(konexZip, { status: 200 });
    if (s.includes('nasdaqtraded.txt')) return new Response(usText, { status: 200 });
    if (s.includes('api.upbit.com')) return new Response(JSON.stringify([{ market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' }]), { status: 200 });
    if (s.includes('exchangeInfo')) return new Response(JSON.stringify({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', isSpotTradingAllowed: true, baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] }] }), { status: 200 });
    return new Response('not found', { status: 404 });
  };

  const mod = await import(`../feeds/catalog.mjs?t12=${Date.now()}`);

  // 1) Venue filter before 40-item slice: KOSDAQ:00 must return all 5 KOSDAQ items (not starved by 50 KOSPI items)
  const kosdaqRes = await mod.searchAll('kr', 'KOSDAQ:00');
  assert.equal(kosdaqRes.length, 5);
  assert.ok(kosdaqRes.every(r => r.exchange === 'kr' && r.name.endsWith('· KOSDAQ')));

  // Venue filter before 40-item slice for US: NYSE:MIX must return all 4 NYSE items (not starved by 50 NASDAQ items)
  const nyseRes = await mod.searchAll('us', 'NYSE:MIX');
  assert.equal(nyseRes.length, 4);
  assert.ok(nyseRes.every(r => r.exchange === 'us' && r.name.endsWith('· NYSE')));

  // 2) KR: prefix
  const krRes = await mod.searchAll('us', 'KR:005930');
  assert.equal(krRes.length, 1);
  assert.equal(krRes[0].symbol, '005930');
  assert.equal(krRes[0].exchange, 'kr');

  // 3) AMEX: prefix (includes NYSE American and NYSE Arca; excludes NASDAQ and plain NYSE)
  const amexAll = await mod.searchAll('kr', 'AMEX:');
  assert.deepEqual(amexAll.map(r => r.symbol).sort(), ['SENS', 'SPY']);
  assert.ok(amexAll.every(r => r.exchange === 'us'));

  const amexSpy = await mod.searchAll('kr', 'AMEX:SPY');
  assert.equal(amexSpy.length, 1);
  assert.equal(amexSpy[0].symbol, 'SPY');

  // 4) Leading whitespace before prefix
  const wsKrx = await mod.searchAll('us', '   KRX:005930');
  assert.equal(wsKrx.length, 1);
  assert.equal(wsKrx[0].symbol, '005930');
  assert.equal(wsKrx[0].exchange, 'kr');

  const wsKr = await mod.searchAll('us', '  KR : 005930 ');
  assert.equal(wsKr.length, 1);
  assert.equal(wsKr[0].symbol, '005930');
  assert.equal(wsKr[0].exchange, 'kr');

  const wsAmex = await mod.searchAll('kr', '  \tAMEX:SENS ');
  assert.equal(wsAmex.length, 1);
  assert.equal(wsAmex[0].symbol, 'SENS');
  assert.equal(wsAmex[0].exchange, 'us');
});

test('T12-2a: resolveInstrumentInput resolves prefixes, normalizes whitespace, and rejects invalid inputs', () => {
  assert.deepEqual(resolveInstrumentInput('KRX:005930', 'crypto'), {
    ok: true, exchange: 'kr', symbol: '005930', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('  KR: 005930 ', 'us'), {
    ok: true, exchange: 'kr', symbol: '005930', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('KOSDAQ:035720', 'crypto'), {
    ok: true, exchange: 'kr', symbol: '035720', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('AMEX:SPY', 'kr'), {
    ok: true, exchange: 'us', symbol: 'SPY', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('NASDAQ:AAPL', 'kr'), {
    ok: true, exchange: 'us', symbol: 'AAPL', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('UPBIT:KRW-BTC', 'crypto'), {
    ok: true, exchange: 'upbit', symbol: 'KRW-BTC', changed: true,
  });
  assert.deepEqual(resolveInstrumentInput('BTCUSDT', 'crypto'), {
    ok: true, exchange: 'crypto', symbol: 'BTCUSDT', changed: false,
  });

  // Invalid cases
  assert.equal(resolveInstrumentInput('FOO:005930', 'crypto').ok, false);
  assert.equal(resolveInstrumentInput('KRX:', 'crypto').ok, false);
  assert.equal(resolveInstrumentInput('KRX:AAPL', 'crypto').ok, false);
  assert.equal(resolveInstrumentInput('US:005930', 'crypto').ok, false);
  assert.equal(resolveInstrumentInput('삼성전자', 'kr').ok, false);
  assert.equal(resolveInstrumentInput('005930', 'us').ok, false);
  assert.equal(resolveInstrumentInput('   ', 'crypto').ok, false);
});

function makeWorkspacePayload(symbol, exchange, interval = '5m') {
  return {
    layout: {
      rows: 1,
      columns: 1,
      preset: '1x1',
      rowWeights: [1],
      columnWeights: [1],
      slots: [{ paneId: 'cell-1', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }],
    },
    panes: [{
      id: 'cell-1',
      symbol,
      exchange,
      interval,
      chartType: 'candlestick',
      chart: { version: 2, timezone: 'Asia/Seoul', indicators: [], drawings: [] },
    }],
    activePaneId: 'cell-1',
    links: { viewport: false, crosshair: false },
  };
}

function createMinimalWorkspaceHarness() {
  class FakeEl {
    constructor(tag = 'div', ownerDoc = null) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = ownerDoc;
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
      this.textContent = '';
      this.hidden = false;
    }
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
    removeChild(child) { this.children = this.children.filter(c => c !== child); return child; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    addEventListener() {}
    removeEventListener() {}
    getBoundingClientRect() { return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600 }; }
  }
  const fakeDoc = { createElement(tag) { return new FakeEl(tag, fakeDoc); } };
  const listeners = new Map();
  const widget = {
    isDestroyed: false,
    _symbol: 'BTCUSDT',
    _exchange: 'crypto',
    _interval: '5m',
    symbol() { return this._symbol; },
    exchange() { return this._exchange; },
    interval() { return this._interval; },
    chartType() { return 'candlestick'; },
    setSymbol(sym, ex) {
      this._symbol = sym;
      if (ex !== undefined) this._exchange = ex;
      for (const fn of listeners.get('symbol') ?? []) fn({ symbol: this._symbol, exchange: this._exchange });
    },
    setInterval(iv) {
      this._interval = iv;
      for (const fn of listeners.get('interval') ?? []) fn({ interval: iv });
    },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
      return () => listeners.get(evt)?.delete(fn);
    },
    chart: {
      on() { return () => {}; },
      timezone() { return 'Asia/Seoul'; },
      setTimezone() {},
      timeScale() { return { subscribeVisibleLogicalRangeChange() { return () => {}; } }; },
    },
    series: {
      priceScale() { return { setOptions() {} }; },
      getData() { return []; },
    },
  };
  const cell = { id: 'cell-1', widget, element: new FakeEl('div', fakeDoc) };
  const grid = {
    isDestroyed: false,
    ready: Promise.resolve(),
    cells() { return [cell]; },
    active() { return cell; },
    on() { return () => {}; },
    getLayout() { return { preset: '1x1', links: { viewport: false, crosshair: false } }; },
    getWorkspace() {
      return makeWorkspacePayload(widget.symbol(), widget.exchange(), widget.interval());
    },
    applyWorkspace(doc) {
      const p = doc?.panes?.[0];
      if (p) {
        widget._symbol = p.symbol;
        widget._exchange = p.exchange;
        widget._interval = p.interval || '5m';
      }
      return { applied: true };
    },
    destroy() { this.isDestroyed = true; },
  };
  const mem = new Map();
  const syncStorage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(k, String(v)); },
    removeItem(k) { mem.delete(k); },
  };
  return { widget, cell, grid, syncStorage, container: new FakeEl('div', fakeDoc), mem };
}

test('T12-2b: chart-workspace resolves prefixed raw symbol on Enter, reverts invalid input with toast, and sanitizes restoreLast', async () => {
  const { widget, grid, syncStorage, container } = createMinimalWorkspaceHarness();
  const toasts = [];
  const activeEvents = [];

  const ws = createChartWorkspace({
    container,
    storage: syncStorage,
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: () => grid,
    client: {
      onDepth() { return () => {}; },
      onFootprint() { return () => {}; },
      onFootprintBackfill() { return () => {}; },
      onHeatmap() { return () => {}; },
      onQuote() { return () => {}; },
      onStatus() { return () => {}; },
    },
    onToast(msg, kind) { toasts.push({ msg, kind }); },
    onActiveChange(p) { activeEvents.push({ exchange: p.exchange, symbol: p.symbol }); },
  });

  await ws.ready;
  assert.equal(widget.exchange(), 'crypto');
  assert.equal(widget.symbol(), 'BTCUSDT');

  // 1) Simulate pressing Enter with "KRX:005930" while current exchange is "crypto"
  widget.setSymbol('KRX:005930', 'crypto');
  assert.equal(widget.exchange(), 'kr');
  assert.equal(widget.symbol(), '005930');
  assert.deepEqual(activeEvents.at(-1), { exchange: 'kr', symbol: '005930' });

  // 2) Simulate pressing Enter with leading-space "  AMEX:SPY "
  widget.setSymbol('  AMEX:SPY ', 'kr');
  assert.equal(widget.exchange(), 'us');
  assert.equal(widget.symbol(), 'SPY');

  // 3) Simulate pressing Enter with invalid raw input "FOO:BAR" -> must keep previous valid (us:SPY) and toast
  const toastCountBefore = toasts.length;
  widget.setSymbol('FOO:BAR', 'us');
  assert.equal(widget.exchange(), 'us');
  assert.equal(widget.symbol(), 'SPY');
  assert.equal(toasts.length, toastCountBefore + 1);
  assert.equal(toasts.at(-1).kind, 'warn');
  assert.match(toasts.at(-1).msg, /FOO:BAR/);
  assert.match(toasts.at(-1).msg, /SPY/);

  // 4) Simulate corrupted autosave with raw "KRX:005930" under "crypto" -> restoreLast() resolves to kr:005930 and repairs autosave
  const metaKey = 'market-desk-workspaces-meta-v1';
  syncStorage.setItem(metaKey, JSON.stringify({
    activeId: null,
    panelStates: {},
    cellStates: {},
    lastAutosave: {
      grid: makeWorkspacePayload('KRX:005930', 'crypto', '5m'),
      panelState: null,
      cellStates: {},
      activeWorkspaceId: null,
      savedAt: Date.now(),
    },
  }));
  const r1 = await ws.restoreLast();
  assert.equal(r1.restored, true);
  assert.equal(widget.exchange(), 'kr');
  assert.equal(widget.symbol(), '005930');
  const savedAfterR1 = JSON.parse(syncStorage.getItem(metaKey));
  assert.equal(savedAfterR1.lastAutosave.grid.panes[0].exchange, 'kr');
  assert.equal(savedAfterR1.lastAutosave.grid.panes[0].symbol, '005930');

  // 5) Simulate corrupted autosave with unresolvable "BAD:!!!" under "us" -> restoreLast() falls back to us:AAPL and warns
  const toastBeforeR2 = toasts.length;
  syncStorage.setItem(metaKey, JSON.stringify({
    activeId: null,
    panelStates: {},
    cellStates: {},
    lastAutosave: {
      grid: makeWorkspacePayload('BAD:!!!', 'us', '5m'),
      panelState: null,
      cellStates: {},
      activeWorkspaceId: null,
      savedAt: Date.now(),
    },
  }));
  const r2 = await ws.restoreLast();
  assert.equal(r2.restored, true);
  assert.equal(widget.exchange(), 'us');
  assert.equal(widget.symbol(), 'AAPL');
  assert.equal(toasts.length, toastBeforeR2 + 1);
  assert.equal(toasts.at(-1).kind, 'warn');

  ws.destroy();
});

test('T12-3: src/main.js remembers last quoted symbol per exchange and retries rankings on tab click after failure', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

  // 1) Per-exchange last quoted symbol memory
  assert.match(src, /const lastQuotedSymbolByExchange = new Map\(\);/);
  assert.match(src, /function rememberQuotedSymbol\(exchange, symbol\)/);
  assert.match(src, /function getTargetSymbolForExchange\(exchange\)/);

  // Records only when quote data actually arrived (latestBarTime > -Infinity or bars present without error)
  assert.match(src, /if \(payload\.latestBarTime > -Infinity\)\s*\{\s*rememberQuotedSymbol\(payload\.exchange, payload\.symbol\);/);
  assert.match(src, /!payload\.event\?\.error[\s\S]{0,160}rememberQuotedSymbol\(payload\.exchange, payload\.symbol\)/);

  // Uses remembered symbol on both market tab click and venue change
  assert.match(src, /marketsNav\?\.addEventListener\('click'[\s\S]*?widget\.setSymbol\(getTargetSymbolForExchange\(exchange\), exchange\)/);
  assert.match(src, /venue\?\.addEventListener\('change'[\s\S]*?widget\.setSymbol\(getTargetSymbolForExchange\(venue\.value\), venue\.value\)/);

  // 2) Rankings failure tracking + retry on market tab click
  assert.match(src, /let rankingsLoading = false;/);
  assert.match(src, /let rankingsFailed = false;/);
  assert.match(src, /rankingsFailed = true;/);
  assert.match(src, /if \(!rankings && rankingsFailed && !rankingsLoading\)\s*\{\s*loadRankings\(\);/);
});
