import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDrawingTool } from 'openalgo-charts/draw';
import {
  buildDrawingAlertSeed,
  getDrawingToolLabel,
  localizeAlertEditorDom,
  localizeDrawingDialogDom,
  localizeDrawingLevelTitle,
  mountDrawingAlertBadges,
  syncDrawingAlertOnUpdate,
} from '../src/drawing-alerts.js';
import {
  attachDrawingTextEditor,
  patchFilledDrawingHitTest,
} from '../src/drawing-usability.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeNode(tag, { className = '', text = '', attrs = {}, disabled = false, value = '' } = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    className,
    _text: text,
    value,
    disabled,
    hidden: false,
    title: '',
    tabIndex: -1,
    innerHTML: '',
    innerText: '',
    isContentEditable: true,
    dataset: {},
    style: {},
    options: [],
    selectedIndex: 0,
    parentNode: null,
    ownerDocument: null,
    children,
    classList: {
      contains: cls => String(el.className || '').split(/\s+/).includes(cls),
      add: (...cls) => {
        const cur = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        for (const c of cls) cur.add(c);
        el.className = [...cur].join(' ');
      },
    },
    get textContent() {
      return this._text + children.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      children.length = 0;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
      if (k === 'title') this.title = String(v);
    },
    getAttribute(k) {
      if (k === 'title' && this.title) return this.title;
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild?.(child);
      child.parentNode = el;
      child.ownerDocument = el.ownerDocument;
      children.push(child);
      if (el.tagName === 'SELECT' && child.tagName === 'OPTION') el.options.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      this.parentNode?.removeChild?.(this);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
    focus() {
      if (el.ownerDocument) el.ownerDocument.activeElement = el;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 640, height: 400 };
    },
    querySelectorAll(selector) {
      const sels = selector.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const matchPart = (node, part) => {
        if (part.includes(' ')) {
          const [anc, leaf] = part.split(/\s+/, 2);
          if (!matchPart(node, leaf)) return false;
          let cur = node.parentNode;
          while (cur) {
            if (matchPart(cur, anc)) return true;
            cur = cur.parentNode;
          }
          return false;
        }
        if (part.startsWith('.')) return node.classList.contains(part.slice(1));
        if (part.startsWith('[')) {
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
          if (!m) return false;
          const val = m[1].startsWith('data-')
            ? (node.getAttribute(m[1]) ?? node.dataset?.[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())])
            : node.getAttribute(m[1]);
          return m[2] === undefined ? val != null : String(val) === m[2];
        }
        return node.tagName === part.toUpperCase();
      };
      const walk = node => {
        for (const ch of node.children) {
          if (sels.some(s => matchPart(ch, s))) out.push(ch);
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

function makeDoc({ theme = 'dark' } = {}) {
  const doc = {
    activeElement: null,
    documentElement: {
      getAttribute: k => (k === 'data-tv-theme' ? theme : null),
    },
    head: null,
    body: null,
    defaultView: null,
    createElement(tag) {
      const n = makeNode(tag);
      n.ownerDocument = doc;
      return n;
    },
    getElementById(id) {
      const search = node => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = search(c);
          if (hit) return hit;
        }
        return null;
      };
      return search(doc.head) ?? search(doc.body);
    },
  };
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  return doc;
}

test('R12-c5-1: buildDrawingAlertSeed & syncDrawingAlertOnUpdate use localized Korean labels and non-jargon notices', () => {
  const tlSeed = buildDrawingAlertSeed(
    {
      id: 'tl-1',
      tool: 'trend-line',
      points: [{ time: 100, price: 100 }, { time: 200, price: 200 }],
      style: {},
    },
    { symbol: 'BTCUSDT', barTime: 150, currentPrice: 120 },
  );
  assert.equal(tlSeed.title, 'BTCUSDT · 추세선');

  const fibSeed = buildDrawingAlertSeed(
    {
      id: 'fib-1',
      tool: 'fib-retracement',
      points: [{ time: 100, price: 100 }, { time: 200, price: 200 }],
      style: {},
    },
    { symbol: 'BTCUSDT', barTime: 150, currentPrice: 120, level: 'ratio:0.618' },
  );
  assert.ok(fibSeed.title.includes('피보나치 되돌림'));
  assert.doesNotMatch(fibSeed.title, /Fib Retracement/i);

  assert.equal(localizeDrawingLevelTitle('boundary'), '경계선');
  assert.equal(localizeDrawingLevelTitle('ratio:0.618'), '0.618 레벨');
  assert.equal(getDrawingToolLabel('trend-angle'), '추세 각도');

  assert.throws(
    () => buildDrawingAlertSeed({ id: 'ta-1', tool: 'trend-angle', points: [{ time: 1, price: 1 }] }),
    /알림을 지원하지 않는 작도 도구입니다: 추세 각도/,
  );
  assert.throws(
    () => buildDrawingAlertSeed({ id: 'tl-empty', tool: 'trend-line', points: [] }),
    /작도 기준점이 없습니다/,
  );

  const notices = [];
  syncDrawingAlertOnUpdate(
    { id: 'tl-1', tool: 'trend-line', points: [{ time: 100, price: 110 }, { time: 200, price: 210 }] },
    {
      rules: [
        {
          key: 'c1',
          managed: 'compound',
          alert: { id: 'c1', source: { kind: 'compound' } },
          parts: [{ alert: { source: { kind: 'drawing', drawingId: 'tl-1' } } }],
        },
      ],
      updateRule: (_r, p) => p,
      onNotify: n => notices.push(n),
    },
  );
  assert.equal(notices.length, 1);
  assert.ok(!notices[0].message.includes('스냅샷'));
  assert.ok(notices[0].message.includes('기존 등록 기준 위치'));
});

