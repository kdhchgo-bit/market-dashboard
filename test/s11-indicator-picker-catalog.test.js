import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import 'openalgo-charts/indicators';
import { registeredIndicators } from 'openalgo-charts';
import { INDICATOR_CATALOG } from '../vendor/lwc-indicators/loader.mjs';
import {
  INDICATOR_FAVORITES_STORAGE_KEY,
  extractChoseong,
  formatBilingualIndicatorName,
  getIndicatorI18n,
  matchesIndicatorSearch,
  readFavoriteIndicatorIds,
  toggleFavoriteIndicatorId,
} from '../src/indicator-i18n-catalog.js';
import { mountKoreanIndicatorPicker } from '../src/desk-indicators.js';
import { createPineCatalogController, runCatalogIndicator } from '../src/pine-catalog.js';

function createMockElement(tag, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  let text = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children,
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    value: '',
    title: '',
    tabIndex: 0,
    _classSet: new Set(),
    get className() {
      return Array.from(this._classSet).join(' ');
    },
    set className(val) {
      this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
    },
    classList: {
      add(...cls) { cls.forEach((c) => el._classSet.add(c)); },
      remove(...cls) { cls.forEach((c) => el._classSet.delete(c)); },
      toggle(c, force) {
        const on = force === undefined ? !el._classSet.has(c) : Boolean(force);
        if (on) el._classSet.add(c); else el._classSet.delete(c);
        return on;
      },
      contains(c) { return el._classSet.has(c); },
    },
    get textContent() {
      if (children.length === 0) return text;
      return text + children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      children.length = 0;
      text = String(val ?? '');
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'class') el.className = String(v);
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evOrType) {
      const ev = typeof evOrType === 'string' ? { type: evOrType } : { ...evOrType };
      ev.target = ev.target ?? el;
      ev.preventDefault = ev.preventDefault ?? (() => {});
      ev.stopPropagation = ev.stopPropagation ?? (() => {});
      for (const fn of Array.from(listeners.get(ev.type) || [])) fn(ev);
    },
    click() { el.dispatchEvent('click'); },
    focus() { doc.activeElement = el; },
    scrollIntoView() {},
    findAll(pred, acc = []) {
      if (pred(el)) acc.push(el);
      for (const c of children) c.findAll(pred, acc);
      return acc;
    },
    querySelector(sel) {
      const m = /^style\[([^\]]+)\]$/.exec(sel);
      if (m) return el.findAll((n) => n.tagName === 'STYLE' && n.hasAttribute(m[1]))[0] || null;
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return el.findAll((n) => n.classList.contains(cls))[0] || null;
      }
      return null;
    },
  };
  return el;
}

