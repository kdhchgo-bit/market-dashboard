import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketEngine } from '../market-service.mjs';
import { deskClient } from '../src/desk-client.js';
import { mountScreener } from '../src/screener.js';
import { markets } from '../src/markets.js';

const bundledRanksFile = fileURLToPath(new URL('../data/market-cap.json', import.meta.url));
const bundledRanks = JSON.parse(readFileSync(bundledRanksFile, 'utf8'));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUtcDateCompact(sec) {
  return new Date(sec * 1000).toISOString().slice(0, 10).replaceAll('-', '');
}

function makeBars({ count = 30, endSec, stepSec = 86400, closes, volumes }) {
  const start = Math.floor(endSec / stepSec) * stepSec - (count - 1) * stepSec;
  return Array.from({ length: count }, (_, i) => {
    const close = typeof closes === 'function' ? closes(i) : 100 + i;
    const volume = typeof volumes === 'function' ? volumes(i) : 1000;
    return {
      time: start + i * stepSec,
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
      volume,
    };
  });
}

function toNaverDaily(bars) {
  return bars.map(b => ({
    localDate: makeUtcDateCompact(b.time),
    openPrice: b.open,
    highPrice: b.high,
    lowPrice: b.low,
    closePrice: b.close,
    accumulatedTradingVolume: b.volume,
  }));
}

function toYahooChart(bars) {
  return {
    chart: {
      result: [{
        timestamp: bars.map(b => b.time),
        indicators: {
          quote: [{
            open: bars.map(b => b.open),
            high: bars.map(b => b.high),
            low: bars.map(b => b.low),
            close: bars.map(b => b.close),
            volume: bars.map(b => b.volume),
          }],
        },
      }],
    },
  };
}

function toBinanceKlines(bars) {
  return bars.map(b => [
    b.time * 1000,
    String(b.open),
    String(b.high),
    String(b.low),
    String(b.close),
    String(b.volume),
  ]);
}

function toUpbitDays(bars) {
  return [...bars].reverse().map(b => ({
    candle_date_time_utc: new Date(b.time * 1000).toISOString().slice(0, 19),
    opening_price: b.open,
    high_price: b.high,
    low_price: b.low,
    trade_price: b.close,
    candle_acc_trade_volume: b.volume,
  }));
}

function abortErrorFor(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  if (typeof signal?.reason === 'string') return new DOMException(signal.reason, 'AbortError');
  return new DOMException('The operation was aborted.', 'AbortError');
}