test('R12-c5-2: localizeAlertEditorDom explains disabled Save/Create buttons and localizes drawing summaries', () => {
  const doc = makeDoc();
  const editor = doc.createElement('div');
  editor.className = 'oac-panel oac-alert-editor';

  const kindWrap = doc.createElement('div');
  kindWrap.setAttribute('data-key', 'kind');
  const kindSel = doc.createElement('select');
  const kindOpt = doc.createElement('option');
  kindOpt.value = 'drawing';
  kindOpt.textContent = '작도 레벨';
  kindSel.appendChild(kindOpt);
  kindSel.value = 'drawing';
  kindWrap.appendChild(kindSel);

  const drawWrap = doc.createElement('div');
  drawWrap.setAttribute('data-key', 'drawingId');
  const drawSel = doc.createElement('select');
  const drawOpt = doc.createElement('option');
  drawOpt.value = 'ta-1';
  drawOpt.textContent = '추세 각도';
  drawSel.appendChild(drawOpt);
  drawSel.value = 'ta-1';
  drawWrap.appendChild(drawSel);

  const errEl = doc.createElement('p');
  errEl.className = 'oac-alert-error';

  const saveBtn = doc.createElement('button');
  saveBtn.setAttribute('data-action', 'save-alert');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Save';

  editor.appendChild(kindWrap);
  editor.appendChild(drawWrap);
  editor.appendChild(errEl);
  editor.appendChild(saveBtn);

  const widget = {
    symbol: () => 'BTCUSDT',
    draw: {
      get: id => (id === 'ta-1' ? { id: 'ta-1', tool: 'trend-angle' } : null),
    },
  };

  localizeAlertEditorDom(editor, widget);
  assert.match(errEl.textContent, /추세 각도 도구는 작도 알림을 지원하지 않습니다/);
  assert.equal(saveBtn.title, errEl.textContent);
  assert.equal(saveBtn.textContent, '저장');

  // Empty drawing list case
  drawSel.options = [];
  drawSel.children.length = 0;
  drawSel.value = '';
  errEl.textContent = '';
  saveBtn.title = '';
  localizeAlertEditorDom(editor, widget);
  assert.match(errEl.textContent, /차트에 알림을 설정할 수 있는 작도가 없습니다/);

  // Alerts list disabled create button + summary with boundary & ratio
  const listDlg = doc.createElement('div');
  listDlg.className = 'oac-alerts';
  const summary = doc.createElement('div');
  summary.className = 'oac-alerts__summary';
  summary.textContent = '피보나치 알림\nBTCUSDT / crypto / 1h\nUnavailable drawing / ratio:0.618 / boundary';
  const createBtn = doc.createElement('button');
  createBtn.setAttribute('data-action', 'create-alert');
  createBtn.disabled = true;
  listDlg.appendChild(summary);
  listDlg.appendChild(createBtn);

  localizeAlertEditorDom(listDlg, widget);
  assert.ok(summary.textContent.includes('사용할 수 없는 작도'));
  assert.ok(summary.textContent.includes('0.618 레벨'));
  assert.ok(summary.textContent.includes('경계선'));
  assert.ok(createBtn.title.length > 0);
});

test('R12-c5-3: localizeDrawingDialogDom translates disabled reason suffixes, adds disabled tooltips, and adds coords empty state', () => {
  const doc = makeDoc();
  const props = doc.createElement('div');
  props.className = 'oac-panel oac-props';

  const delBtn = doc.createElement('button');
  delBtn.title = '삭제 (locked)';
  delBtn.disabled = true;

  const lockBtn = doc.createElement('button');
  lockBtn.title = 'Lock (read-only)';
  lockBtn.disabled = true;

  const editLevelsBtn = doc.createElement('button');
  editLevelsBtn.dataset.act = 'edit-levels';
  editLevelsBtn.disabled = true;
  editLevelsBtn.textContent = 'Edit levels...';

  const restoreBtn = doc.createElement('button');
  restoreBtn.disabled = true;
  restoreBtn.textContent = 'Restore defaults';

  const coords = doc.createElement('div');
  coords.className = 'oac-coords';

  props.appendChild(delBtn);
  props.appendChild(lockBtn);
  props.appendChild(editLevelsBtn);
  props.appendChild(restoreBtn);
  props.appendChild(coords);

  const count = localizeDrawingDialogDom(props);
  assert.ok(count >= 5);
  assert.equal(delBtn.title, '삭제 (잠금됨)');
  assert.equal(lockBtn.title, '잠금 (읽기 전용)');
  assert.equal(editLevelsBtn.textContent, '레벨 편집...');
  assert.match(editLevelsBtn.title, /잠금 또는 읽기 전용/);
  assert.equal(restoreBtn.textContent, '기본값 복원');
  assert.match(restoreBtn.title, /읽기 전용/);

  const emptyNote = coords.querySelector('[data-md-coords-empty="true"]');
  assert.ok(emptyNote, 'empty coordinates tab should show Korean empty guidance');
  assert.match(emptyNote.textContent, /차트에서 작도를 먼저 선택하세요/);

  // Adding a row removes the empty note on subsequent localization
  const row = doc.createElement('div');
  row.className = 'oac-coords__row';
  coords.appendChild(row);
  localizeDrawingDialogDom(props);
  assert.equal(coords.querySelector('[data-md-coords-empty="true"]'), null);
});

