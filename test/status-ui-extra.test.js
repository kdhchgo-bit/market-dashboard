import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStatusBar,
  createToaster,
  formatQualityBadge,
  renderQualityBadge,
} from '../src/status-ui.js';

function createStubDom() {
  class Node {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this._cls = new Set();
      this._text = '';
      this.title = '';
      this.classList = {
        add: (...t) => t.forEach(x => this._cls.add(x)),
        remove: (...t) => t.forEach(x => this._cls.delete(x)),
        contains: x => this._cls.has(x),
      };
    }
    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get firstChild() { return this.children[0] ?? null; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) {
      this.children.forEach(c => { c.parentNode = null; });
      this.children = [];
      this._text = String(v ?? '');
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'title') this.title = '';
    }
    appendChild(n) {
      if (n.parentNode) n.parentNode.removeChild(n);
      n.parentNode = this;
      this.children.push(n);
      return n;
    }
    removeChild(n) {
      const i = this.children.indexOf(n);
      if (i >= 0) {
        this.children.splice(i, 1);
        n.parentNode = null;
      }
      return n;
    }
  }
  const doc = { createElement: tag => new Node(tag, doc) };
  doc.body = doc.createElement('body');
  return doc;
}

function installFakeTimers(t) {
  const orig = {
    st: globalThis.setTimeout,
    ct: globalThis.clearTimeout,
    si: globalThis.setInterval,
    ci: globalThis.clearInterval,
  };
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    timeouts.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = id => { timeouts.delete(id); };
  globalThis.setInterval = (fn, ms = 0) => {
    const id = nextId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  globalThis.clearInterval = id => { intervals.delete(id); };
  t.after(() => {
    globalThis.setTimeout = orig.st;
    globalThis.clearTimeout = orig.ct;
    globalThis.setInterval = orig.si;
    globalThis.clearInterval = orig.ci;
  });
  return {
    timeouts,
    intervals,
    fireTimeouts() {
      for (const [id, e] of [...timeouts]) {
        if (timeouts.delete(id)) e.fn();
      }
    },
  };
}

function withGlobalDocument(t, doc) {
  const prev = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  });
}

// ---------- toast (fallback path, createToaster(null)) ----------

test('fallback toast: 5 max evicts oldest and clears the evicted timer; dismissed toast does not free a slot twice', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  const timers = installFakeTimers(t);
  const toaster = createToaster(null);
  t.after(() => toaster.destroy());
  const stack = doc.body.children[0];

  const handles = [];
  for (let i = 1; i <= 5; i++) handles.push(toaster.toast(`m${i}`, 'info'));
  assert.equal(timers.timeouts.size, 5);

  handles.push(toaster.toast('m6', 'info'));
  assert.equal(stack.children.length, 5);
  assert.equal(handles[0].node.parentNode, null);
  // oldest timer cancelled, new one scheduled: still 5 pending
  assert.equal(timers.timeouts.size, 5);

  // dismissing an evicted toast again is a harmless no-op
  handles[0].dismiss();
  assert.equal(stack.children.length, 5);

  // manual dismiss frees a slot, so next toast does not evict anything
  handles[1].dismiss();
  assert.equal(stack.children.length, 4);
  toaster.toast('m7', 'info');
  assert.deepEqual(stack.children.map(n => n.textContent), ['m3', 'm4', 'm5', 'm6', 'm7']);
});

test('fallback toast: identical messages are not deduplicated and each has its own timer', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  const timers = installFakeTimers(t);
  const toaster = createToaster(null);
  t.after(() => toaster.destroy());
  const stack = doc.body.children[0];

  const a = toaster.toast('same', 'info');
  const b = toaster.toast('same', 'info');
  assert.notEqual(a.node, b.node);
  assert.equal(stack.children.length, 2);
  assert.equal(timers.timeouts.size, 2);
  a.dismiss();
  assert.equal(stack.children.length, 1);
  assert.equal(b.node.parentNode, stack);
  assert.equal(timers.timeouts.size, 1);
});

test('fallback toast: duration option handling (ms 0 / negative / non-number / custom) and per-kind defaults', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  const timers = installFakeTimers(t);
  const toaster = createToaster(null);
  t.after(() => toaster.destroy());

  toaster.toast('a', 'success');
  toaster.toast('c', 'info', { ms: 0 });
  toaster.toast('d', 'info', { ms: -5 });
  toaster.toast('e', 'info', { ms: '100' }); // non-number -> default
  const f = toaster.toast('f', 'info', { ms: 42 });

  assert.deepEqual([...timers.timeouts.values()].map(e => e.ms), [3000, 3500, 42]);
  timers.fireTimeouts();
  assert.equal(f.node.parentNode, null);
  // sticky toasts (ms<=0) survive the auto-dismiss pass
  const remaining = doc.body.children[0].children.map(n => n.textContent);
  assert.deepEqual(remaining, ['c', 'd']);
});