function setupMockFetch(t, handler) {
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const signal = init?.signal;
    if (signal?.aborted) return Promise.reject(abortErrorFor(signal));
    const responsePromise = Promise.resolve().then(() => handler(new URL(String(url)), init));
    if (!signal) return responsePromise;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortErrorFor(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      responsePromise.then(
        res => {
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        err => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  });
}

function makeTempEngine(t, { ranksData, useBundled = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-screener-test-'));
  const ranksFile = useBundled
    ? join(dir, 'absent-user-ranks.json')
    : join(dir, 'ranks.json');
  if (!useBundled) {
    writeFileSync(ranksFile, JSON.stringify(ranksData));
  }
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: useBundled ? bundledRanksFile : ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return engine;
}

function createScreenerDomEnv(t) {
  const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);
  const toDatasetKey = attr => attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

  function matchesSimple(el, part) {
    let rest = part.trim();
    if (!rest) return false;
    const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[1].length);
    }
    while (rest.length > 0) {
      if (rest[0] === '.') {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '#') {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || el.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
        if (!m) return false;
        const [, attr, expected] = m;
        let hasAttr = el.hasAttribute(attr);
        let actual = el.getAttribute(attr);
        if (!hasAttr && attr.startsWith('data-')) {
          const dsKey = toDatasetKey(attr);
          if (Object.hasOwn(el.dataset, dsKey)) {
            hasAttr = true;
            actual = String(el.dataset[dsKey]);
          }
        }
        if (!hasAttr) return false;
        if (expected !== undefined && actual !== expected) return false;
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSingle(el, selector) {
    const parts = selector.trim().split(/\s+/);
    let current = el;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (!current) return false;
      if (i === parts.length - 1) {
        if (!matchesSimple(current, parts[i])) return false;
        current = current.parentNode;
      } else {
        while (current && !matchesSimple(current, parts[i])) current = current.parentNode;
        if (!current) return false;
        current = current.parentNode;
      }
    }
    return true;
  }

  function matchesSelector(el, selector) {
    return selector.split(',').some(sel => matchesSingle(el, sel));
  }

  function parseHtmlInto(root, html, doc) {
    const stack = [root];
    const tokenRegex = /<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*)>|([^<]+)/g;
    let match;
    while ((match = tokenRegex.exec(html)) !== null) {
      const [, closeTag, openTag, attrText, text] = match;
      const parent = stack[stack.length - 1];
      if (closeTag) {
        const target = closeTag.toUpperCase();
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === target) {
            stack.length = i;
            break;
          }
        }
      } else if (openTag) {
        const node = doc.createElement(openTag);
        if (attrText && attrText.trim()) {
          const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
          let am;
          while ((am = attrRegex.exec(attrText)) !== null) {
            node.setAttribute(am[1], am[2] ?? am[3] ?? am[4] ?? '');
          }
        }
        parent.appendChild(node);
        if (!VOID_TAGS.has(node.tagName)) stack.push(node);
      } else if (text && text.trim() !== '') {
        parent.appendChild(doc.createTextNode(text));
      }
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = tagName.toUpperCase();
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this._listeners = new Map();
      this._text = '';
      this._value = '';
      this.hidden = false;
      this.disabled = false;
      this.selected = false;
      this.min = '';
      this.max = '';
      this._classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(n => this._classes.add(n)),
        remove: (...names) => names.forEach(n => this._classes.delete(n)),
        contains: name => this._classes.has(name),
      };
      this.validity = {
        get valid() {
          return this._check();
        },
        _check: () => {
          if (this.tagName !== 'INPUT' || this.getAttribute('type') !== 'number') return true;
          const raw = String(this._value ?? '').trim();
          if (raw === '') return true;
          const n = Number(raw);
          if (!Number.isFinite(n)) return false;
          if (this.min !== '' && n < Number(this.min)) return false;
          if (this.max !== '' && n > Number(this.max)) return false;
          return true;
        },
      };
    }

    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.querySelectorAll('option');
        const picked = opts.find(o => o.selected) ?? opts[0];
        return picked ? picked.value : '';
      }
      return this._value;
    }

    set value(v) {
      const next = String(v ?? '');
      this._value = next;
      if (this.tagName === 'SELECT') {
        for (const opt of this.querySelectorAll('option')) opt.selected = opt.value === next;
      }
    }

    get valueAsNumber() {
      const raw = String(this.value ?? '').trim();
      if (raw === '') return Number.NaN;
      return Number(raw);
    }

    get innerHTML() {
      return this._innerHTML ?? '';
    }

    set innerHTML(html) {
      this._innerHTML = String(html);
      for (const c of [...this.children]) this.removeChild(c);
      this._text = '';
      parseHtmlInto(this, this._innerHTML, this.ownerDocument);
    }

    get textContent() {
      if (this.nodeType === 3) return this._text;
      if (!this.children.length) return this._text;
      return this.children.map(c => c.textContent).join('');
    }

    set textContent(v) {
      const text = v == null ? '' : String(v);
      if (this.nodeType === 3) {
        this._text = text;
        return;
      }
      for (const c of [...this.children]) this.removeChild(c);
      this._text = text;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'name') this.name = str;
      if (name === 'value') this._value = str;
      if (name === 'min') this.min = str;
      if (name === 'max') this.max = str;
      if (name === 'selected') this.selected = true;
      if (name === 'hidden') this.hidden = true;
      if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    appendChild(node) {
      if (node.nodeType === 11) {
        for (const child of [...node.children]) this.appendChild(child);
        return node;
      }
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }

    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        node.parentNode = null;
      }
      return node;
    }

    append(...nodes) {
      for (const item of nodes) {
        this.appendChild(typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item);
      }
    }

    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      this._text = '';
      this.append(...nodes);
    }

    insertCell() {
      const td = this.ownerDocument.createElement('td');
      this.appendChild(td);
      return td;
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const evt = { type: event.type, target: event.target ?? this, ...event };
      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const propHandler = node[`on${evt.type}`];
        if (typeof propHandler === 'function') propHandler(evt);
        for (const fn of [...(node._listeners.get(evt.type) ?? [])]) fn(evt);
        node = node.parentNode;
      }
      return true;
    }

    matches(selector) {
      return matchesSelector(this, selector);
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const visit = node => {
        for (const c of node.children) {
          if (c.nodeType === 1 && c.matches(selector)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    focus() {}
  }

  const doc = {
    createElement: tag => new FakeElement(tag, doc, 1),
    createTextNode: text => {
      const n = new FakeElement('#text', doc, 3);
      n._text = String(text ?? '');
      return n;
    },
    createDocumentFragment: () => new FakeElement('#fragment', doc, 11),
    getElementById: id => doc.body.querySelector(`#${id}`),
  };
  doc.body = doc.createElement('body');

  const fakeWindow = {
    _listeners: new Map(),
    addEventListener(t, fn) {
      if (!this._listeners.has(t)) this._listeners.set(t, new Set());
      this._listeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      this._listeners.get(t)?.delete(fn);
    },
    dispatchEvent() {
      return true;
    },
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  globalThis.document = doc;
  globalThis.window = fakeWindow;
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.localStorage = prevStorage;
  });

  return { doc };
}

test('1a. screener.page pagination (offset, fixed pageSize=6), group filtering (kr/us/crypto), and rank sorting against data/market-cap.json', async t => {
  const nowSec = Math.floor(Date.now() / 1000);
  const fetchedSymbols = [];

  setupMockFetch(t, async url => {
    const host = url.hostname;
    if (host === 'api.stock.naver.com') {
      const parts = url.pathname.split('/');
      const symbol = parts[4];
      fetchedSymbols.push(`kr:${symbol}`);
      return Response.json(toNaverDaily(makeBars({ endSec: nowSec - 86400 })));
    }
    if (host === 'query1.finance.yahoo.com') {
      const symbol = decodeURIComponent(url.pathname.split('/').pop());
      fetchedSymbols.push(`us:${symbol}`);
      return Response.json(toYahooChart(makeBars({ endSec: nowSec - 86400 })));
    }
    if (host === 'api.binance.com' || host === 'fapi.binance.com') {
      const symbol = url.searchParams.get('symbol');
      fetchedSymbols.push(`binance:${symbol}`);
      return Response.json(toBinanceKlines(makeBars({ endSec: nowSec - 86400 })));
    }
    if (host === 'api.upbit.com') {
      const symbol = url.searchParams.get('market');
      fetchedSymbols.push(`upbit:${symbol}`);
      return Response.json(toUpbitDays(makeBars({ endSec: nowSec - 86400 })));
    }
    throw new Error('Unexpected fetch URL: ' + url.toString());
  });

  const engine = makeTempEngine(t, { useBundled: true });

  // KR page 0 (fixed pageSize=6 even if extra limit param is supplied)
  const kr0 = await engine.call('screener.page', { group: 'kr', interval: 'D', offset: 0, limit: 2 });
  assert.equal(kr0.rankedAt, bundledRanks.fetchedAt);
  assert.equal(kr0.total, 100);
  assert.equal(kr0.withinTop100, 100);
  assert.equal(kr0.items.length, 6);
  assert.equal(kr0.next, 6);
  assert.deepEqual(
    kr0.items.map(r => r.symbol),
    bundledRanks.kr.slice(0, 6).map(r => r.instrument),
  );
  assert.deepEqual(kr0.items.map(r => r.rank), [1, 2, 3, 4, 5, 6]);
  assert.ok(kr0.items.every(r => r.exchange === 'kr' && r.error === undefined));

  // KR page 1 (offset 6 -> ranks 7..12)
  const kr1 = await engine.call('screener.page', { group: 'kr', interval: 'D', offset: 6 });
  assert.equal(kr1.items.length, 6);
  assert.equal(kr1.next, 12);
  assert.deepEqual(
    kr1.items.map(r => r.symbol),
    bundledRanks.kr.slice(6, 12).map(r => r.instrument),
  );
  assert.deepEqual(kr1.items.map(r => r.rank), [7, 8, 9, 10, 11, 12]);

  // KR tail page (offset '96' -> remaining 4 rows, next: null)
  const krTail = await engine.call('screener.page', { group: 'kr', interval: 'D', offset: '96' });
  assert.equal(krTail.items.length, 4);
  assert.equal(krTail.next, null);
  assert.deepEqual(krTail.items.map(r => r.rank), [97, 98, 99, 100]);
  assert.deepEqual(
    krTail.items.map(r => r.symbol),
    bundledRanks.kr.slice(96, 100).map(r => r.instrument),
  );

  // US group filtering & rank order
  const us0 = await engine.call('screener.page', { group: 'us', interval: 'D', offset: 0 });
  assert.equal(us0.total, 100);
  assert.equal(us0.withinTop100, 100);
  assert.equal(us0.items.length, 6);
  assert.equal(us0.next, 6);
  assert.deepEqual(
    us0.items.map(r => r.symbol),
    bundledRanks.us.slice(0, 6).map(r => r.instrument),
  );
  assert.ok(us0.items.every(r => r.exchange === 'us'));

  // Crypto group filtering (linked instruments only, preserves rank order, supplements beyond top 100)
  const expectedCryptoLinked = bundledRanks.crypto
    .filter(r => markets[r.exchange]?.format.test(r.instrument))
    .slice(0, 100);
  const crypto0 = await engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0 });
  assert.equal(crypto0.total, expectedCryptoLinked.length);
  assert.equal(crypto0.withinTop100, expectedCryptoLinked.filter(r => r.rank <= 100).length);
  assert.ok(crypto0.withinTop100 < 100, 'crypto supplements unlinked top-100 ranks from rank > 100');
  assert.equal(crypto0.items.length, 6);
  assert.equal(crypto0.next, 6);
  assert.deepEqual(
    crypto0.items.map(r => [r.rank, r.exchange, r.symbol]),
    expectedCryptoLinked.slice(0, 6).map(r => [r.rank, r.exchange, r.instrument]),
  );
  for (let i = 1; i < crypto0.items.length; i++) {
    assert.ok(crypto0.items[i].rank > crypto0.items[i - 1].rank, 'ranks must remain strictly ascending');
  }

  // Input validation guards
  await assert.rejects(engine.call('screener.page', { group: 'fx', interval: 'D', offset: 0 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(engine.call('screener.page', { group: 'kr', interval: 'D', offset: -1 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(engine.call('screener.page', { group: 'kr', interval: 'D', offset: '100' }), { code: 'INVALID_ARGUMENT' });
  assert.ok(fetchedSymbols.length >= 28);
});

test('1b. screener.page indicator values + UI filtering (market, rsiMin, rsiMax, rvolMin/volumeMin) preserving rank order', async t => {
  const nowSec = Math.floor(Date.now() / 1000);
  // First 6 linked crypto items in data/market-cap.json:
  // BTCUSDT (spot), ETHUSDT (spot), KRW-USDT (upbit), BNBUSDT (spot), USDCUSDT (spot), XRPUSDT (spot)
  const cryptoPage0 = bundledRanks.crypto
    .filter(r => markets[r.exchange]?.format.test(r.instrument))
    .slice(0, 6);

  // Assign distinct RSI(14) & relativeVolume profiles per symbol:
  // 0: strong uptrend (RSI = 100) + high volume (RVOL = 3.0)
  // 1: steady downtrend (RSI = 0) + high volume (RVOL = 2.5)
  // 2: alternating mild trend (RSI ~ 50..65) + normal volume (RVOL = 1.0)
  // 3: uptrend (RSI = 100) + low volume (RVOL = 0.5)
  // 4: flat close (RSI ~ 0..50) -> alternating small up/down giving RSI ~ 66.7, RVOL = 2.0
  // 5: mild downtrend (RSI ~ 33.3), RVOL = 4.0
  const profiles = new Map([
    [cryptoPage0[0].instrument, { closes: i => 100 + i * 2, volumes: i => (i === 29 ? 3000 : 1000) }],
    [cryptoPage0[1].instrument, { closes: i => 200 - i * 2, volumes: i => (i === 29 ? 2500 : 1000) }],
    [cryptoPage0[2].instrument, { closes: i => 1000 + (i % 2 === 0 ? 1 : 0), volumes: () => 1000 }],
    [cryptoPage0[3].instrument, { closes: i => 50 + i, volumes: i => (i === 29 ? 500 : 1000) }],
    [cryptoPage0[4].instrument, { closes: i => 100 + i * 0.5 + (i % 2 === 0 ? 0 : -1.5), volumes: i => (i === 29 ? 2000 : 1000) }],
    [cryptoPage0[5].instrument, { closes: i => 100 - i * 0.5 + (i % 2 === 0 ? 0 : 1.5), volumes: i => (i === 29 ? 4000 : 1000) }],
  ]);

  // Slice to first 6 linked crypto + 1 kr row so refresh() finishes in a single screener.page request.
  const miniRanks = {
    fetchedAt: bundledRanks.fetchedAt,
    kr: bundledRanks.kr.slice(0, 1),
    us: bundledRanks.us.slice(0, 1),
    crypto: cryptoPage0,
  };

  setupMockFetch(t, async url => {
    const endSec = nowSec - 86400;
    if (url.hostname === 'api.binance.com') {
      const symbol = url.searchParams.get('symbol');
      const p = profiles.get(symbol);
      return Response.json(toBinanceKlines(makeBars({ endSec, closes: p.closes, volumes: p.volumes })));
    }
    if (url.hostname === 'api.upbit.com') {
      const symbol = url.searchParams.get('market');
      const p = profiles.get(symbol);
      return Response.json(toUpbitDays(makeBars({ endSec, closes: p.closes, volumes: p.volumes })));
    }
    if (url.hostname === 'api.stock.naver.com') {
      return Response.json(toNaverDaily(makeBars({ endSec })));
    }
    throw new Error('Unexpected fetch URL: ' + url.toString());
  });

  const engine = makeTempEngine(t, { ranksData: miniRanks });

  // Server-side screener.page returns rank-ordered items with computed RSI & RVOL
  // (ignoring client-only filter params like rsiMin/rsiMax/rvolMin if supplied).
  const rawPage = await engine.call('screener.page', {
    group: 'crypto',
    interval: 'D',
    offset: 0,
    rsiMin: 50,
    rsiMax: 80,
    rvolMin: 2,
  });
  assert.equal(rawPage.items.length, 6);
  assert.equal(rawPage.items[0].rsi, 100);
  assert.equal(rawPage.items[0].relativeVolume, 3);
  assert.equal(rawPage.items[1].rsi, 0);
  assert.equal(rawPage.items[1].relativeVolume, 2.5);
  assert.equal(rawPage.items[3].relativeVolume, 0.5);
  assert.equal(rawPage.items[5].relativeVolume, 4);

  // Client-side UI filtering in src/screener.js over real screener.page responses
  const { doc } = createScreenerDomEnv(t);
  const origGetScreener = deskClient.getScreener;
  deskClient.getScreener = (params, opts) => engine.call('screener.page', params, opts);
  t.after(() => { deskClient.getScreener = origGetScreener; });

  const panel = doc.createElement('div');
  panel.id = 'screener';
  doc.body.appendChild(panel);

  const screener = mountScreener({ getMarket: () => 'crypto', container: panel });
  t.after(() => screener.destroy());
  screener.setActive(true);

  for (let i = 0; i < 60 && panel.querySelectorAll('tbody tr[data-key]').length < 6; i++) {
    await sleep(25);
  }
  const allKeys = panel.querySelectorAll('tbody tr[data-key]').map(tr => tr.dataset.key);
  assert.deepEqual(allKeys, cryptoPage0.map(r => `${r.exchange}/${r.instrument}`));

  const rsiMin = panel.querySelector('input[name="rsiMin"]');
  const rsiMax = panel.querySelector('input[name="rsiMax"]');
  const volumeMin = panel.querySelector('input[name="volumeMin"]');

  // Filter: rsiMin=30, rsiMax=100, rvolMin(volumeMin)=2 -> keeps items 0 (rsi=100, rvol=3), 4 (rsi~66.7, rvol=2), 5 (rsi~33.3, rvol=4)
  rsiMin.value = '30';
  rsiMax.value = '100';
  volumeMin.value = '2';
  rsiMin.dispatchEvent({ type: 'input' });

  const expectedFiltered = rawPage.items
    .filter(r => r.rsi >= 30 && r.rsi <= 100 && r.relativeVolume >= 2)
    .map(r => `${r.exchange}/${r.symbol}`);
  assert.equal(expectedFiltered.length, 3);
  assert.deepEqual(
    panel.querySelectorAll('tbody tr[data-key]').map(tr => tr.dataset.key),
    expectedFiltered,
  );

  // Narrower rsiMax=70 excludes item 0 (rsi=100) while preserving rank order
  rsiMax.value = '70';
  rsiMax.dispatchEvent({ type: 'input' });
  assert.deepEqual(
    panel.querySelectorAll('tbody tr[data-key]').map(tr => tr.dataset.key),
    rawPage.items
      .filter(r => r.rsi >= 30 && r.rsi <= 70 && r.relativeVolume >= 2)
      .map(r => `${r.exchange}/${r.symbol}`),
  );

  // Invalid filter range (rsiMin > rsiMax) displays validation message and 0 data rows
  rsiMin.value = '80';
  rsiMin.dispatchEvent({ type: 'input' });
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 0);
  assert.match(panel.querySelector('[data-results]').textContent, /RSI 범위/);

  // Market filter switch to 'kr' fetches KR universe via screener.page
  rsiMin.value = '';
  rsiMax.value = '';
  volumeMin.value = '';
  const marketSelect = panel.querySelector('select[name="market"]');
  marketSelect.value = 'kr';
  marketSelect.dispatchEvent({ type: 'change' });

  for (let i = 0; i < 60 && panel.querySelectorAll('tbody tr[data-key]')[0]?.dataset.key !== 'kr/005930'; i++) {
    await sleep(25);
  }
  assert.deepEqual(
    panel.querySelectorAll('tbody tr[data-key]').map(tr => tr.dataset.key),
    ['kr/005930'],
  );
});

test('2. screener.page cache hit vs expiry (120s healthy, 15s error, bucket boundary) and shared in-flight deduplication', async t => {
  // Anchor fake clock 10 seconds before a 15-minute UTC boundary (12:14:50 UTC)
  let nowMs = Date.parse('2026-11-25T12:14:50.000Z');
  t.mock.method(Date, 'now', () => nowMs);

  const ranksData = {
    fetchedAt: bundledRanks.fetchedAt,
    crypto: [
      { rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' },
      { rank: 2, symbol: 'ETHUSDT', name: 'Ethereum', exchange: 'spot', instrument: 'ETHUSDT' },
      { rank: 3, symbol: 'XRPUSDT', name: 'XRP', exchange: 'spot', instrument: 'XRPUSDT' },
    ],
  };

  const fetchCounts = new Map();
  let deferredGates = null;
  let failEth = false;

  setupMockFetch(t, async url => {
    const symbol = url.searchParams.get('symbol');
    fetchCounts.set(symbol, (fetchCounts.get(symbol) ?? 0) + 1);
    if (deferredGates) {
      await deferredGates.get(symbol).promise;
    }
    if (failEth && symbol === 'ETHUSDT') {
      return new Response('Upstream Down', { status: 503 });
    }
    const endSec = Math.floor(nowMs / 1000) - 86400;
    return Response.json(toBinanceKlines(makeBars({ endSec })));
  });

  const engine = makeTempEngine(t, { ranksData });
  const asOfInitial = Math.floor(nowMs / 1000);

  // A. Shared in-flight deduplication across concurrent calls
  deferredGates = new Map([
    ['BTCUSDT', createDeferred()],
    ['ETHUSDT', createDeferred()],
    ['XRPUSDT', createDeferred()],
  ]);
  const p1 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf: asOfInitial });
  const p2 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf: asOfInitial });

  for (let i = 0; i < 40 && [...fetchCounts.values()].reduce((a, b) => a + b, 0) < 3; i++) {
    await sleep(5);
  }
  assert.equal(fetchCounts.get('BTCUSDT'), 1);
  assert.equal(fetchCounts.get('ETHUSDT'), 1);
  assert.equal(fetchCounts.get('XRPUSDT'), 1);

  for (const d of deferredGates.values()) d.resolve();
  deferredGates = null;

  const [res1, res2] = await Promise.all([p1, p2]);
  assert.deepEqual(res1.items, res2.items);
  assert.equal(fetchCounts.get('BTCUSDT'), 1);
  assert.equal(fetchCounts.get('ETHUSDT'), 1);
  assert.equal(fetchCounts.get('XRPUSDT'), 1);
  const firstCheckedAt = res1.items[0].checkedAt;

  // B. Cache hit within 120s TTL (same bucket) -> zero upstream fetches
  nowMs += 60_000;
  const cachedRes = await engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf: asOfInitial });
  assert.equal(fetchCounts.get('BTCUSDT'), 1);
  assert.equal(fetchCounts.get('ETHUSDT'), 1);
  assert.equal(fetchCounts.get('XRPUSDT'), 1);
  assert.equal(cachedRes.items[0].checkedAt, firstCheckedAt);

  // C. Cache expiry after 120s TTL -> re-fetches all symbols and refreshes checkedAt
  nowMs += 65_000; // total +125s > 120s
  const expiredRes = await engine.call('screener.page', {
    group: 'crypto',
    interval: 'D',
    offset: 0,
    asOf: Math.floor(nowMs / 1000),
  });
  assert.equal(fetchCounts.get('BTCUSDT'), 2);
  assert.equal(fetchCounts.get('ETHUSDT'), 2);
  assert.equal(fetchCounts.get('XRPUSDT'), 2);
  assert.ok(expiredRes.items[0].checkedAt > firstCheckedAt);

  // D. Screen bucket boundary miss (15m interval crossing :15 -> :30 boundary within 20s)
  nowMs = Date.parse('2026-11-25T12:29:50.000Z');
  await engine.call('screener.page', { group: 'crypto', interval: '15m', offset: 0, asOf: Math.floor(nowMs / 1000) });
  assert.equal(fetchCounts.get('BTCUSDT'), 3);

  nowMs += 20_000; // 12:30:10 UTC (new 15m bucket, only 20s elapsed < 120s TTL)
  await engine.call('screener.page', { group: 'crypto', interval: '15m', offset: 0, asOf: Math.floor(nowMs / 1000) });
  assert.equal(fetchCounts.get('BTCUSDT'), 4);

  // E. Error cache 15s TTL vs expiry & recovery (using '1h' interval for clean cache keys)
  nowMs = Date.parse('2026-11-25T13:10:00.000Z');
  failEth = true;
  const errFirst = await engine.call('screener.page', { group: 'crypto', interval: '1h', offset: 0, asOf: Math.floor(nowMs / 1000) });
  assert.equal(fetchCounts.get('ETHUSDT'), 5);
  assert.match(errFirst.items[1].error, /503/);
  assert.equal(errFirst.items[0].error, undefined);

  // Within 15s error TTL (+10s): ETH stays cached as error without re-fetching
  nowMs += 10_000;
  failEth = false;
  const errHit = await engine.call('screener.page', { group: 'crypto', interval: '1h', offset: 0, asOf: Math.floor(nowMs / 1000) });
  assert.equal(fetchCounts.get('ETHUSDT'), 5);
  assert.match(errHit.items[1].error, /503/);

  // Past 15s error TTL (+6s more => +16s total): ETH re-fetches and recovers, while healthy BTC stays cached (< 120s)
  nowMs += 6_000;
  const recovered = await engine.call('screener.page', { group: 'crypto', interval: '1h', offset: 0, asOf: Math.floor(nowMs / 1000) });
  assert.equal(fetchCounts.get('ETHUSDT'), 6);
  assert.equal(fetchCounts.get('BTCUSDT'), 5, 'healthy sibling remains cached within 120s');
  assert.equal(recovered.items[1].error, undefined);
  assert.ok(Number.isFinite(recovered.items[1].close));
});

