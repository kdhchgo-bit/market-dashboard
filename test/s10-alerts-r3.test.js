import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DRAWING_LEVEL_LABELS_KO,
  localizeDrawingLevelTitle,
  buildDefaultAlertTitle,
  dedupeAlertContextMenu,
  localizeAlertEditorDom,
  getDrawingAlertBadgeMap,
  attachDrawingAlerts,
} from '../src/drawing-alerts.js';
import { createMonitor } from '../feeds/alerts.mjs';

function makeFakeElement(tag, { className = '', text = '', attrs = {} } = {}) {
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    className,
    textContent: text,
    value: '',
    dataset: {},
    style: {},
    parentNode: null,
    children,
    options: [],
    selectedIndex: 0,
    _attrs: { ...attrs },
    _listeners: new Map(),
    classList: {
      contains: cls => el.className.split(/\s+/).includes(cls),
      add: cls => { if (!el.className.split(/\s+/).includes(cls)) el.className = `${el.className} ${cls}`.trim(); },
    },
    setAttribute(k, v) { el._attrs[k] = String(v); },
    getAttribute(k) { return el._attrs[k] ?? null; },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      if (tag === 'select' && child.tagName === 'OPTION') el.options.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!el._listeners.has(type)) el._listeners.set(type, []);
      el._listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of el._listeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
    querySelectorAll(selector) {
      const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const matches = (node, sel) => {
        if (sel.includes(' ')) {
          const [ancSel, leafSel] = sel.split(/\s+/, 2);
          if (!matches(node, leafSel)) return false;
          let cur = node.parentNode;
          while (cur) {
            if (matches(cur, ancSel)) return true;
            cur = cur.parentNode;
          }
          return false;
        }
        if (sel.startsWith('[data-key="')) {
          const key = sel.slice(11, sel.indexOf('"]'));
          return node._attrs['data-key'] === key;
        }
        if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
        return node.tagName === sel.toUpperCase();
      };
      const walk = node => {
        for (const ch of node.children) {
          if (selectors.some(sel => matches(ch, sel))) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] ?? null;
    },
  };
  return el;
}

test('S10-1: dedupeAlertContextMenu removes duplicate "알림..." when "작도 알림 만들기..." is present', () => {
  const menu = makeFakeElement('div', { className: 'oac-menu' });
  const row1 = makeFakeElement('button', { className: 'oac-menu__row' });
  row1.appendChild(makeFakeElement('span', { className: 'oac-menu__label', text: '작도 알림 만들기...' }));
  const row2 = makeFakeElement('button', { className: 'oac-menu__row' });
  row2.appendChild(makeFakeElement('span', { className: 'oac-menu__label', text: '알림...' }));
  const row3 = makeFakeElement('button', { className: 'oac-menu__row' });
  row3.appendChild(makeFakeElement('span', { className: 'oac-menu__label', text: '속성...' }));
  menu.appendChild(row1);
  menu.appendChild(row2);
  menu.appendChild(row3);

  const removed = dedupeAlertContextMenu(menu);
  assert.equal(removed, true);
  const labels = menu.querySelectorAll('.oac-menu__label').map(n => n.textContent);
  assert.deepEqual(labels, ['작도 알림 만들기...', '속성...']);
});

test('S10-2: dedupeAlertContextMenu preserves "알림..." on empty-chart menu without drawing alert item', () => {
  const menu = makeFakeElement('div', { className: 'oac-menu' });
  const row1 = makeFakeElement('button', { className: 'oac-menu__row' });
  row1.appendChild(makeFakeElement('span', { className: 'oac-menu__label', text: '53000에 알림 만들기...' }));
  const row2 = makeFakeElement('button', { className: 'oac-menu__row' });
  row2.appendChild(makeFakeElement('span', { className: 'oac-menu__label', text: '알림...' }));
  menu.appendChild(row1);
  menu.appendChild(row2);

  const removed = dedupeAlertContextMenu(menu);
  assert.equal(removed, false);
  assert.equal(menu.querySelectorAll('.oac-menu__row').length, 2);
});

test('S10-3: localizeAlertEditorDom translates Line, help text, and sets smart Korean default title', () => {
  const editor = makeFakeElement('div', { className: 'oac-alert-editor' });
  editor.appendChild(makeFakeElement('p', { className: 'oac-alert-context', text: 'BTCUSDT / crypto / 5m' }));

  const kindWrap = makeFakeElement('div', { attrs: { 'data-key': 'kind' } });
  const kindSel = makeFakeElement('select');
  kindSel.appendChild(makeFakeElement('option', { text: '작도 레벨' }));
  kindSel.options[0].value = 'drawing';
  kindSel.value = 'drawing';
  kindWrap.appendChild(kindSel);
  editor.appendChild(kindWrap);

  const drawWrap = makeFakeElement('div', { attrs: { 'data-key': 'drawingId' } });
  const drawSel = makeFakeElement('select');
  drawSel.appendChild(makeFakeElement('option', { text: '추세선' }));
  drawSel.options[0].value = 'd-1';
  drawSel.value = 'd-1';
  drawWrap.appendChild(drawSel);
  editor.appendChild(drawWrap);

  const levelWrap = makeFakeElement('div', { attrs: { 'data-key': 'level' } });
  const levelSel = makeFakeElement('select');
  levelSel.appendChild(makeFakeElement('option', { text: 'Line' }));
  levelSel.options[0].value = 'line';
  levelSel.value = 'line';
  levelWrap.appendChild(levelSel);
  editor.appendChild(levelWrap);

  const condWrap = makeFakeElement('div', { attrs: { 'data-key': 'condition' } });
  const condSel = makeFakeElement('select');
  condSel.appendChild(makeFakeElement('option', { text: '양방향 돌파' }));
  condSel.options[0].value = 'crossing';
  condSel.value = 'crossing';
  condWrap.appendChild(condSel);
  editor.appendChild(condWrap);

  const titleWrap = makeFakeElement('div', { attrs: { 'data-key': 'title' } });
  const titleInput = makeFakeElement('input');
  titleInput.value = 'Chart alert';
  titleWrap.appendChild(titleInput);
  editor.appendChild(titleWrap);

  const help = makeFakeElement('p', {
    className: 'oac-alert-help',
    text: 'Bar close evaluates confirmed values. Intrabar touch can fire on a wick that is absent from final history.',
  });
  editor.appendChild(help);

  const widget = {
    symbol: () => 'BTCUSDT',
    draw: { get: id => (id === 'd-1' ? { id: 'd-1', tool: 'trend-line' } : null) },
  };

  localizeAlertEditorDom(editor, widget);

  assert.equal(levelSel.options[0].textContent, '선');
  assert.equal(titleInput.value, 'BTCUSDT 추세선 돌파');
  assert.equal(
    help.textContent,
    '봉 마감은 확정된 값으로 평가합니다. 봉 진행 중은 최종 기록에 남지 않는 꼬리에서도 발동할 수 있습니다.'
  );
  assert.equal(localizeDrawingLevelTitle('Upper'), DRAWING_LEVEL_LABELS_KO.Upper);
  assert.equal(
    buildDefaultAlertTitle({ symbol: 'BTCUSDT', kind: 'indicator', indicatorName: 'Bollinger Bands', condition: 'crossingUp' }),
    'BTCUSDT Bollinger Bands 상향 돌파'
  );
});

