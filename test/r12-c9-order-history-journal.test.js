import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/book.js') {
      return { shortCircuit: true, url: bookUrl };
    }
    return nextResolve(specifier, context);
  },
});

const { mountOrderHistory } = await import('../src/order-history.js');
const { deskClient } = await import('../src/desk-client.js');
const { mountJournal } = await import('../src/journal.js');

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);

function toDatasetKey(attrName) {
  return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimpleSelector(el, part) {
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
        const key = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, key)) {
          hasAttr = true;
          actual = String(el.dataset[key]);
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

function matchesSelector(el, selector) {
  return selector.split(',').some(sel => {
    const parts = sel.trim().split(/\s+/);
    let current = el;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (!current) return false;
      if (i === parts.length - 1) {
        if (!matchesSimpleSelector(current, parts[i])) return false;
        current = current.parentNode;
      } else {
        while (current && !matchesSimpleSelector(current, parts[i])) {
          current = current.parentNode;
        }
        if (!current) return false;
        current = current.parentNode;
      }
    }
    return true;
  });
}

function parseAttributes(attrText, el) {
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    const [, rawName, dq, sq, bare] = match;
    el.setAttribute(rawName, dq ?? sq ?? bare ?? '');
  }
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
          if (stack[i].tagName === 'SELECT') stack[i]._syncDefaultValue();
          stack.length = i;
          break;
        }
      }
    } else if (openTag) {
      const node = doc.createElement(openTag);
      if (attrText && attrText.trim()) parseAttributes(attrText, node);
      parent.appendChild(node);
      if (!VOID_TAGS.has(node.tagName)) stack.push(node);
    } else if (text && text.trim() !== '') {
      parent.appendChild(doc.createTextNode(text));
    }
  }
}