test('fallback toast: invalid messages/kinds are coerced safely', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  installFakeTimers(t);
  const logs = [];
  const toaster = createToaster(null, { onLog: e => logs.push(e) });
  t.after(() => toaster.destroy());

  const n1 = toaster.toast(undefined, 'bogus');
  const n2 = toaster.toast(null);
  const n3 = toaster.toast({ a: 1 }, 42);
  const n4 = toaster.toast(0, 'warn');

  assert.equal(n1.node.textContent, '');
  assert.equal(n1.node.className, 'desk-toast toast-info');
  assert.equal(n2.node.textContent, '');
  assert.equal(n3.node.textContent, '[object Object]');
  assert.equal(n4.node.textContent, '0');
  assert.equal(n4.node.className, 'desk-toast toast-info');
  assert.deepEqual(logs.map(l => l.level), ['info', 'info', 'info', 'info']);
});

test('createToaster: non-function onLog; error kind logs as error', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  installFakeTimers(t);

  const plain = createToaster(null, { onLog: 'nope' });
  t.after(() => plain.destroy());
  assert.doesNotThrow(() => plain.toast('x', 'error'));

  const seen = [];
  const logged = createToaster(null, { onLog: e => seen.push(e) });
  t.after(() => logged.destroy());
  const before = Date.now();
  logged.toast('boom', 'error');
  assert.equal(seen[0].level, 'error');
  assert.equal(seen[0].scope, 'ui');
  assert.ok(seen[0].at >= before);
});

test('createToaster: clear() dismisses all and cancels timers; destroy() removes owned stack, is idempotent, and still logs after destroy', t => {
  const doc = createStubDom();
  withGlobalDocument(t, doc);
  const timers = installFakeTimers(t);
  const logs = [];
  const toaster = createToaster(null, { onLog: e => logs.push(e) });
  const stack = doc.body.children[0];

  toaster.toast('a', 'info');
  toaster.toast('b', 'success');
  toaster.toast('c', 'error');
  assert.equal(timers.timeouts.size, 3);
  toaster.clear();
  assert.equal(stack.children.length, 0);
  assert.equal(timers.timeouts.size, 0);

  toaster.toast('d', 'info');
  toaster.destroy();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(doc.body.children.length, 0);
  assert.doesNotThrow(() => toaster.destroy());
  assert.doesNotThrow(() => toaster.clear());

  const h = toaster.toast('late', 'info');
  assert.equal(h.node, null);
  assert.doesNotThrow(() => h.dismiss());
  assert.equal(doc.body.children.length, 0);
  assert.equal(timers.timeouts.size, 0);
  // observed behaviour: log callback still fires after destroy
  assert.equal(logs.at(-1).message, 'late');
});

test('fallback toast: host passed in is not removed on destroy; no document/body yields null-node handles', t => {
  const doc = createStubDom();
  const host = doc.createElement('div'); // stub node: mountToasts may or may not attach
  doc.body.appendChild(host);
  installFakeTimers(t);
  const toaster = createToaster(host);
  toaster.toast('x', 'info');
  toaster.destroy();
  assert.equal(host.parentNode, doc.body);

  // no global document, no host
  const prev = globalThis.document;
  delete globalThis.document;
  t.after(() => { if (prev !== undefined) globalThis.document = prev; });
  const bare = createToaster(null);
  const h = bare.toast('nowhere', 'error');
  assert.equal(h.node, null);
  assert.doesNotThrow(() => h.dismiss());
  assert.doesNotThrow(() => bare.clear());
  assert.doesNotThrow(() => bare.destroy());
});

// ---------- quality badge ----------

test('formatQualityBadge: state transitions realtime -> delayed -> stale -> unavailable -> sample', () => {
  const seq = [
    [{ mode: 'realtime' }, 'realtime', '실시간'],
    [{ mode: 'delayed' }, 'delayed', '지연'],
    [{ mode: 'realtime', stale: true }, 'unavailable', '호가 없음'],
    [{ mode: 'unavailable' }, 'unavailable', '호가 없음'],
    [{ mode: 'sample' }, 'sample', '표본'],
  ];
  for (const [q, tone, label] of seq) {
    const r = formatQualityBadge(q);
    assert.equal(r.items[0].tone, tone);
    assert.equal(r.items[0].label, label);
  }
});