test('S10-4: attachDrawingAlerts localizes alertInfo levels and getDrawingAlertBadgeMap tracks triggeredCount', () => {
  const draw = {
    get: id => (id === 'tl-1' ? { id: 'tl-1', tool: 'trend-line', style: { extendRight: true }, paneIndex: 0, points: [{ time: 100, price: 50000 }, { time: 200, price: 51000 }] } : null),
    alertInfo: () => ({ available: true, paneIndex: 0, levels: [{ id: 'line', title: 'Line' }] }),
  };
  const widget = { draw, symbol: () => 'BTCUSDT' };
  const handle = attachDrawingAlerts(widget);
  try {
    const info = draw.alertInfo('tl-1');
    assert.equal(info.available, true);
    assert.equal(info.levels[0].title, '선');
  } finally {
    handle.detach();
  }

  const map = getDrawingAlertBadgeMap([
    { alert: { id: 'a1', state: 'triggered', source: { kind: 'drawing', drawingId: 'tl-1' } } },
  ]);
  assert.equal(map.get('tl-1').count, 1);
  assert.equal(map.get('tl-1').activeCount, 0);
  assert.equal(map.get('tl-1').triggeredCount, 1);
});

test('S10-5: feeds/alerts.mjs saves and triggers both drawing alert and indicator alert on fake price bars', async t => {
  const dir = mkdtempSync(join(tmpdir(), 's10-alerts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'alerts.json');

  const now = Math.floor(Date.now() / 300000) * 300;
  const baseBars = Array.from({ length: 40 }, (_, i) => {
    const tSec = now - (40 - i) * 300;
    const c = 53000 + (i % 3) * 10;
    return { time: tSec, open: c - 20, high: c + 30, low: c - 30, close: c, volume: 100 };
  });
  let phase = 0;

  const monitor = createMonitor(
    async () => {
      if (phase === 0) return { bars: baseBars.map(b => ({ ...b })) };
      const spikeBar = {
        time: now + 300,
        open: 53000,
        high: 56000,
        low: 52900,
        close: 55500,
        volume: 500,
      };
      return { bars: [...baseBars.map(b => ({ ...b })), spikeBar] };
    },
    file,
    60000,
    { notify: () => {} }
  );
  t.after(() => monitor.close());

  const refTime = baseBars.at(-1).time;
  // 1. Drawing alert (horizontal-line at 54000)
  monitor.change({
    action: 'create',
    alert: {
      id: 'draw-tl-1',
      scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
      source: { kind: 'drawing', drawingId: 'tl-1', level: 'line' },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      title: 'BTCUSDT 추세선 돌파',
      cooldownSeconds: 0,
    },
    geometry: {
      drawing: {
        id: 'tl-1',
        tool: 'trend-line', style: { extendRight: true },
        paneIndex: 0,
        points: [
          { time: baseBars[20].time, price: 54000 },
          { time: refTime, price: 54000 },
        ],
      },
      refTime,
      xs: [-19, 0],
      log: false,
    },
  });

  // 2. Indicator alert (SMA(20) crossingUp 53100)
  monitor.change({
    action: 'create',
    alert: {
      id: 'ind-sma-1',
      scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
      source: { kind: 'indicator', instanceId: 'sma-1', plotKey: 'ma', value: 53100 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      title: 'BTCUSDT SMA(20) 상향 돌파',
      cooldownSeconds: 0,
    },
    study: { id: 'sma', settings: { length: 20, source: 'close' } },
  });

  await monitor.poll();
  assert.equal(monitor.snapshot().rules.length, 2);
  assert.equal(monitor.snapshot().history.length, 0);

  // Trigger both alerts with fake spike bar
  phase = 1;
  await monitor.poll();

  const snap = monitor.snapshot();
  assert.equal(snap.history.length, 2);
  assert.ok(snap.rules.every(r => r.alert.state === 'triggered'));
  const titles = snap.history.map(h => h.title);
  assert.ok(titles.includes('BTCUSDT 추세선 돌파'));
  assert.ok(titles.includes('BTCUSDT SMA(20) 상향 돌파'));
});