function createFakeDom({ canvasWidth = 480, canvasHeight = 220 } = {}) {
  const downloaded = [];

  class FakeClassList {
    constructor() { this._set = new Set(); }
    add(...tokens) { for (const t of tokens) if (t) this._set.add(t); }
    remove(...tokens) { for (const t of tokens) this._set.delete(t); }
    contains(t) { return this._set.has(t); }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    toString() { return [...this._set].join(' '); }
  }

  class FakeNode {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new FakeClassList();
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.type = '';
      this.title = '';
      this.href = '';
      this.download = '';
      this._value = '';
      this.selected = false;
      this._id = '';
      this._text = '';
      this._listeners = new Map();
      this.clientWidth = this.tagName === 'CANVAS' ? canvasWidth : 480;
      this.clientHeight = this.tagName === 'CANVAS' ? canvasHeight : 220;
      this.width = 0;
      this.height = 0;
      this._ctx = null;
      this._rect = { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    }
    get id() { return this._id; }
    set id(val) { this._id = String(val ?? ''); }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._sync(val); }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = String(val ?? '');
    }
    get innerHTML() { return ''; }
    set innerHTML(val) {
      this.replaceChildren();
      if (val) parseHtmlInto(this, String(val), this.ownerDocument);
    }
    get options() { return this.children.filter(c => c.tagName === 'OPTION'); }
    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.options;
        if (opts.some(o => o.value === this._value)) return this._value;
        const selected = opts.find(o => o.selected);
        return selected ? selected.value : (opts[0]?.value ?? this._value);
      }
      return this._value;
    }
    set value(val) {
      this._value = String(val ?? '');
      if (this.tagName === 'SELECT') {
        for (const o of this.options) o.selected = o.value === this._value;
      }
    }
    _syncDefaultValue() {
      const opts = this.options;
      const sel = opts.find(o => o.selected) ?? opts[0];
      if (sel) this._value = sel.value;
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
      if (name === 'type') this.type = str;
      if (name === 'title') this.title = str;
      if (name === 'value') this._value = str;
      if (name === 'hidden') this.hidden = true;
      if (name === 'disabled') this.disabled = true;
      if (name === 'selected') this.selected = true;
      if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
    }
    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }
    hasAttribute(name) {
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) return Object.hasOwn(this.dataset, toDatasetKey(name));
      return false;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
      if (name === 'disabled') this.disabled = false;
      if (name.startsWith('data-')) delete this.dataset[toDatasetKey(name)];
    }
    appendChild(node) {
      if (!node) return node;
      if (node.nodeType === 11) {
        const moved = [...node.children];
        node.children.length = 0;
        for (const child of moved) this.appendChild(child);
        return node;
      }
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx === -1) return node;
      this.children.splice(idx, 1);
      node.parentNode = null;
      return node;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      this._text = '';
      for (const n of nodes) this.appendChild(n);
      if (this.tagName === 'SELECT') this._syncDefaultValue();
    }
    getBoundingClientRect() { return { ...this._rect }; }
    getContext(kind) {
      if (kind !== '2d') return null;
      if (!this._ctx) {
        const ops = [];
        this._ctx = {
          ops,
          scale: (...a) => ops.push(['scale', ...a]),
          fillRect: (...a) => ops.push(['fillRect', ...a]),
          strokeRect: (...a) => ops.push(['strokeRect', ...a]),
          fillText: (...a) => ops.push(['fillText', ...a]),
          clearRect: (...a) => ops.push(['clearRect', ...a]),
        };
      }
      return this._ctx;
    }
    addEventListener(type, fn) {
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      event.target ??= this;
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      event.stopPropagation ??= () => {};
      const prop = this['on' + event.type];
      if (typeof prop === 'function') prop(event);
      for (const fn of [...(this._listeners.get(event.type) ?? [])]) fn(event);
      return !event.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      if (this.tagName === 'A') {
        downloaded.push({ href: this.href, download: this.download });
      }
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() { this.ownerDocument.activeElement = this; }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  class FakeOption extends FakeNode {
    constructor(text = '', value = '') {
      super('OPTION', doc);
      this.textContent = String(text);
      this._value = String(value);
    }
  }

  const doc = {
    hidden: false,
    activeElement: null,
    head: null,
    body: null,
    createElement(tag) { return new FakeNode(tag, doc); },
    createDocumentFragment() { return new FakeNode('#fragment', doc, 11); },
    createTextNode(text) {
      const node = new FakeNode('#text', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    querySelector() { return null; },
  };
  doc.head = new FakeNode('HEAD', doc);
  doc.body = new FakeNode('BODY', doc);

  return { doc, downloaded, FakeOption };
}

function installGlobals(t, env, themeVars = {}) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    ResizeObserver: globalThis.ResizeObserver,
    getComputedStyle: globalThis.getComputedStyle,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  const createdUrls = [];
  const revokedUrls = [];

  globalThis.document = env.doc;
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.Option = env.FakeOption;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: name => themeVars[name] ?? '',
  });
  URL.createObjectURL = blob => {
    const url = `blob:test/${createdUrls.length + 1}`;
    createdUrls.push({ url, blob });
    return url;
  };
  URL.revokeObjectURL = url => {
    revokedUrls.push(url);
  };

  t.after(() => {
    globalThis.document = saved.document;
    globalThis.window = saved.window;
    globalThis.Option = saved.Option;
    globalThis.ResizeObserver = saved.ResizeObserver;
    globalThis.getComputedStyle = saved.getComputedStyle;
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  });

  return { createdUrls, revokedUrls };
}

const flush = () => new Promise(r => setImmediate(r));