function createMockDoc() {
  const doc = { activeElement: null };
  doc.createElement = (tag) => createMockElement(tag, doc);
  doc.head = createMockElement('head', doc);
  doc.body = createMockElement('body', doc);
  doc.querySelector = (sel) => doc.head.querySelector(sel) || doc.body.querySelector(sel);
  return doc;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeShortBars(count = 3) {
  const base = 1700000000;
  return Array.from({ length: count }, (_, i) => ({
    time: base + i * 3600,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 1000 + i * 10,
  }));
}

describe('S11: 지표 한국어 병기 사전·검색·즐겨찾기 전수 검증', () => {
  it('모든 openalgo-charts 내장/커스텀 지표(115종)와 lwc 카탈로그(45종)에 한국어 이름·설명·출처가 정의되어 있다', () => {
    const builtIns = registeredIndicators();
    assert.ok(builtIns.length >= 115, `expected >=115 indicators, got ${builtIns.length}`);
    for (const ind of builtIns) {
      const meta = getIndicatorI18n(ind.id, ind.name, ind.category);
      assert.ok(/[가-힣]/.test(meta.ko), `Missing Korean title for built-in ${ind.id}: ${meta.ko}`);
      assert.ok(meta.desc.length >= 10, `Missing description for built-in ${ind.id}`);
      assert.ok(meta.source.length >= 5, `Missing source attribution for built-in ${ind.id}`);
      assert.ok(['추세', '모멘텀', '변동성', '거래량', '기타'].includes(meta.category));
    }

    assert.equal(INDICATOR_CATALOG.length, 45);
    for (const entry of INDICATOR_CATALOG) {
      const meta = getIndicatorI18n(entry.id, entry.title);
      assert.ok(/[가-힣]/.test(meta.ko), `Missing Korean title for lwc ${entry.id}: ${meta.ko}`);
      assert.ok(meta.desc.length >= 10, `Missing description for lwc ${entry.id}`);
      assert.ok(meta.source.length >= 5, `Missing source attribution for lwc ${entry.id}`);
    }
  });

  it('한글·영문·약어·초성 검색과 즐겨찾기 저장이 정상 동작한다', () => {
    assert.equal(extractChoseong('볼린저 밴드'), 'ㅂㄹㅈㅂㄷ');
    const bb = getIndicatorI18n('bollinger', 'Bollinger Bands', 'Volatility');
    assert.equal(matchesIndicatorSearch(bb, '볼린저'), true);
    assert.equal(matchesIndicatorSearch(bb, 'Bollinger'), true);
    assert.equal(matchesIndicatorSearch(bb, '볼밴'), true);
    assert.equal(matchesIndicatorSearch(bb, 'ㅂㄹㅈ'), true);
    assert.equal(matchesIndicatorSearch(bb, '일목균형표'), false);

    const fmt = formatBilingualIndicatorName('bollinger', 'Bollinger Bands');
    assert.equal(fmt.ko, '볼린저 밴드');
    assert.ok(fmt.display.includes('볼린저 밴드') && fmt.display.includes('Bollinger'));

    const store = createMemoryStorage();
    const favs = readFavoriteIndicatorIds(INDICATOR_FAVORITES_STORAGE_KEY, store);
    assert.equal(favs.size, 0);
    assert.equal(toggleFavoriteIndicatorId('bollinger', favs, INDICATOR_FAVORITES_STORAGE_KEY, store), true);
    const reloaded = readFavoriteIndicatorIds(INDICATOR_FAVORITES_STORAGE_KEY, store);
    assert.equal(reloaded.has('bollinger'), true);
    assert.equal(toggleFavoriteIndicatorId('bollinger', reloaded, INDICATOR_FAVORITES_STORAGE_KEY, store), false);
    assert.equal(readFavoriteIndicatorIds(INDICATOR_FAVORITES_STORAGE_KEY, store).size, 0);
  });
});

describe('S11: 한국어 병기 지표 창 (mountKoreanIndicatorPicker) UI 검증', () => {
  it('한국어 병기·한/영/초성 검색·분류 탭·즐겨찾기·설명/출처 표시·지표 추가/제거가 동작한다', () => {
    const doc = createMockDoc();
    const active = [];
    const addedIds = [];
    const chart = {
      indicators: () => active,
      addIndicator(id) {
        const inst = { id: `inst_${active.length + 1}`, indicatorId: id, name: id, policy: () => ({ listed: true, removable: true }) };
        active.push(inst);
        addedIds.push(id);
        return inst;
      },
      removeIndicator(instId) {
        const idx = active.findIndex((i) => i.id === instId);
        if (idx >= 0) active.splice(idx, 1);
      },
      on: () => () => {},
    };
    const toasts = [];
    const ctx = {
      chart,
      document: doc,
      toast: (msg) => toasts.push(msg),
      openOverlay: (el, o) => () => o?.onClose?.(),
    };

    const handle = mountKoreanIndicatorPicker(ctx);
    const root = handle.el;

    // Search Korean
    const search = root.findAll((n) => n.classList.contains('md-ind-picker__search'))[0];
    search.value = '볼린저';
    search.dispatchEvent('input');
    let rows = root.findAll((n) => n.classList.contains('md-ind-picker__row'));
    assert.ok(rows.length >= 1);
    assert.ok(rows.some((r) => r.getAttribute('data-id') === 'bollinger'));

    // Search Choseong
    search.value = 'ㅇㅁㄱㅎㅍ';
    search.dispatchEvent('input');
    rows = root.findAll((n) => n.classList.contains('md-ind-picker__row'));
    assert.ok(rows.some((r) => r.getAttribute('data-id') === 'ichimoku'));

    // Description & source bar populated
    const infoSource = root.findAll((n) => n.classList.contains('md-ind-picker__info-source'))[0];
    assert.ok(infoSource.textContent.includes('출처:'));

    // Click row to add indicator
    const ichimokuRow = rows.find((r) => r.getAttribute('data-id') === 'ichimoku');
    ichimokuRow.click();
    assert.deepEqual(addedIds, ['ichimoku']);
    assert.ok(toasts.some((t) => t.includes('일목균형표')));

    // Favorite toggle & filter
    search.value = '';
    search.dispatchEvent('input');
    const starBtn = root.findAll((n) => n.classList.contains('md-ind-picker__star'))[0];
    assert.equal(starBtn.getAttribute('aria-pressed'), 'false');
    starBtn.click();
    const favTab = root.findAll((n) => n.classList.contains('md-ind-picker__tab') && n.getAttribute('data-category') === '즐겨찾기')[0];
    favTab.click();
    rows = root.findAll((n) => n.classList.contains('md-ind-picker__row'));
    assert.equal(rows.length, 1);

    // Running study removal
    const removeBtn = root.findAll((n) => n.classList.contains('oac-pick__remove'))[0];
    assert.ok(removeBtn);
    removeBtn.click();
    assert.equal(active.length, 0);

    handle.close();
    assert.equal(handle.isOpen(), false);
  });
});

describe('S11: R2 R11 통합 요청 (pine-catalog.js warning 전달) 및 카탈로그 한/영 검색 검증', () => {
  it('pivot-points-standard 단기봉 계산 시 result.warning이 runCatalogIndicator()와 controller run() 모두에 전달된다', async () => {
    const shortBars = makeShortBars(3);
    const out = await runCatalogIndicator('pivot-points-standard', shortBars, {});
    assert.ok(typeof out.warning === 'string' && out.warning.length > 0, `expected warning, got ${out.warning}`);

    const doc = createMockDoc();
    const container = doc.createElement('div');
    let sel = null;
    const ctrl = createPineCatalogController({
      container,
      onSelect(payload) { sel = payload; },
    });

    // Korean search in 45-indicator pine-catalog
    const search = container.findAll((n) => n.classList.contains('pine-catalog-search'))[0];
    search.value = '피벗';
    search.dispatchEvent('input');
    const items = container.findAll((n) => n.classList.contains('pine-catalog-item'));
    assert.ok(items.some((el) => el.getAttribute('data-indicator-id') === 'pivot-points-standard'));
    items.find((el) => el.getAttribute('data-indicator-id') === 'pivot-points-standard').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(sel && sel.id === 'pivot-points-standard');
    const runOut = await sel.run(shortBars, {});
    assert.ok(typeof runOut.warning === 'string' && runOut.warning.length > 0);
    ctrl.destroy();
  });
});