test('formatQualityBadge: invalid inputs (null, string, array, unknown mode) degrade to unavailable', () => {
  for (const bad of [undefined, null, 'realtime', 42, [], {}, { mode: 'REALTIME' }, { mode: 7 }]) {
    const r = formatQualityBadge(bad);
    assert.equal(r.items.length, 1, JSON.stringify(bad));
    assert.equal(r.items[0].tone, 'unavailable');
    assert.equal(r.title, '호가 없음');
  }
});

test('formatQualityBadge: stale only when === true; sideInferred only when === true', () => {
  assert.equal(formatQualityBadge({ mode: 'realtime', stale: 'true' }).items[0].tone, 'realtime');
  assert.equal(formatQualityBadge({ mode: 'realtime', stale: 1 }).items[0].tone, 'realtime');
  assert.equal(formatQualityBadge({ mode: 'realtime', sideInferred: 'yes' }).items.length, 1);
  const r = formatQualityBadge({ mode: 'realtime', sideInferred: true });
  assert.deepEqual(r.items.map(i => i.label), ['실시간', '방향 추정']);
  assert.equal(r.title, '실시간 · 방향 추정');
});

test('formatQualityBadge: note regex picks "없음" label only for 봉/체결 ... 없음 notes', () => {
  assert.equal(formatQualityBadge({ mode: 'unavailable', note: '체결 데이터 없음' }).items[0].label, '없음');
  assert.equal(formatQualityBadge({ mode: 'unavailable', note: '봉 없음' }).items[0].label, '없음');
  assert.equal(formatQualityBadge({ mode: 'unavailable', note: '없음 봉' }).items[0].label, '호가 없음');
  assert.equal(formatQualityBadge({ mode: 'unavailable', note: '호가 없음' }).items[0].label, '호가 없음');
  // note is ignored for the label when the mode is healthy
  assert.equal(formatQualityBadge({ mode: 'realtime', note: '봉 없음' }).items[0].label, '실시간');
  // non-string note ignored; whitespace-only note trimmed away
  assert.equal(formatQualityBadge({ mode: 'delayed', note: 123 }).title, '지연');
  assert.equal(formatQualityBadge({ mode: 'delayed', note: '   ' }).title, '지연');
});

test('formatQualityBadge: sourceTime validation (seconds vs ms, 0, negative, NaN, string) and market label fallback', () => {
  const sec = formatQualityBadge({ mode: 'realtime', sourceTime: 1700000000 }).title;
  const ms = formatQualityBadge({ mode: 'realtime', sourceTime: 1700000000000 }).title;
  assert.match(sec, /기준 .+ KST/);
  assert.equal(sec, ms);
  for (const bad of [0, -1, NaN, Infinity, '1700000000']) {
    assert.doesNotMatch(formatQualityBadge({ mode: 'realtime', sourceTime: bad }).title, /기준/, String(bad));
  }
  assert.equal(formatQualityBadge({ mode: 'sample' }, 'kr').title, '국장 · 표본');
  assert.equal(formatQualityBadge({ mode: 'sample' }, 'xyz').title, 'xyz · 표본');
  assert.equal(formatQualityBadge({ mode: 'sample' }, '').title, '표본');
  assert.equal(formatQualityBadge({ mode: 'sample' }, 0).title, '표본');
  // prototype keys must not resolve as labels
  assert.equal(formatQualityBadge({ mode: 'sample' }, 'constructor').title.startsWith('constructor'), false);
});

test('renderQualityBadge: re-render replaces badges (transition), clears stale title, handles null element / no document', () => {
  const doc = createStubDom();
  const el = doc.createElement('div');
  renderQualityBadge(el, { mode: 'realtime', sideInferred: true }, 'us');
  assert.equal(el.children.length, 2);
  assert.equal(el.children[0].className, 'quality-badge q-realtime');
  assert.equal(el.children[1].className, 'quality-badge q-delayed');
  assert.equal(el.title, '미장 · 실시간 · 방향 추정');

  renderQualityBadge(el, { mode: 'delayed' });
  assert.equal(el.children.length, 1);
  assert.equal(el.children[0].textContent, '지연');
  assert.equal(el.title, '지연');

  assert.doesNotThrow(() => renderQualityBadge(null, { mode: 'realtime' }));
  assert.equal(renderQualityBadge(null, null).items[0].tone, 'unavailable');

  // element without ownerDocument and no global document: returns formatted, leaves element untouched
  const prev = globalThis.document;
  delete globalThis.document;
  try {
    const orphan = { firstChild: null, removeChild() {}, appendChild() { throw new Error('should not append'); } };
    const r = renderQualityBadge(orphan, { mode: 'sample' });
    assert.equal(r.items[0].tone, 'sample');
  } finally {
    if (prev !== undefined) globalThis.document = prev;
  }
});

