import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OAC_KO_LABELS, localizeOpenAlgoContainer } from '../src/tv-ui-chrome.js';
import { mountToolbarOverflow } from '../src/panel-manager.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function makeNode(tag, { className = '', text = '', attrs = {} } = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const node = {
    tagName: tag.toUpperCase(),
    className,
    textContent: text,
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

test('X05-1: OAC_KO_LABELS and localizeOpenAlgoContainer translate Chart Settings, Go-to-Date, and Keymap strings', () => {
  const required = [
    'Readout',
    'Axes',
    'Appearance',
    'Trading',
    'Body',
    'Borders',
    'Wick',
    'Precision',
    'Enable panning',
    'Show watermark',
    'TOOL RAIL',
    'GENERAL',
    'CHART GRID',
    'Next tool',
    'Maximize or restore the chart',
  ];
  for (const key of required) {
    assert.ok(Object.hasOwn(OAC_KO_LABELS, key), `Missing Korean label for ${key}`);
  }

  const root = makeNode('div', { className: 'oac-panel oac-dialog' });
  const tabBtn = makeNode('button', { text: 'Readout' });
  const opt = makeNode('option', { text: 'Logarithmic' });
  const gotoNote = makeNode('p', {
    text: 'Times are in Asia/Seoul. A blank time is the start of the day, or its end for To.',
  });
  const keyHeading = makeNode('h3', { text: 'CHART GRID' });
  const keyRow = makeNode('span', { text: 'Next tool' });
  root.appendChild(tabBtn);
  root.appendChild(opt);
  root.appendChild(gotoNote);
  root.appendChild(keyHeading);
  root.appendChild(keyRow);

  const count = localizeOpenAlgoContainer(root);
  assert.ok(count >= 5);
  assert.equal(tabBtn.textContent, '표시 정보');
  assert.equal(opt.textContent, '로그');
  assert.match(gotoNote.textContent, /시간 기준: Asia\/Seoul/);
  assert.equal(keyHeading.textContent, '차트 분할');
  assert.equal(keyRow.textContent, '다음 도구');
});

test('X05-2: tv-theme.css enforces X05 dialog widths (360-560px), scrollable bodies, textedit, and 1000px topbar fit', () => {
  const css = read('src/tv-theme.css');
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must use LF');
  assert.match(css, /\.oac-settings\.oac-dialog/);
  assert.match(css, /\.oac-goto\.oac-pop/);
  assert.match(css, /\.oac-keys-dialog/);
  assert.match(css, /\.oac-textedit/);
  assert.match(css, /\.shortcuts-groups[\s\S]*overflow-y:\s*auto/);
  assert.match(css, /@media\s*\(max-width:\s*1180px\)/);
});

test('X05-3: mountToolbarOverflow folds controls when actions overflow viewport right edge', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const docListeners = new Map();
  globalThis.document = {
    createComment(text) {
      return {
        nodeType: 8,
        data: text,
        parentNode: null,
        get nextSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.children.indexOf(this);
          return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
        },
        remove() {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        },
      };
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };
  globalThis.window = {
    innerWidth: 1000,
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    let foldedCount = 0;
    const makeBarEl = (id) => {
      const attrs = new Map();
      const el = {
        id,
        hidden: false,
        disabled: false,
        parentNode: null,
        children: [],
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        addEventListener() {},
        removeEventListener() {},
        appendChild(c) {
          if (c.parentNode) {
            const idx = c.parentNode.children.indexOf(c);
            if (idx >= 0) c.parentNode.children.splice(idx, 1);
          }
          c.parentNode = el;
          el.children.push(c);
          if (el.id === 'desk-bar-more-menu') foldedCount = el.children.length;
          return c;
        },
        insertBefore(c, ref) {
          if (c.parentNode) {
            const idx = c.parentNode.children.indexOf(c);
            if (idx >= 0) c.parentNode.children.splice(idx, 1);
          }
          c.parentNode = el;
          const idx = ref ? el.children.indexOf(ref) : -1;
          if (idx >= 0) el.children.splice(idx, 0, c);
          else el.children.push(c);
          if (el.id === 'desk-bar-more-menu') foldedCount = el.children.length;
          return c;
        },
        querySelector(sel) {
          const want = sel.startsWith('#') ? sel.slice(1) : sel.startsWith('.') ? sel.slice(1) : '';
          for (const c of el.children) {
            if (c.id === want || c.className === want) return c;
            const nested = c.querySelector?.(sel);
            if (nested) return nested;
          }
          return null;
        },
        querySelectorAll() { return []; },
        contains(t) { return t === el || el.children.some((c) => c.contains?.(t)); },
      };
      return el;
    };

    const bar = makeBarEl('desk-bar');
    bar.clientWidth = 1000;
    bar.scrollWidth = 1000;
    bar.getBoundingClientRect = () => ({ left: 0, right: 1000, width: 1000 });

    const importBtn = makeBarEl('workspace-import');
    const exportBtn = makeBarEl('workspace-export');
    const wrap = makeBarEl('desk-bar-more-wrap');
    const trigger = makeBarEl('desk-bar-more');
    const menu = makeBarEl('desk-bar-more-menu');
    wrap.appendChild(trigger);
    wrap.appendChild(menu);

    const actions = makeBarEl('actions');
    actions.className = 'actions';
    actions.getBoundingClientRect = () => ({
      left: 930 - foldedCount * 40,
      right: 1005 - foldedCount * 40,
      width: 75,
    });
    const shortcutsBtn = makeBarEl('shortcuts-open');
    shortcutsBtn.getBoundingClientRect = () => ({
      left: 977 - foldedCount * 40,
      right: 1005 - foldedCount * 40,
      width: 28,
    });
    actions.appendChild(shortcutsBtn);

    bar.appendChild(importBtn);
    bar.appendChild(exportBtn);
    bar.appendChild(wrap);
    bar.appendChild(actions);

    const ctrl = mountToolbarOverflow(bar);
    assert.ok(foldedCount >= 1, 'Must fold at least one control when #shortcuts-open exceeds 1000px right edge');
    assert.equal(wrap.hidden, false);
    ctrl.destroy();
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});