test('order-history: disabled reasons, empty guidance, Home/End keyboard nav, light theme tokens, and CSV export', async t => {
  const env = createFakeDom({ canvasWidth: 480, canvasHeight: 220 });
  const urls = installGlobals(t, env, {
    '--canvas': '#ffffff',
    '--border': '#e0e3eb',
    '--line': '#e6e9f0',
    '--text': '#131722',
    '--muted': '#5d606b',
    '--accent': '#2962ff',
    '--ok': '#089981',
    '--bad': '#f23645',
    '--accent-soft': 'rgba(41, 98, 255, 0.12)',
  });

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  let currentWidget = null;
  let mode = 'empty';

  const origGetOrderHistory = deskClient.getOrderHistory;
  deskClient.getOrderHistory = async params => {
    if (params.minute != null) {
      return {
        levels: [
          { price: 70100, sell: 5, buy: 12, unknown: 1 },
          { price: 70000, sell: 8, buy: 3, unknown: 0 },
        ],
      };
    }
    if (mode === 'empty') {
      return {
        enabled: false,
        from: fromSec,
        to: nowMin,
        instruments: [{ market: 'kr', symbol: '005930' }],
        books: [],
        bars: [],
      };
    }
    return {
      enabled: true,
      from: fromSec,
      to: nowMin,
      instruments: [{ market: 'kr', symbol: '005930' }],
      books: [{ time: fromSec + 60, bids: [[70000, 10]], asks: [[70100, 8]] }],
      bars: [
        { time: fromSec + 60, buy: 10, sell: 4, unknown: 0 },
        { time: nowMin - 60, buy: 12, sell: 13, unknown: 1 },
      ],
    };
  };
  t.after(() => {
    deskClient.getOrderHistory = origGetOrderHistory;
  });

  const container = env.doc.createElement('section');
  env.doc.body.append(container);
  const ctrl = mountOrderHistory(() => currentWidget, container);

  const recordBtn = container.querySelector('[data-record]');
  const exportBtn = container.querySelector('[data-export]');
  const statusEl = container.querySelector('[data-status]');
  const summaryEl = container.querySelector('[data-summary]');
  const canvas = container.querySelector('canvas');
  const details = container.querySelector('details');

  // 1) Missing symbol shows disabled reason and guidance
  assert.equal(recordBtn.disabled, true);
  assert.ok(recordBtn.title.length > 0);
  assert.equal(exportBtn.disabled, true);
  assert.ok(exportBtn.title.length > 0);

  ctrl.setActive(true);
  await flush();
  assert.match(statusEl.textContent, /선택된 종목이 없습니다/);
  assert.match(recordBtn.title, /종목/);

  // 2) Switch to kr/005930 with empty data: export disabled with reason, canvas shows helper hint
  currentWidget = { exchange: () => 'kr', symbol: () => '005930' };
  ctrl.refresh();
  await flush();

  assert.equal(recordBtn.disabled, false);
  assert.equal(exportBtn.disabled, true);
  assert.match(exportBtn.title, /내보낼 체결 이력 데이터가 없습니다/);
  const emptyOps = canvas.getContext('2d').ops;
  assert.ok(emptyOps.some(op => op[0] === 'fillText' && op[1].includes('기록 켜기')));

  // 3) Invalid end timestamp reports clear error
  const endInput = container.querySelector('[data-end]');
  endInput.value = 'invalid-date';
  container.querySelector('form').dispatchEvent({ type: 'submit', target: container.querySelector('form') });
  assert.match(statusEl.textContent, /종료 시각을 올바르게 입력/);

  // 4) With data: Home/End keyboard nav and CSV export work cleanly
  mode = 'data';
  container.querySelector('[data-latest]').click();
  await flush();

  assert.equal(exportBtn.disabled, false);
  assert.match(summaryEl.textContent, /매수 12/);

  canvas.dispatchEvent({ type: 'keydown', key: 'Home', target: canvas });
  await flush();
  assert.match(summaryEl.textContent, /기록된 체결 없음/);

  canvas.dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: canvas });
  await flush();
  assert.match(summaryEl.textContent, /매수 10/);

  canvas.dispatchEvent({ type: 'keydown', key: 'End', target: canvas });
  await flush();

  // Open details so footprint levels are included in CSV export
  details.open = true;
  details.dispatchEvent({ type: 'toggle', target: details });
  await flush();

  exportBtn.click();
  assert.equal(urls.createdUrls.length, 1);
  assert.equal(env.downloaded.length, 1);
  assert.equal(env.downloaded[0].download, 'order-history-kr-005930.csv');
  const csvBytes = new Uint8Array(await urls.createdUrls[0].blob.arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = await urls.createdUrls[0].blob.text();
  assert.ok(csvText.includes('분별 요약'));
  assert.ok(csvText.includes('풋프린트'));
  assert.ok(csvText.includes('70100,5,12,1,7'));
  assert.match(statusEl.textContent, /CSV 파일로 내보냈습니다/);

  // destroy() revokes pending export object URL
  ctrl.destroy();
  assert.equal(urls.revokedUrls.length, 1);
});

test('order-history.css maintains 28px controls, light-theme contrast tokens, focus rings, and LF hygiene', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'src/order-history.css'), 'utf8');
  assert.equal(css.includes('\r\n'), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/.test(css), false);
  assert.ok(css.includes('height: 28px;'));
  assert.ok(css.includes('button:disabled'));
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('--ui-ok-text'));
  assert.ok(css.includes('--ui-warn-text'));
  assert.ok(css.includes('--ui-bad-text'));
  assert.ok(css.includes('white-space: nowrap;'));
});

