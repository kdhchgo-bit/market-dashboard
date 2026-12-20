import test from 'node:test';
import assert from 'node:assert/strict';
import { registeredIndicators, indicatorStyleInputs } from 'openalgo-charts';
import { registerBuiltinIndicators } from 'openalgo-charts/indicators';
import { INDICATOR_CATALOG, loadIndicator } from '../vendor/lwc-indicators/loader.mjs';
import { INDICATOR_PARAM_KO, translateIndicatorParam } from '../src/indicator-param-ko.js';
import {
  INDICATOR_I18N_MAP,
  getIndicatorI18n,
  matchesIndicatorSearch,
} from '../src/indicator-i18n-catalog.js';
import {
  mountKoreanIndicatorPicker,
  formatRunningIndicatorLabel,
} from '../src/desk-indicators.js';
import { translateChartLabel } from '../src/chart-workspace.js';

registerBuiltinIndicators();

const HANGUL = /[\uAC00-\uD7A3]/;
const ABBREVIATION = /^[A-Z0-9%+\-/ #.()]{1,12}$/;

function createMockDoc() {
  const doc = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      children: [],
      parentNode: null,
      style: {},
      dataset: {},
      attributes: new Map(),
      listeners: new Map(),
      hidden: false,
      disabled: false,
      value: '',
      _text: '',
      get textContent() {
        return this._text || this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      classList: {
        add(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.add(c));
          node.className = [...s].join(' ');
        },
        remove(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.delete(c));
          node.className = [...s].join(' ');
        },
        toggle(c, force) {
          const on = force === undefined ? !this.contains(c) : Boolean(force);
          if (on) this.add(c);
          else this.remove(c);
          return on;
        },
        contains(c) {
          return node.className.split(/\s+/).includes(c);
        },
      },
      setAttribute(k, v) { node.attributes.set(k, String(v)); },
      getAttribute(k) { return node.attributes.has(k) ? node.attributes.get(k) : null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      remove() { node.parentNode?.removeChild(node); },
      addEventListener(ev, fn) {
        if (!node.listeners.has(ev)) node.listeners.set(ev, new Set());
        node.listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) { node.listeners.get(ev)?.delete(fn); },
      focus() { doc.activeElement = node; },
      scrollIntoView() {},
      dispatch(ev, payload = {}) {
        const event = {
          target: node,
          preventDefault() {},
          stopPropagation() {},
          ...payload,
        };
        for (const fn of [...(node.listeners.get(ev) || [])]) fn(event);
        return event;
      },
      click() {
        if (!node.disabled) return node.dispatch('click');
      },
      contains(el) {
        if (el === node) return true;
        return node.children.some((c) => c.contains(el));
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel.startsWith('.')) return n.className.split(/\s+/).includes(sel.slice(1));
          const m = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(sel);
          if (m) return n.tagName.toLowerCase() === m[1].toLowerCase() && n.attributes.has(m[2]);
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
    };
    return node;
  };
  doc.createElement = (tag) => makeNode(tag);
  doc.head = makeNode('head');
  doc.body = makeNode('body');
  return doc;
}

test('R12-c3-1: 내장 지표 옵션(opt.label===opt.value 포함)과 LWC 카탈로그 파라미터가 모두 한국어화된다', async () => {
  for (const [en, ko] of Object.entries(INDICATOR_PARAM_KO)) {
    assert.ok(HANGUL.test(ko), `Expected Hangul in translation for ${en}: ${ko}`);
  }
  assert.equal(translateIndicatorParam('schema.indicator.sma.name', 'SMA'), undefined);
  assert.equal(translateIndicatorParam('schema.indicator.bollinger.stddev.label', 'StdDev'), undefined);
  assert.equal(translateIndicatorParam('schema.indicator.cci.maType.option.None', 'None'), '없음');
  assert.equal(
    translateIndicatorParam('schema.indicator.keltner-channel.bandsStyle.option.Average True Range', 'Average True Range'),
    '평균 진폭 (ATR)',
  );
  assert.equal(
    translateIndicatorParam('schema.indicator.standard-error-bands.method.option.Simple', 'Simple'),
    '단순',
  );

  const tr = (k, f) => translateChartLabel(k, f) ?? translateIndicatorParam(k, f);
  const missingBuiltin = [];
  for (const ind of registeredIndicators()) {
    for (const inp of ind.inputs || []) {
      for (const opt of inp.options || []) {
        if (opt.label && !tr(`schema.indicator.${ind.id}.${inp.key}.option.${opt.value}`, opt.label) && !ABBREVIATION.test(opt.label)) {
          missingBuiltin.push(`${ind.id}.${inp.key}:${opt.label}`);
        }
      }
    }
    for (const st of indicatorStyleInputs(ind)) {
      if (st.group && !tr(`schema.indicator.${ind.id}.group.${st.group}`, st.group) && !ABBREVIATION.test(st.group)) {
        missingBuiltin.push(`style-group:${ind.id}:${st.group}`);
      }
    }
  }
  assert.deepEqual(missingBuiltin, []);

  const missingLwc = [];
  for (const entry of INDICATOR_CATALOG) {
    const mod = await loadIndicator(entry.id);
    for (const inp of mod?.inputConfig || []) {
      const lbl = inp.name || inp.title || inp.id;
      const cleanLbl = String(lbl).replace(/\u200f/g, '').trim();
      if (cleanLbl && !tr(`schema.indicator.${entry.id}.${inp.id}.label`, cleanLbl) && !ABBREVIATION.test(cleanLbl)) {
        missingLwc.push(`lwc-input:${entry.id}:${cleanLbl}`);
      }
      for (const opt of inp.options || []) {
        const oLbl = typeof opt === 'string' ? opt : (opt.title || opt.label || opt.value);
        if (oLbl && !tr(`schema.indicator.${entry.id}.${inp.id}.option.${oLbl}`, oLbl) && !ABBREVIATION.test(oLbl)) {
          missingLwc.push(`lwc-opt:${entry.id}:${oLbl}`);
        }
      }
    }
    for (const pl of mod?.plotConfig || []) {
      const lbl = pl.title || pl.id;
      if (lbl && !tr(`schema.indicator.${entry.id}.plot.${pl.id}`, lbl) && !ABBREVIATION.test(lbl)) {
        missingLwc.push(`lwc-plot:${entry.id}:${lbl}`);
      }
    }
  }
  assert.deepEqual(missingLwc, []);
});