test('R12-c5-4: badge CSS uses accessible count contrast and light-theme-safe variables', () => {
  const doc = makeDoc({ theme: 'light' });
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const overlay = mountDrawingAlertBadges(
    {
      exchange: () => 'spot',
      symbol: () => 'BTCUSDT',
      interval: () => '1m',
      draw: { get: () => null },
    },
    { container: host, doc, getRules: () => [] },
  );
  const styleEl = doc.getElementById('md-drawing-alert-badge-css');
  assert.ok(styleEl);
  assert.doesNotMatch(styleEl.textContent, /--oac-acc-2/);
  assert.doesNotMatch(styleEl.textContent, /color:\s*var\(--oac-bg/);
  assert.match(styleEl.textContent, /color:\s*#ffffff/);
  assert.match(styleEl.textContent, /var\(--oac-warn/);
  overlay.destroy();
});

test('R12-c5-5: patchFilledDrawingHitTest hits default-filled shapes and attachDrawingTextEditor handles light theme, alignment, focus, and blocked toasts', () => {
  patchFilledDrawingHitTest();
  const tri = getDrawingTool('triangle');
  const triPts = [{ x: 100, y: 200 }, { x: 260, y: 200 }, { x: 180, y: 80 }];
  // style.fill omitted -> inherits defaultStyle.fill: true -> interior click hits
  assert.equal(
    tri.distance(180, 160, { pts: triPts, drawing: { tool: 'triangle', style: {} }, rc: { plotWidth: 800, plotHeight: 500, dpr: 1 } }),
    0,
  );

  const ch = getDrawingTool('parallel-channel');
  const chPts = [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 200, y: 120 }];
  assert.equal(
    ch.distance(200, 160, { pts: chPts, drawing: { tool: 'parallel-channel', style: {} }, rc: { plotWidth: 800, plotHeight: 500, dpr: 1 } }),
    0,
  );

  // Light theme inline editor with #ffffff drawing color falls back to var(--text-strong, inherit)
  const doc = makeDoc({ theme: 'light' });
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const toasts = [];
  const drawings = new Map([
    ['t-white', {
      id: 't-white',
      tool: 'text',
      paneIndex: 0,
      points: [{ time: 300, price: 200 }],
      text: { value: '메모', fontSize: 14, align: 'center' },
      style: { color: '#ffffff' },
    }],
    ['t-locked', {
      id: 't-locked',
      tool: 'text',
      locked: true,
      paneIndex: 0,
      points: [{ time: 100, price: 100 }],
      text: { value: '잠금', fontSize: 14 },
    }],
  ]);
  const widget = {
    root,
    toast: (msg, kind) => toasts.push({ msg, kind }),
    chart: {
      _container: root,
      on: () => () => {},
      timeToCoordinate: t => t,
      priceToCoordinate: p => p,
    },
    draw: {
      get: id => drawings.get(id),
      update() {},
    },
  };

  const ctrl = attachDrawingTextEditor(widget);
  const session = ctrl.openEditor('t-white');
  assert.ok(session?.el);
  assert.equal(session.el.style.color, 'var(--text-strong, inherit)');
  assert.match(session.el.title, /Enter/);
  assert.ok(session.el.style.maxWidth);

  // Escape restores focus to chart container
  session.el.dispatch('keydown', {
    key: 'Escape',
    isComposing: false,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(doc.activeElement, root);

  // Locked drawing called via widget.editDrawingText notifies user
  assert.equal(widget.editDrawingText('t-locked'), null);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].msg, /잠긴 작도/);
  ctrl.destroy();
});

test('R12-c5-6: tv-theme.css appends R12-c5 block with LF endings', () => {
  const css = readFileSync(join(ROOT_DIR, 'src/tv-theme.css'), 'utf8');
  assert.equal(css.includes('\r\n'), false);
  assert.match(css, /\/\* R12-c5 시작 \*\/[\s\S]*\/\* R12-c5 끝 \*\//);
});
