import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chartSettingsSchema, darkTheme } from '../node_modules/openalgo-charts/dist/openalgo-charts.mjs';
import { translateChartLabel } from '../src/chart-workspace.js';
import { OAC_KO_LABELS, localizeOpenAlgoContainer } from '../src/tv-ui-chrome.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(ROOT_DIR, 'src/tv-theme.css'), 'utf8');

function makeNode(tag, { className = '', text = '', attrs = {}, dataset = {} } = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const node = {
    tagName: tag.toUpperCase(),
    className,
    textContent: text,
    dataset: { ...dataset },
    children: [],
    parentNode: null,
    getAttribute(k) {
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    querySelectorAll(selector) {
      const sels = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSingle = (el, sel) => {
        if (sel.startsWith('[')) {
          const m = /^\[([^\]]+)\]$/.exec(sel);
          return m ? el.getAttribute(m[1]) !== null : false;
        }
        const parts = sel.split(/\s+/);
        const last = parts[parts.length - 1];
        if (last.startsWith('.')) {
          return String(el.className).split(/\s+/).includes(last.slice(1));
        }
        if (last.includes('[')) {
          const [t, attr] = last.split('[');
          const attrName = attr.replace(/\]$/, '');
          return el.tagName === t.toUpperCase() && el.getAttribute(attrName) !== null;
        }
        return el.tagName === last.toUpperCase();
      };
      const walk = (cur) => {
        for (const ch of cur.children) {
          if (sels.some((s) => matchesSingle(ch, s))) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
  };
  return node;
}

test('R11 b7-1: tv-theme.css overrides library .oac-widget .oac-settings (600px) with higher specificity <=560px', () => {
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must use LF');
  assert.match(css, /:root \.oac-panel\.oac-settings\s*\{[\s\S]*?width:\s*min\(560px,\s*calc\(100vw - 24px\)\)/);
  assert.match(css, /:root \.oac-panel\.oac-settings\s*\{[\s\S]*?max-width:\s*min\(560px,\s*calc\(100vw - 24px\)\)/);
  assert.match(css, /:root \.oac-panel\.oac-settings > \.oac-dialog__body\s*\{[\s\S]*?overflow-y:\s*auto/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-panel\.oac-settings\s*\{[\s\S]*?background:\s*var\(--panel\)/);
});

test('R11 b7-2: all 5 Chart Settings tabs have complete Korean translations (0 missing headings, inputs, or colorPair labels)', () => {
  const fakeChart = {
    theme: () => darkTheme,
    primarySeriesInfo: () => ({ type: 'candlestick', style: {}, options: {} }),
    primarySeries: () => ({ type: 'candlestick', style: {}, options: () => ({}) }),
    seriesTransform: () => null,
    timezone: () => 'Asia/Seoul',
    tradingSettings: () => ({}),
    options: () => ({}),
    seriesType: () => 'candlestick',
    hasOpenInterest: true,
    tradingCapability: () => ({ orders: true, positions: true, executions: true }),
    priceScale: () => ({ options: () => ({}) }),
    timeScale: () => ({ options: () => ({}) }),
  };

  const schema = chartSettingsSchema(fakeChart, { trading: true });
  assert.equal(schema.length, 5, 'Chart settings schema should expose 5 tabs');

  const isLocalized = (key, raw) => {
    const tr = translateChartLabel(key, raw);
    if (tr && tr !== raw) return true;
    return Object.hasOwn(OAC_KO_LABELS, raw);
  };

  const missing = [];
  for (const tab of schema) {
    if (!isLocalized(`schema.settings.tab.${tab.id}`, tab.label)) {
      missing.push(`tab:${tab.id}:${tab.label}`);
    }
    for (const inp of tab.inputs) {
      if (inp.group && !isLocalized(`schema.settings.group.${inp.group}`, inp.group)) {
        missing.push(`group:${tab.id}:${inp.group}`);
      }
      const ik = `schema.settings.input.${inp.key || inp.up?.key || ''}`;
      if (inp.label && !isLocalized(ik, inp.label)) {
        missing.push(`input:${tab.id}:${inp.label}`);
      }
      if (inp.up?.label && !isLocalized(`${ik}.up`, inp.up.label)) {
        missing.push(`up:${tab.id}:${inp.up.label}`);
      }
      if (inp.down?.label && !isLocalized(`${ik}.down`, inp.down.label)) {
        missing.push(`down:${tab.id}:${inp.down.label}`);
      }
      if (Array.isArray(inp.options)) {
        for (const opt of inp.options) {
          const oLabel = typeof opt === 'string' ? opt : opt.label;
          const oVal = typeof opt === 'string' ? opt : opt.value;
          if (!oLabel || /^\d+$/.test(oLabel) || oLabel === 'UTC' || oLabel.includes('/')) continue;
          if (!isLocalized(`schema.settings.option.${oVal}`, oLabel)) {
            missing.push(`option:${tab.id}:${oLabel}`);
          }
        }
      }
    }
  }

  assert.deepEqual(missing, [], `Untranslated Chart Settings strings: ${missing.join(', ')}`);
});

test('R11 b7-3: localizeOpenAlgoContainer translates .oac-panel.oac-settings headings, trading.orderColor, colorPair tooltips, and OI notice', () => {
  const panel = makeNode('div', { className: 'oac-panel oac-settings' });

  const heads = [
    ['Values', '값 표시'],
    ['Navigation', '탐색'],
    ['Price scale', '가격 축'],
    ['Time axis', '시간 축'],
    ['Axis chrome', '축 표시'],
    ['Watermark', '워터마크'],
    ['Grid', '격자'],
    ['Scale text', '축 글자'],
    ['Plot margins', '차트 여백'],
    ['Positions', '포지션'],
    ['Orders', '주문'],
    ['Executions', '체결'],
  ];
  const headNodes = heads.map(([raw]) => {
    const n = makeNode('div', { className: 'oac-head', text: raw });
    panel.appendChild(n);
    return n;
  });

  const orderRow = makeNode('div', { className: 'oac-row', dataset: { key: 'trading.orderColor' } });
  const orderLabel = makeNode('label', {
    className: 'oac-row__label',
    text: '순서',
    attrs: { for: 'oac-cset-trading-orderColor' },
  });
  orderRow.appendChild(orderLabel);
  panel.appendChild(orderRow);

  const swatchBtn = makeNode('button', {
    className: 'oac-color__trigger',
    attrs: { 'aria-label': 'Body Up', title: 'Up: #26a69a' },
  });
  panel.appendChild(swatchBtn);

  const oiRow = makeNode('div', {
    className: 'oac-row oac-row--off',
    attrs: { title: 'Open interest is unavailable for this instrument.' },
  });
  panel.appendChild(oiRow);

  const count = localizeOpenAlgoContainer(panel);
  assert.ok(count >= heads.length + 4, `expected >= ${heads.length + 4} localized items, got ${count}`);

  heads.forEach(([, expected], idx) => {
    assert.equal(headNodes[idx].textContent, expected);
  });
  assert.equal(orderLabel.textContent, '주문');
  assert.equal(swatchBtn.getAttribute('aria-label'), '몸통 상승');
  assert.equal(swatchBtn.getAttribute('title'), '상승: #26a69a');
  assert.equal(oiRow.getAttribute('title'), '이 종목은 미결제약정 정보를 지원하지 않습니다.');
});