test('journal: Esc close restores focus, validation marks aria-invalid, 1% confidence maps to 0.01, and CSV export works', async t => {
  const env = createFakeDom();
  const urls = installGlobals(t, env);

  const entries = [
    {
      symbol: 'BTCUSDT',
      view: '진입 후보',
      side: 'long',
      reasons: ['거래량 증가', '지지선 확인'],
      invalidation: '90000 이탈',
      confidence: 0.75,
      data_quality: 'realtime',
      t: '2026-12-06T01:00:00.000Z',
    },
  ];
  const appended = [];

  const container = env.doc.createElement('section');
  env.doc.body.append(container);

  const ctrl = mountJournal(container, {
    callApp: async (action, params) => {
      if (action === 'journal.read') return { entries };
      if (action === 'journal.append') {
        appended.push(params);
        entries.push({ ...params, t: '2026-12-06T02:00:00.000Z' });
        return entries.at(-1);
      }
      throw new Error('unexpected action');
    },
  });

  const exportBtn = container.querySelector('.journal-export');
  const toggleBtn = container.querySelector('.journal-compose-toggle');
  const form = container.querySelector('.journal-compose');
  const symbolInput = container.querySelector('[data-journal-input="symbol"]');
  const reasonsInput = container.querySelector('[data-journal-input="reasons"]');
  const confInput = container.querySelector('[data-journal-input="confidence"]');
  const statusEl = container.querySelector('.journal-status');

  assert.equal(exportBtn.disabled, true);
  assert.match(exportBtn.title, /내보낼 저널 기록이 없습니다/);

  await ctrl.refresh();
  assert.equal(exportBtn.disabled, false);

  // Open compose form and test Esc close restoring focus to toggle button
  toggleBtn.click();
  assert.equal(form.hidden, false);
  assert.equal(env.doc.activeElement, symbolInput);

  form.dispatchEvent({ type: 'keydown', key: 'Escape', target: symbolInput });
  assert.equal(form.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(env.doc.activeElement, toggleBtn);

  // Open again and verify validation marks aria-invalid and clears on input
  toggleBtn.click();
  symbolInput.value = '';
  form.dispatchEvent({ type: 'submit', target: form });
  assert.equal(symbolInput.getAttribute('aria-invalid'), 'true');
  assert.match(statusEl.textContent, /종목 코드를 입력/);

  symbolInput.value = '005930';
  symbolInput.dispatchEvent({ type: 'input', target: symbolInput });
  assert.equal(symbolInput.getAttribute('aria-invalid'), null);

  reasonsInput.value = '돌파 확인';
  confInput.value = '1';
  form.dispatchEvent({ type: 'submit', target: form });
  await flush();

  assert.equal(appended.length, 1);
  assert.equal(appended[0].confidence, 0.01);

  // CSV export includes both entries with Korean labels
  exportBtn.click();
  assert.equal(urls.createdUrls.length, 1);
  assert.equal(env.downloaded.length, 1);
  assert.match(env.downloaded[0].download, /^trading-journal-\d{4}-\d{2}-\d{2}\.csv$/);
  const csvBytes = new Uint8Array(await urls.createdUrls[0].blob.arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = await urls.createdUrls[0].blob.text();
  assert.ok(csv.includes('BTCUSDT'));
  assert.ok(csv.includes('롱 (매수)'));
  assert.ok(csv.includes('거래량 증가 / 지지선 확인'));
  assert.ok(csv.includes('005930'));
  assert.match(statusEl.textContent, /2건의 저널을 CSV 파일로 내보냈습니다/);

  ctrl.destroy();
  assert.equal(urls.revokedUrls.length, 1);
});

test('journal: missing callApp disables action controls with clear reasons and CSS uses light-theme safe tokens', t => {
  const src = fs.readFileSync(path.join(repoRoot, 'src/journal.js'), 'utf8');
  assert.equal(src.includes('\r\n'), false);
  assert.ok(src.includes('color:var(--ui-warn-text,#f7bf69)'));
  assert.ok(src.includes('.journal-compose-toggle[aria-expanded="true"]'));

  const env = createFakeDom();
  installGlobals(t, env);
  const container = env.doc.createElement('section');
  const ctrl = mountJournal(container, {});

  assert.equal(container.querySelector('.journal-compose-toggle').disabled, true);
  assert.equal(container.querySelector('.journal-refresh').disabled, true);
  assert.equal(container.querySelector('.journal-date').disabled, true);
  assert.equal(container.querySelector('.journal-export').disabled, true);
  assert.match(container.querySelector('.journal-compose-toggle').title, /연결/);

  ctrl.destroy();
});
