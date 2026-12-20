import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indicatorStyleInputs } from 'openalgo-charts';
import { BUILTIN_INDICATORS } from 'openalgo-charts/indicators';
import { INDICATOR_PARAM_KO, translateIndicatorParam } from '../src/indicator-param-ko.js';
import { translateChartLabel } from '../src/chart-workspace.js';
import { mountIndicatorLegend } from '../src/indicator-legend.js';
import { attachIndicatorSettingsVisibilityTab } from '../src/indicator-visibility.js';

const HANGUL = /[\uAC00-\uD7A3]/;
const ABBREVIATION = /^[A-Z0-9%+\-/ #.()]{1,12}$/;

function createSimpleDom() {
  const observers = [];
  class MockObserver {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  }

  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      tabIndex: 0,
      style: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v)); },
      get classList() {
        return {
          add: (...cls) => {
            const set = new Set(String(node.className).split(/\s+/).filter(Boolean));
            for (const c of cls) set.add(c);
            node.className = [...set].join(' ');
          },
          remove: (...cls) => {
            const set = new Set(String(node.className).split(/\s+/).filter(Boolean));
            for (const c of cls) set.delete(c);
            node.className = [...set].join(' ');
          },
          contains: (c) => String(node.className).split(/\s+/).includes(c),
        };
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(ch) {
        ch.parentNode = node;
        ch.ownerDocument = node.ownerDocument;
        node.children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        ch.parentNode = node;
        ch.ownerDocument = node.ownerDocument;
        const idx = ref ? node.children.indexOf(ref) : -1;
        if (idx >= 0) node.children.splice(idx, 0, ch);
        else node.children.push(ch);
        return ch;
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const event = ev || { type: 'click' };
        event.target = event.target || node;
        for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      },
      click() {
        node.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
      },
      querySelectorAll(sel) {
        const sels = sel.split(',').map((s) => s.trim()).filter(Boolean);
        const matchOne = (el, s) => {
          const parts = s.split(/\s+/);
          const matchAtom = (target, atom) => {
            if (atom.startsWith('.')) return String(target.className).split(/\s+/).includes(atom.slice(1));
            const attrM = /^([^[\]]*)\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(atom);
            if (attrM) {
              const [, t, a, v] = attrM;
              if (t && target.tagName !== t.toUpperCase()) return false;
              const got = target.getAttribute(a);
              return v !== undefined ? got === v : got !== null;
            }
            return target.tagName === atom.toUpperCase();
          };
          if (!matchAtom(el, parts[parts.length - 1])) return false;
          let cur = el.parentNode;
          for (let i = parts.length - 2; i >= 0; i -= 1) {
            while (cur && !matchAtom(cur, parts[i])) cur = cur.parentNode;
            if (!cur) return false;
            cur = cur.parentNode;
          }
          return true;
        };
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (sels.some((s) => matchOne(ch, s))) out.push(ch);
            walk(ch);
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
  }

  const doc = {
    head: makeNode('head'),
    body: makeNode('body'),
    defaultView: { MutationObserver: MockObserver },
    createElement(tag) {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  return { doc, triggerObservers: () => observers.forEach((o) => o.cb()) };
}

test('지표 입력값·옵션·그룹·선 이름·툴팁은 schema.indicator 키에서만 한국어로 바뀐다', () => {
  assert.equal(translateIndicatorParam('schema.indicator.bollinger.stddev.label', 'StdDev'), undefined);
  assert.equal(translateIndicatorParam('schema.indicator.vwap.anchor.label', 'Anchor Period'), '앵커 주기');
  assert.equal(translateIndicatorParam('schema.indicator.bollinger.plot.upper', 'BB Upper'), '볼린저 상단');
  assert.equal(translateIndicatorParam('schema.indicator.bollinger.group.BB Upper', 'BB Upper'), '볼린저 상단');
  assert.equal(translateIndicatorParam('schema.indicator.vwap.anchor.option.week', 'Week'), '주');
  assert.equal(translateIndicatorParam('schema.indicator.sma.timeframe.option.', 'Chart'), '차트와 동일');
  assert.equal(translateIndicatorParam('schema.indicator.bollinger.__plot_upper_type.option.column', 'Columns'), '기둥');
  // 다른 화면의 같은 영어 단어는 건드리지 않는다.
  assert.equal(translateIndicatorParam('schema.alert.kind.buy', 'Buy'), undefined);
  assert.equal(translateIndicatorParam('Buy', 'Buy'), undefined);
  assert.equal(translateIndicatorParam('schema.indicator.sma.name', 'SMA'), undefined);
});

test('기존 번역(기간·대상·색상)은 그대로 우선한다', () => {
  assert.equal(translateChartLabel('schema.indicator.sma.length.label', 'Length'), '기간');
  assert.equal(translateChartLabel('schema.indicator.sma.source.label', 'Source'), '대상');
  assert.equal(translateChartLabel('Opacity', 'Opacity'), '투명도');
  assert.equal(translateChartLabel('Thickness', 'Thickness'), '굵기');
});

test('내장 지표의 입력값·옵션·그룹·선·스타일 이름은 사전 또는 기존 번역으로 모두 한국어화된다(약어 제외)', () => {
  const tr = (k, f) => translateChartLabel(k, f) ?? translateIndicatorParam(k, f);
  const missing = new Set();

  for (const ind of BUILTIN_INDICATORS) {
    for (const input of ind.inputs || []) {
      if (input.label && !tr(`schema.indicator.${ind.id}.${input.key}.label`, input.label) && !ABBREVIATION.test(input.label)) {
        missing.add(`input:${input.label}`);
      }
      if (input.group && !tr(`schema.indicator.${ind.id}.group.${input.group}`, input.group) && !ABBREVIATION.test(input.group)) {
        missing.add(`group:${input.group}`);
      }
      if (input.tooltip && !tr(`schema.indicator.${ind.id}.${input.key}.tooltip`, input.tooltip)) {
        missing.add(`tooltip:${input.tooltip}`);
      }
      for (const opt of input.options || []) {
        if (opt.label && opt.label !== opt.value && !tr(`schema.indicator.${ind.id}.${input.key}.option.${opt.value}`, opt.label) && !ABBREVIATION.test(opt.label)) {
          missing.add(`opt:${opt.label}`);
        }
      }
    }
    for (const pl of ind.plots || []) {
      if (pl.title && !tr(`schema.indicator.${ind.id}.plot.${pl.key}`, pl.title) && !ABBREVIATION.test(pl.title)) {
        missing.add(`plot:${pl.title}`);
      }
    }
    for (const st of indicatorStyleInputs(ind)) {
      if (st.label && !tr(`schema.indicator.${ind.id}.${st.key}.label`, st.label) && !ABBREVIATION.test(st.label)) {
        missing.add(`style-label:${st.label}`);
      }
      if (st.group && !tr(`schema.indicator.${ind.id}.group.${st.group}`, st.group) && !ABBREVIATION.test(st.group)) {
        missing.add(`style-group:${st.group}`);
      }
      for (const opt of st.options || []) {
        if (opt.label && opt.label !== opt.value && !tr(`schema.indicator.${ind.id}.${st.key}.option.${opt.value}`, opt.label) && !ABBREVIATION.test(opt.label)) {
          missing.add(`style-opt:${opt.label}`);
        }
      }
    }
  }
  assert.deepEqual([...missing], []);
});

test('사전 값은 모두 한글을 포함한다', () => {
  for (const [en, ko] of Object.entries(INDICATOR_PARAM_KO)) {
    assert.ok(HANGUL.test(ko), `${en} -> ${ko}`);
  }
});

test('tv-theme.css 는 .oac-indset 대화상자의 폭(360-560px)·헤더/스크롤바디/푸터·컨트롤 높이를 정렬한다', () => {
  const css = readFileSync(new URL('../src/tv-theme.css', import.meta.url), 'utf8');
  assert.equal(css.includes('\r\n'), false);
  assert.match(css, /\.oac-indset\s*\{[^}]*width:\s*min\(440px,\s*calc\(100vw - 24px\)\)/s);
  assert.match(css, /\.oac-indset\s*\{[^}]*min-width:\s*min\(360px/s);
  assert.match(css, /\.oac-indset\s*\{[^}]*max-width:\s*min\(560px/s);
  assert.match(css, /\.oac-indset\s+\.oac-dialog__body\s*\{[^}]*overflow-y:\s*auto;/s);
  assert.match(css, /\.oac-indset\s+button[\s\S]*min-height:\s*28px;/);
  assert.match(css, /:root\[data-tv-theme="light"\][\s\S]*\.oac-indset/);
});

test('스타일 탭 .oac-head 는 탭 전환 후에도 한국어로 현지화된다', () => {
  const { doc, triggerObservers } = createSimpleDom();
  const root = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  root.appendChild(layer);

  const widget = {
    root,
    context: { overlays: { layer } },
    chart: { indicators: () => [{ id: 'bb-1', indicatorId: 'bollinger', name: 'Bollinger Bands' }] },
  };
  const handle = attachIndicatorSettingsVisibilityTab(widget, {});

  const dialog = doc.createElement('div');
  dialog.className = 'oac-panel oac-indset';
  const pane = doc.createElement('div');
  pane.className = 'oac-indset__pane';
  const h1 = doc.createElement('div');
  h1.className = 'oac-head';
  h1.textContent = 'BB Upper';
  const h2 = doc.createElement('div');
  h2.className = 'oac-head';
  h2.textContent = 'BB Basis';
  pane.appendChild(h1);
  pane.appendChild(h2);
  dialog.appendChild(pane);
  layer.appendChild(dialog);

  triggerObservers();
  assert.equal(h1.textContent, '볼린저 상단');
  assert.equal(h2.textContent, '볼린저 중심');

  handle.destroy();
});

test('범례는 한국어 툴팁을 표시하고 추가·설정 변경·숨기기·삭제·복원 전체 흐름을 지원한다', () => {
  const { doc } = createSimpleDom();
  const listeners = new Map();
  const emit = (ev, p) => {
    for (const fn of [...(listeners.get(ev) || [])]) fn(p);
  };
  let indicators = [];
  const chart = {
    indicators: () => indicators,
    addIndicator(indId, settings) {
      const inst = {
        id: `${indId}-1`,
        indicatorId: indId,
        name: indId === 'bollinger' ? 'Bollinger Bands' : 'RSI',
        _settings: { ...settings },
        _visible: true,
        settings() { return { ...inst._settings }; },
        setSettings(next) {
          inst._settings = { ...inst._settings, ...next };
          emit('objects:change', {});
          return true;
        },
        visible() { return inst._visible; },
        setVisible(v) {
          inst._visible = Boolean(v);
          emit('objects:change', {});
        },
        policy: () => ({ configurable: true, removable: true }),
      };
      indicators.push(inst);
      emit('objects:change', {});
      return inst;
    },
    removeIndicator(id) {
      indicators = indicators.filter((x) => x.id !== id);
      emit('indicatorRemoved', { id });
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return () => {
        const list = listeners.get(ev);
        const i = list?.indexOf(fn) ?? -1;
        if (i >= 0) list.splice(i, 1);
      };
    },
  };

  let savedVisibility = null;
  const widget = {
    root: doc.body,
    chart,
    interval: () => '5m',
    openIndicatorSettings(id) {
      const target = indicators.find((x) => x.id === id);
      target?.setSettings({ length: 25 });
    },
    on: () => () => {},
  };

  const legend = mountIndicatorLegend(widget, {
    doc,
    container: doc.body,
    onVisibilityChange: (state) => { savedVisibility = state; },
  });

  // 1. 지표 추가
  const bb = chart.addIndicator('bollinger', { length: 20, stdDev: 2, source: 'close' });
  let row = legend.element.querySelector('.il-row');
  assert.ok(row);
  assert.equal(row.querySelector('.il-title').textContent, 'Bollinger Bands');
  assert.match(row.querySelector('.il-label').getAttribute('title'), /볼린저 밴드/);
  assert.equal(row.querySelector('.il-inputs').textContent, '20, 2, close');

  // 2. 설정 변경
  row.querySelector('.il-btn-settings').click();
  row = legend.element.querySelector('.il-row');
  assert.equal(row.querySelector('.il-inputs').textContent, '25, 2, close');

  // 3. 숨기기 -> 상태 저장 -> 복원 시 숨김 유지
  row.querySelector('.il-btn-eye').click();
  assert.equal(bb.visible(), false);
  assert.deepEqual(savedVisibility.manualHidden, ['bollinger-1']);
  legend.importVisibilityState(savedVisibility);
  assert.equal(bb.visible(), false);
  assert.equal(legend.element.querySelector('.il-row').classList.contains('il-row--hidden'), true);

  // 4. 삭제
  legend.element.querySelector('.il-btn-remove').click();
  assert.equal(indicators.length, 0);
  assert.equal(legend.element.querySelectorAll('.il-row').length, 0);

  legend.destroy();
});