test('R12-c3-2: 지표 사전은 대소문자 무관 조회, 엘리엇/엘리어트 별칭 검색, 깔끔한 설명을 제공한다', () => {
  const rsiUpper = getIndicatorI18n('RSI');
  assert.equal(rsiUpper.ko, '상대강도지수 (RSI)');

  const ewo = getIndicatorI18n('ewo');
  assert.equal(matchesIndicatorSearch(ewo, '엘리엇'), true);
  assert.equal(matchesIndicatorSearch(ewo, '엘리어트'), true);

  const elliott = getIndicatorI18n('elliott-auto');
  assert.equal(matchesIndicatorSearch(elliott, '엘리엇'), true);

  assert.ok(!INDICATOR_I18N_MAP['mass-index'].desc.includes('Reversal Bulge'));
});

test('R12-c3-3: formatRunningIndicatorLabel은 모든 내장/커스텀 지표에서 이중 괄호를 만들지 않는다', () => {
  for (const ind of registeredIndicators()) {
    const meta = getIndicatorI18n(ind.id, ind.name, ind.category);
    const label = formatRunningIndicatorLabel(meta, ind.name);
    assert.ok(HANGUL.test(label), `Running label should include Korean for ${ind.id}: ${label}`);
    assert.equal(
      label.indexOf('(') === label.lastIndexOf('('),
      true,
      `Duplicate parentheses in running label for ${ind.id}: ${label}`,
    );
  }
  assert.equal(
    formatRunningIndicatorLabel(
      getIndicatorI18n('ewo'),
      'Elliott Wave Oscillator (EWO) · 엘리어트 파동',
    ),
    '엘리어트 파동 오실레이터 (EWO)',
  );
  assert.equal(
    formatRunningIndicatorLabel(
      getIndicatorI18n('elliott-auto'),
      '자동 엘리어트 파동 후보 · Elliott Wave Count',
    ),
    '자동 엘리어트 파동',
  );
});

test('R12-c3-4: 지표 선택기 UI는 포커스 링·밝은 테마 대비·보호 지표 사유·추가 오류 토스트를 제공한다', () => {
  const doc = createMockDoc();
  const toasts = [];
  const active = [
    {
      id: 'protected-1',
      indicatorId: 'volume',
      name: 'Volume',
      policy: () => ({ listed: true, removable: false }),
    },
  ];
  const chart = {
    indicators: () => active,
    addIndicator() {
      throw new Error('차트 준비 중');
    },
    removeIndicator() {},
    on: () => () => {},
  };

  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast: (msg, level) => toasts.push({ msg, level }),
    openOverlay: (_el, o) => () => o?.onClose?.(),
  });

  const css = doc.head.querySelector('style[data-md-ind-picker-style]').textContent;
  assert.match(css, /\.md-ind-picker__tab:focus-visible/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-widget \.md-ind-picker__tab\[aria-selected="true"\]/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-widget \.md-ind-picker__star\[aria-pressed="true"\]/);

  const removeBtn = handle.el.querySelector('.oac-pick__remove');
  assert.equal(removeBtn.disabled, true);
  assert.equal(removeBtn.getAttribute('title'), '기본 보호 지표는 제거할 수 없습니다');

  const firstRow = handle.el.querySelector('.md-ind-picker__row');
  firstRow.click();
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].level, 'error');
  assert.match(toasts[0].msg, /추가하지 못했습니다/);

  handle.close();
});
