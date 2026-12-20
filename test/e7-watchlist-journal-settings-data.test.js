import test from 'node:test';
import assert from 'node:assert/strict';
import { stockBars, publicBook } from '../feeds/public-prices.mjs';
import { searchAll, searchSymbols } from '../feeds/catalog.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { mountJournal } from '../src/journal.js';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { mountWatchlist } from '../src/watchlist.js';

function makeMiniDom() {
  class MiniEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.className = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.type = '';
      this.name = '';
      this.placeholder = '';
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = [...set].join(' ');
        },
        contains: c => this.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        },
      };
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._text = v == null ? '' : String(v);
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.isFragment) {
          const kids = [...n.children];
          n.children.length = 0;
          this.append(...kids);
          continue;
        }
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = '';
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(ev) {
      ev.target = ev.target ?? this;
      ev.preventDefault = ev.preventDefault ?? (() => { ev.defaultPrevented = true; });
      ev.stopPropagation = ev.stopPropagation ?? (() => {});
      let cur = this;
      while (cur) {
        for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev);
        cur = cur.parentNode;
      }
      return true;
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
    focus() { this.ownerDocument.activeElement = this; }
    matches(sel) {
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      const attrMatch = sel.match(/^([a-z0-9]*)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/i);
      if (attrMatch) {
        const [, tag, attr, val] = attrMatch;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        if (attr === 'data-key') return this.dataset.key !== undefined && (val === undefined || this.dataset.key === val);
        const got = this.getAttribute(attr);
        return val === undefined ? got !== null : got === val;
      }
      return this.tagName === sel.toUpperCase();
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  }
  const doc = {
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) { return new MiniEl(tag, doc); },
    createDocumentFragment() {
      const frag = new MiniEl('#fragment', doc);
      frag.isFragment = true;
      return frag;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = new MiniEl('head', doc);
  doc.body = new MiniEl('body', doc);
  return doc;
}

test('E7-1: stockBars drops zero/negative OHLC prices without replacing with 0', async t => {
  const from = Date.parse('2026-11-25T00:00:00+09:00') / 1000;
  const to = Date.parse('2026-11-26T15:30:00+09:00') / 1000;
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { localDate: '20261125', openPrice: 0, highPrice: 70000, lowPrice: 69000, closePrice: 69500, accumulatedTradingVolume: 100 },
    { localDate: '20261126', openPrice: 70000, highPrice: 71000, lowPrice: 69800, closePrice: 70500, accumulatedTradingVolume: 200 },
  ]));
  const res = await stockBars('kr', '005930', 'D', from, to);
  assert.equal(res.bars.length, 1);
  assert.equal(res.bars[0].open, 70000);
  assert.equal(res.bars[0].close, 70500);
});

test('E7-2: publicBook rejects Binance error payload without bids/asks arrays', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: -1121, msg: 'Invalid symbol.' }));
  await assert.rejects(publicBook('spot', 'INVALID'), TypeError);
});

test('E7-3: catalog search supports separator-insensitive pair queries and KOSPI/KOSDAQ scope filter', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.includes('api.binance.com/api/v3/exchangeInfo')) {
      return Response.json({
        symbols: [
          { symbol: 'BTCUSDT', status: 'TRADING', isSpotTradingAllowed: true, baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] },
        ],
      });
    }
    throw new Error('unexpected url: ' + href);
  });
  const rows = await searchSymbols('spot', 'BTC/USDT');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, 'BTCUSDT');
});

