import test from 'node:test';
import assert from 'node:assert/strict';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';

function createFakeDom(t) {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const byId = new Map();

  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    let text = '';
    const children = [];
    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      value: '',
      type: '',
      title: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      dataset: {},
      style: {},
      parentNode: null,
      focused: false,
      get children() {
        return children;
      },
      get textContent() {
        return text + children.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
      set textContent(v) {
        text = String(v ?? '');
        children.length = 0;
      },
      classList: {
        add: (...cls) => {
          cls.forEach(c => classes.add(c));
          node.className = [...classes].join(' ');
        },
        remove: (...cls) => {
          cls.forEach(c => classes.delete(c));
          node.className = [...classes].join(' ');
        },
        contains: c => classes.has(c) || String(node.className).split(/\s+/).includes(c),
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') {
          this.id = String(v);
          byId.set(this.id, this);
        }
        if (k === 'class') {
          classes.clear();
          String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
          this.className = String(v);
        }
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        listeners.get(ev)?.delete(fn);
      },
      listenerCount(ev) {
        return listeners.get(ev)?.size ?? 0;
      },
      dispatchEvent(ev) {
        const evt = { currentTarget: node, target: node, preventDefault() {}, stopPropagation() {}, ...ev };
        for (const fn of [...(listeners.get(evt.type) ?? [])]) fn(evt);
        return true;
      },
      click() {
        if (typeof node.onclick === 'function') node.onclick({ currentTarget: node, target: node });
        node.dispatchEvent({ type: 'click' });
      },
      focus() {
        node.focused = true;
        doc.activeElement = node;
      },
      append(...items) {
        for (const it of items) {
          if (it == null) continue;
          if (typeof it === 'string') {
            children.push({ nodeType: 3, nodeValue: it, parentNode: node });
            continue;
          }
          if (it.parentNode) it.remove();
          it.parentNode = node;
          children.push(it);
        }
      },
      appendChild(c) {
        node.append(c);
        return c;
      },
      replaceChildren(...items) {
        text = '';
        for (const c of children) c.parentNode = null;
        children.length = 0;
        node.append(...items);
      },
      after(...items) {
        if (!node.parentNode) return;
        const sibs = node.parentNode.children;
        const idx = sibs.indexOf(node);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove();
          it.parentNode = node.parentNode;
        }
        sibs.splice(idx + 1, 0, ...toInsert);
      },
      before(...items) {
        if (!node.parentNode) return;
        const sibs = node.parentNode.children;
        const idx = sibs.indexOf(node);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove();
          it.parentNode = node.parentNode;
        }
        sibs.splice(idx, 0, ...toInsert);
      },
      remove() {
        if (!node.parentNode) return;
        const sibs = node.parentNode.children;
        const idx = sibs.indexOf(node);
        if (idx >= 0) sibs.splice(idx, 1);
        node.parentNode = null;
      },
      add(opt) {
        node.append(opt);
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const match = (el, s) => {
          if (el.nodeType !== 1) return false;
          if (s.startsWith('#')) return el.id === s.slice(1);
          if (s.startsWith('.')) return el.classList.contains(s.slice(1));
          const tagAttr = s.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
          if (tagAttr) {
            const [, tg, an, av] = tagAttr;
            if (tg && el.tagName !== tg.toUpperCase()) return false;
            if (an.startsWith('data-')) {
              const camel = an.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
              if (!(camel in el.dataset) && !el.hasAttribute(an)) return false;
              return av === undefined ? true : String(el.dataset[camel] ?? el.getAttribute(an)) === av;
            }
            if (!el.hasAttribute(an)) return false;
            return av === undefined ? true : el.getAttribute(an) === av;
          }
          return el.tagName === s.toUpperCase();
        };
        const walk = el => {
          for (const c of el.children) {
            if (c.nodeType !== 1) continue;
            if (parts.some(p => match(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
    };
    return node;
  }

  const head = makeNode('head');
  const body = makeNode('body');
  const root = makeNode('html');
  root.append(head, body);

  const doc = {
    hidden: false,
    head,
    body,
    documentElement: root,
    activeElement: null,
    createElement: makeNode,
    getElementById: id => byId.get(id) ?? null,
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };

  globalThis.document = doc;
  globalThis.Option = function Option(label, value) {
    const o = makeNode('option');
    o.textContent = label;
    o.value = value ?? label;
    return o;
  };

  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  });

  return { doc, makeNode };
}

const flush = () => new Promise(r => setTimeout(r, 0));

test('R12-c4-1: injected PANEL_CSS enforces theme tokens, light-theme badge contrast, 28-30px controls, focus-visible, and narrow grid layout', async t => {
  const { doc, makeNode } = createFakeDom(t);
  const origGet = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGet; });
  deskClient.getAlerts = async () => ({ enabled: true, desktop: false, rules: [], history: [] });

  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const ctrl = mountAlerts(null, { container: panel });
  t.after(() => ctrl.destroy());
  await flush();

  const styleEl = doc.head.querySelector('style[data-desk-alerts-style]');
  assert.ok(styleEl, 'desk-alerts style tag must be injected');
  const css = styleEl.textContent;

  assert.match(css, /var\(--ui-ok-bg/);
  assert.match(css, /var\(--ui-ok-text/);
  assert.match(css, /var\(--ui-warn-bg/);
  assert.match(css, /var\(--ui-warn-text/);
  assert.match(css, /var\(--ui-bad-bg/);
  assert.match(css, /var\(--ui-bad-text/);
  assert.match(css, /var\(--ui-bg-active/);
  assert.match(css, /\.alert-tab-badge\[data-state="triggered"\][^}]*color:\s*#ffffff/);
  assert.match(css, /height:\s*28px/);
  assert.match(css, /height:\s*30px/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto/);
});

test('R12-c4-2: empty states show next-action guides without breaking list text, and guides hide when populated', async t => {
  const { doc, makeNode } = createFakeDom(t);
  const origGet = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGet; });

  let snapshot = { enabled: true, desktop: false, rules: [], history: [] };
  deskClient.getAlerts = async () => structuredClone(snapshot);

  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const ctrl = mountAlerts(null, { container: panel });
  t.after(() => ctrl.destroy());
  await flush();

  const rulesList = panel.querySelector('[data-alerts-list]');
  const rulesGuide = panel.querySelector('[data-alerts-rules-guide]');
  const historyGuide = panel.querySelector('[data-alerts-history-guide]');

  assert.equal(rulesList.children[0].textContent, '등록한 조건이 없습니다.');
  assert.equal(rulesGuide.hidden, false);
  assert.match(rulesGuide.textContent, /차트 알림 설정/);
  assert.equal(historyGuide.hidden, false);
  assert.match(historyGuide.textContent, /발생 시각과 값/);

  // Populate 1 armed rule + 1 history item -> guides hide; filter to 'disabled' -> filtered guide appears
  snapshot = {
    enabled: true,
    desktop: false,
    rules: [{
      key: 'kr/005930/D/r1',
      alert: {
        id: 'r1',
        title: '삼성전자 돌파',
        state: 'armed',
        scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
        source: { kind: 'price', price: 60000 },
      },
      status: { checked: true },
    }],
    history: [{ at: Date.now(), exchange: 'kr', symbol: '005930', interval: 'D', title: '삼성전자 돌파', value: 60500 }],
  };
  await ctrl.refresh();
  assert.equal(rulesGuide.hidden, true);
  assert.equal(historyGuide.hidden, true);

  panel.querySelector('[data-alerts-filter="disabled"]').click();
  assert.equal(rulesList.children[0].textContent, '선택한 상태의 알림이 없습니다.');
  assert.equal(rulesGuide.hidden, false);
  assert.match(rulesGuide.textContent, /전체/);
});

test('R12-c4-3: raw English errors localize with retry button, disabled controls explain reasons, and Esc closes panel', async t => {
  const { doc, makeNode } = createFakeDom(t);
  const origGet = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGet; });

  let failWith = new Error('Failed to fetch');
  const snapshot = {
    enabled: false,
    desktop: false,
    rules: [{
      key: 'kr/005930/D/r1',
      alert: {
        id: 'r1',
        title: '단독 조건',
        state: 'armed',
        scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
        source: { kind: 'price', price: 60000 },
      },
      status: { checked: true, error: 'ECONNREFUSED' },
    }],
    history: [],
  };
  deskClient.getAlerts = async () => {
    if (failWith) throw failWith;
    return structuredClone(snapshot);
  };

  const toggleBtn = makeNode('button');
  toggleBtn.setAttribute('id', 'alerts-toggle');
  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  panel.hidden = false;
  doc.body.append(toggleBtn, panel);

  const ctrl = mountAlerts(null, { container: panel });
  await flush();

  const note = panel.querySelector('[data-alerts-status]');
  const retryBtn = panel.querySelector('[data-alerts-retry]');
  assert.equal(note.dataset.state, 'error');
  assert.ok(!note.textContent.includes('Failed to fetch'), 'raw English error must not leak');
  assert.match(note.textContent, /저장 또는 조회 실패 · 네트워크 또는 시세 연결/);
  assert.equal(retryBtn.hidden, false);

  // Clicking createBtn without active widget explains why instead of silent no-op
  panel.querySelector('[data-alerts-create]').click();
  assert.match(note.textContent, /활성 차트가 없습니다/);

  // Retry succeeds -> clears error, hides retry button, renders localized rule error & paused-global badge
  failWith = null;
  retryBtn.click();
  await flush();
  assert.equal(note.textContent, '');
  assert.equal(retryBtn.hidden, true);

  const rulesList = panel.querySelector('[data-alerts-list]');
  const badge = rulesList.children[0].querySelector('.alert-state-badge');
  assert.ok(badge.className.includes('alert-state-badge--disabled'));
  assert.match(badge.title, /전체 감시/);
  const errLine = rulesList.children[0].querySelector('.alert-row-error');
  assert.ok(errLine);
  assert.ok(!errLine.textContent.includes('ECONNREFUSED'));
  assert.match(errLine.textContent, /네트워크 또는 시세 연결/);

  // Compound editor explains why second select & submit are disabled with only 1 rule
  const compound = panel.querySelector('.compound-alert');
  const [firstSel, secondSel] = compound.querySelectorAll('select');
  const submitBtn = compound.querySelector('button');
  assert.equal(firstSel.disabled, false);
  assert.equal(secondSel.disabled, true);
  assert.equal(submitBtn.disabled, true);
  assert.match(secondSel.title, /같은 종목·봉 주기/);
  assert.match(submitBtn.title, /같은 종목과 봉 주기/);

  // Escape closes open <details> first, then closes standalone panel and restores toggle focus
  compound.open = true;
  panel.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(compound.open, false);
  assert.equal(panel.hidden, false);

  panel.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(panel.hidden, true);
  assert.equal(toggleBtn.focused, true);

  ctrl.destroy();
  assert.equal(panel.children.length, 0);
});