test('3. partial upstream failures leave healthy rows available and AbortSignal escapes wait without cancelling sibling shared fetch', async t => {
  const nowSec = Math.floor(Date.now() / 1000);
  const failingKrSymbols = new Set([bundledRanks.kr[1].instrument, bundledRanks.kr[4].instrument]);

  const deferredCrypto = new Map();
  const cryptoSignals = new Map();
  const cryptoFetchCounts = new Map();

  setupMockFetch(t, async (url, init) => {
    const host = url.hostname;
    if (host === 'api.stock.naver.com') {
      const symbol = url.pathname.split('/')[4];
      if (failingKrSymbols.has(symbol)) {
        return new Response('Naver error', { status: 500 });
      }
      return Response.json(toNaverDaily(makeBars({ endSec: nowSec - 86400 })));
    }
    if (host === 'new.real.download.dws.co.kr') {
      // Fail Yahoo KR master fallback so failingKrSymbols exhaust all sources.
      return new Response('Master unavailable', { status: 503 });
    }
    if (host === 'api.binance.com' || host === 'api.upbit.com') {
      const symbol = host === 'api.upbit.com'
        ? url.searchParams.get('market')
        : url.searchParams.get('symbol');
      const count = (cryptoFetchCounts.get(symbol) ?? 0) + 1;
      cryptoFetchCounts.set(symbol, count);
      const list = cryptoSignals.get(symbol) ?? [];
      list.push(init?.signal);
      cryptoSignals.set(symbol, list);

      const gate = deferredCrypto.get(symbol);
      if (gate) {
        const res = await gate.promise;
        if (res instanceof Error) throw res;
        return res;
      }
      const bars = makeBars({ endSec: nowSec - 86400 });
      return Response.json(host === 'api.upbit.com' ? toUpbitDays(bars) : toBinanceKlines(bars));
    }
    throw new Error('Unexpected fetch URL: ' + url.toString());
  });

  const engine = makeTempEngine(t, { useBundled: true });

  // A. Partial upstream failures on KR page 0: ranks 2 & 5 fail, ranks 1, 3, 4, 6 stay healthy
  const partial = await engine.call('screener.page', { group: 'kr', interval: 'D', offset: 0 });
  assert.equal(partial.items.length, 6);
  assert.equal(partial.next, 6);
  for (const idx of [1, 4]) {
    assert.ok(typeof partial.items[idx].error === 'string' && partial.items[idx].error.length > 0);
    assert.equal(partial.items[idx].close, undefined);
  }
  for (const idx of [0, 2, 3, 5]) {
    assert.equal(partial.items[idx].error, undefined);
    assert.ok(Number.isFinite(partial.items[idx].close));
    assert.ok(Number.isFinite(partial.items[idx].rsi));
    assert.ok(Number.isFinite(partial.items[idx].relativeVolume));
  }

  // B. AbortSignal on shared in-flight screener.page escapes caller 1 immediately without cancelling sibling caller 2
  const first3Crypto = bundledRanks.crypto
    .filter(r => markets[r.exchange]?.format.test(r.instrument))
    .slice(0, 3)
    .map(r => r.instrument);
  for (const sym of first3Crypto) {
    deferredCrypto.set(sym, createDeferred());
  }

  const c1 = new AbortController();
  const c2 = new AbortController();
  const asOf = Math.floor(Date.now() / 1000);

  const p1 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf }, { signal: c1.signal });
  for (let i = 0; i < 40 && first3Crypto.some(s => (cryptoFetchCounts.get(s) ?? 0) < 1); i++) {
    await sleep(5);
  }
  for (const sym of first3Crypto) {
    assert.equal(cryptoFetchCounts.get(sym), 1);
    assert.equal(cryptoSignals.get(sym)[0].aborted, false);
  }

  const p2 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf }, { signal: c2.signal });
  await sleep(25);
  for (const sym of first3Crypto) {
    assert.equal(cryptoFetchCounts.get(sym), 1, 'sibling must share in-flight fetch');
  }

  let p2Settled = false;
  p2.then(() => { p2Settled = true; }, () => { p2Settled = true; });

  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED' });

  for (const sym of first3Crypto) {
    assert.equal(cryptoSignals.get(sym)[0].aborted, false, 'sibling keeps shared fetch alive');
  }
  assert.equal(p2Settled, false);

  // Resolve all deferred crypto symbols and verify sibling caller 2 receives complete healthy page
  for (const sym of first3Crypto) {
    const bars = makeBars({ endSec: nowSec - 86400 });
    const payload = sym.startsWith('KRW-') ? toUpbitDays(bars) : toBinanceKlines(bars);
    deferredCrypto.get(sym).resolve(Response.json(payload));
  }
  deferredCrypto.clear();

  const siblingPage = await p2;
  assert.equal(siblingPage.items.length, 6);
  assert.ok(siblingPage.items.every(item => item.error === undefined && Number.isFinite(item.close)));

  // C. Lone caller abort cancels underlying fetch signal and leaves no 15s error cache entry
  for (const sym of first3Crypto) {
    deferredCrypto.set(sym, createDeferred());
  }
  const c3 = new AbortController();
  const loneRun = engine.call('screener.page', { group: 'crypto', interval: '1h', offset: 0, asOf }, { signal: c3.signal });
  for (let i = 0; i < 40 && first3Crypto.some(s => (cryptoSignals.get(s)?.length ?? 0) < 2); i++) {
    await sleep(5);
  }
  c3.abort();
  await assert.rejects(loneRun, { code: 'ABORTED' });
  for (const sym of first3Crypto) {
    assert.equal(cryptoSignals.get(sym).at(-1).aborted, true, 'lone caller abort must cancel upstream fetch');
  }

  deferredCrypto.clear();
  const recovery = await engine.call('screener.page', { group: 'crypto', interval: '1h', offset: 0, asOf });
  assert.equal(recovery.items.length, 6);
  assert.ok(recovery.items.every(item => item.error === undefined && Number.isFinite(item.close)));
  for (const sym of first3Crypto) {
    assert.equal(cryptoFetchCounts.get(sym), 3, 'aborted entry must not leave 15s error cache');
  }
});