// ---------- status bar ----------

function statusBarEls(doc) {
  return {
    engineEl: doc.createElement('span'),
    venuesEl: doc.createElement('div'),
    clockEl: doc.createElement('span'),
  };
}

test('createStatusBar: engine state transitions swap dot classes exclusively; inherited/invalid states fall back to error', t => {
  const doc = createStubDom();
  installFakeTimers(t);
  const els = statusBarEls(doc);
  const bar = createStatusBar(els);
  t.after(() => bar.destroy());

  bar.setEngineState('ready');
  assert.equal(els.engineEl.classList.contains('dot-ok'), true);
  bar.setEngineState('restarting');
  assert.equal(els.engineEl.classList.contains('dot-ok'), false);
  assert.equal(els.engineEl.classList.contains('dot-warn'), true);
  bar.setEngineState('crashed');
  assert.equal(els.engineEl.className, 'dot-off');

  for (const bad of ['toString', '__proto__', 'hasOwnProperty', undefined, null, 5, {}]) {
    bar.setEngineState(bad);
    assert.equal(els.engineEl.textContent, '○ 엔진 오류', String(bad));
    assert.equal(els.engineEl.className, 'dot-off');
  }
  bar.setEngineState(undefined);
  assert.equal(els.engineEl.dataset.state, 'error');
});

test('createStatusBar: venue summary default args, access/depth combos, and Upbit/Binance memory', t => {
  const doc = createStubDom();
  installFakeTimers(t);
  const els = statusBarEls(doc);
  const bar = createStatusBar(els);
  t.after(() => bar.destroy());
  const texts = () => els.venuesEl.children.map(c => c.textContent);

  assert.doesNotThrow(() => bar.setVenueSummary());
  assert.deepEqual(texts(), ['● Binance', '◐ 국장 지연 · 표본', '○ 미장 호가 없음']);
  assert.equal(els.venuesEl.children[0].className.includes('is-active'), true);

  bar.setVenueSummary({ market: 'upbit' });
  assert.equal(texts()[0], '● Upbit');
  // memory: non-crypto markets keep the last crypto venue
  bar.setVenueSummary({ market: 'us', access: { usDepth: true }, depthQuality: { stale: true } });
  assert.deepEqual(texts(), ['● Upbit', '◐ 국장 지연 · 표본', '● 미장 호가']);
  assert.equal(els.venuesEl.children[2].className.includes('is-active'), true);
  assert.equal(els.venuesEl.children[0].className.includes('is-active'), false);
  // quoteSource switches venue even when market is something else
  bar.setVenueSummary({ market: 'kr', quoteSource: 'BINANCE-ws', access: { kr: true } });
  assert.deepEqual(texts().slice(0, 2), ['● Binance', '● 국장 실시간']);
  assert.equal(els.venuesEl.children[1].className.includes('is-active'), true);
  // each call fully replaces chips (no accumulation)
  bar.setVenueSummary({});
  assert.equal(els.venuesEl.children.length, 3);
});

test('createStatusBar: clock interval is created only with clockEl; destroy clears it and freezes all setters', t => {
  const doc = createStubDom();
  const timers = installFakeTimers(t);

  const noClock = createStatusBar({ engineEl: doc.createElement('span') });
  assert.equal(timers.intervals.size, 0);
  noClock.destroy();

  const els = statusBarEls(doc);
  const bar = createStatusBar(els);
  assert.equal(timers.intervals.size, 1);
  assert.equal([...timers.intervals.values()][0].ms, 1000);
  assert.match(els.clockEl.textContent, / KST$/);

  bar.setEngineState('ready');
  bar.setVenueSummary({ market: 'kr' });
  bar.destroy();
  assert.equal(timers.intervals.size, 0);
  assert.doesNotThrow(() => bar.destroy());

  const engineText = els.engineEl.textContent;
  const chips = els.venuesEl.children.length;
  bar.setEngineState('crashed');
  bar.setVenueSummary({ market: 'us' });
  assert.equal(els.engineEl.textContent, engineText);
  assert.equal(els.venuesEl.children.length, chips);

  assert.doesNotThrow(() => createStatusBar().destroy());
  assert.doesNotThrow(() => createStatusBar(undefined).setEngineState('ready'));
});