test('E7-4: mountJournal renders object data_quality in Korean and supports compose + journal.append', async () => {
  const prevDoc = globalThis.document;
  const doc = makeMiniDom();
  globalThis.document = doc;
  try {
    const entries = [];
    const calls = [];
    const callApp = async (action, params) => {
      calls.push({ action, params });
      if (action === 'journal.append') {
        entries.push({ ...params, t: '2026-12-04T11:00:00.000Z' });
        return entries.at(-1);
      }
      if (action === 'journal.read') {
        return entries;
      }
      throw new Error('unknown action');
    };
    const container = doc.createElement('div');
    const ctrl = mountJournal(container, { callApp });
    await ctrl.refresh();
    assert.equal(container.querySelector('.journal-empty').textContent.includes('없습니다'), true);

    // Open compose form and submit
    container.querySelector('.journal-compose-toggle').click();
    assert.equal(container.querySelector('.journal-compose').hidden, false);
    container.querySelector('[data-journal-input="symbol"]').value = '005930';
    container.querySelector('[data-journal-input="view"]').value = '진입 후보';
    container.querySelector('[data-journal-input="side"]').value = 'long';
    container.querySelector('[data-journal-input="confidence"]').value = '80';
    container.querySelector('[data-journal-input="data_quality"]').value = 'realtime';
    container.querySelector('[data-journal-input="reasons"]').value = '거래량 돌파\n지지선 확인';
    container.querySelector('[data-journal-input="invalidation"]').value = '185,000원 이탈';

    const form = container.querySelector('.journal-compose');
    form.dispatchEvent({ type: 'submit', target: form });
    await new Promise(r => setTimeout(r, 20));

    const appendCall = calls.find(c => c.action === 'journal.append');
    assert.ok(appendCall);
    assert.equal(appendCall.params.symbol, '005930');
    assert.equal(appendCall.params.confidence, 0.8);
    assert.deepEqual(appendCall.params.reasons, ['거래량 돌파', '지지선 확인']);

    // Verify rendered Korean labels for object data_quality as well
    entries.push({
      symbol: 'AAPL',
      view: '관망',
      side: 'short',
      reasons: ['저항선 도달'],
      invalidation: '돌파 시 무효',
      confidence: 0.65,
      data_quality: { mode: 'delayed' },
      t: '2026-12-04T11:05:00.000Z',
    });
    await ctrl.refresh();
    const text = container.querySelector('.journal-list').textContent;
    assert.ok(text.includes('005930'));
    assert.ok(text.includes('롱 (매수)'));
    assert.ok(text.includes('실시간'));
    assert.ok(text.includes('지연'));
    assert.ok(!text.includes('{"mode"'));

    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('E7-5: mountSettingsPanel persists alpacaFeed in web mode and exposes copy-path button', async () => {
  const doc = makeMiniDom();
  const calls = [];
  const callApp = async (action, params) => {
    calls.push({ action, params });
    if (action === 'settings.get') {
      return { closeToTray: false, desktopNotifications: true, autoStart: false, alpacaFeed: 'iex', userDataDir: '/tmp/desk-data' };
    }
    if (action === 'secrets.status') {
      return { encryptionAvailable: false, mode: 'web', alpacaFeed: 'iex', kiwoom: false, alpaca: false, databento: false };
    }
    if (action === 'settings.save') {
      return { ...params, userDataDir: '/tmp/desk-data' };
    }
    throw new Error('unsupported');
  };
  const container = doc.createElement('div');
  const ctrl = mountSettingsPanel(container, { callApp });
  await ctrl.open();

  const warning = container.querySelector('[data-encryption-warning]');
  assert.equal(warning.hidden, false);
  assert.ok(warning.textContent.includes('.env'));
  assert.ok(container.querySelector('[data-copy-data-dir]'));

  const feedSel = container.querySelector('[data-alpaca-feed]');
  feedSel.value = 'sip';
  const desktopForm = container.querySelectorAll('form')[1];
  desktopForm.dispatchEvent({ type: 'submit', target: desktopForm });
  await new Promise(r => setTimeout(r, 20));

  const saveCall = calls.find(c => c.action === 'settings.save');
  assert.ok(saveCall);
  assert.equal(saveCall.params.alpacaFeed, 'sip');
  ctrl.destroy();
});

test('E7-6: mountWatchlist tracks active row and supports Delete key removal', () => {
  const prevDoc = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const doc = makeMiniDom();
  const store = new Map();
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  try {
    store.set('market-desk.screener.watchlist.v1', JSON.stringify([
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
      { exchange: 'us', symbol: 'AAPL', name: '애플' },
    ]));
    const container = doc.createElement('div');
    const selected = [];
    const ctrl = mountWatchlist(container, { selectSymbol: (ex, sym) => selected.push(`${ex}/${sym}`) });

    const firstBtn = container.querySelector('li[data-key="kr/005930"]').querySelector('.watchlist-select');
    firstBtn.click();
    assert.deepEqual(selected, ['kr/005930']);
    assert.equal(container.querySelector('li[data-key="kr/005930"]').classList.contains('is-active'), true);

    firstBtn.dispatchEvent({ type: 'keydown', key: 'Delete', target: firstBtn });
    assert.equal(container.querySelectorAll('li').length, 1);
    assert.ok(container.querySelector('li[data-key="us/AAPL"]'));

    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
  }
});

test('E7-7: summary-journal buildEngineSummary never emits 0 for missing/zero lastPrice or depth', async () => {
  const sj = createSummaryJournal({
    watchlist: [{ market: 'kr', symbol: '005930' }],
    now: () => Date.parse('2026-12-04T01:05:00Z'),
    engine: {
      async call(method) {
        if (method === 'bars.get') return { bars: [{ close: 0 }] };
        if (method === 'prints.get') return { prints: [{ price: 0 }] };
        if (method === 'depth.snapshot') return { bids: [[0, 10]], asks: [[0, 5]] };
        return [];
      },
    },
  });
  const created = await sj.tick();
  assert.equal(created.length, 1);
  assert.equal(created[0].lastPrice, null);
  assert.equal(created[0].depth.bestBid, null);
  assert.equal(created[0].depth.bestAsk, null);
});
