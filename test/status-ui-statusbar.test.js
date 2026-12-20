import test from 'node:test';
import assert from 'node:assert/strict';
import { Keymap } from 'openalgo-charts/widget';
import {
  createShortcutsModal,
  createStatusBar,
  formatQualityBadge,
  renderQualityBadge,
} from '../src/status-ui.js';

function createFakeDom() {
  const docListeners = new Map();

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }

    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }

    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }

    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
    }

    toggle(token, force) {
      if (!token) return false;
      if (force === true) {
        this._set.add(token);
        return true;
      }
      if (force === false) {
        this._set.delete(token);
        return false;
      }
      if (this._set.has(token)) {
        this._set.delete(token);
        return false;
      }
      this._set.add(token);
      return true;
    }

    contains(token) {
      return this._set.has(token);
    }

    toString() {
      return [...this._set].join(' ');
    }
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
      this.tabIndex = 0;
      this.disabled = false;
      this.type = '';
      this.id = '';
      this.title = '';
      this._text = '';
      this._innerHtml = '';
      this._innerHtmlWrites = 0;
      this._listeners = new Map();
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) {
          return true;
        }
        cur = cur.parentNode;
      }
      return false;
    }

    get className() {
      return this.classList.toString();
    }

    set className(val) {
      this.classList._syncFromString(val);
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }

    set textContent(val) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
      this._text = String(val ?? '');
    }

    get innerHTML() {
      return this._innerHtml;
    }

    set innerHTML(val) {
      this._innerHtml = String(val ?? '');
      this._innerHtmlWrites += 1;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'title') this.title = '';
    }

    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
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

    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
        key: event.key,
        shiftKey: Boolean(event.shiftKey),
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopPropagationCalled = true;
        },
        ...event,
      };
      if (!evt.target) evt.target = this;

      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const handlers = node._listeners.get(evt.type);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(evt);
          }
        }
        if (evt.stopPropagationCalled) break;
        node = node.parentNode;
      }
      return evt;
    }

    matches(selector) {
      const matchesPart = (el, part) => {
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
          } else {
            return false;
          }
        }
        return true;
      };

      return selector.split(',').some(sel => {
        const parts = sel.trim().split(/\s+/);
        let current = this;
        for (let i = parts.length - 1; i >= 0; i--) {
          if (!current) return false;
          if (i === parts.length - 1) {
            if (!matchesPart(current, parts[i])) return false;
            current = current.parentNode;
          } else {
            while (current && !matchesPart(current, parts[i])) {
              current = current.parentNode;
            }
            if (!current) return false;
            current = current.parentNode;
          }
        }
        return true;
      });
    }

    querySelectorAll(selector) {
      const result = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.matches(selector)) {
            result.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return result;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const node = new FakeNode('#text', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    getElementById() {
      return null;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!docListeners.has(key)) docListeners.set(key, new Set());
      docListeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      docListeners.get(key)?.delete(fn);
    },
    listenerCount(type) {
      const bubble = docListeners.get(`${type}:false`)?.size ?? 0;
      const capture = docListeners.get(`${type}:true`)?.size ?? 0;
      return bubble + capture;
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  return doc;
}

function installFakeIntervals(t) {
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const created = [];
  const cleared = [];

  globalThis.setInterval = (fn, ms) => {
    const handle = { id: created.length + 1, fn, ms };
    created.push(handle);
    return handle;
  };
  globalThis.clearInterval = handle => {
    cleared.push(handle);
  };

  t.after(() => {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  return { created, cleared };
}

test('createStatusBar: engine ready, restarting, connecting, crashed, error, and unknown states', t => {
  const doc = createFakeDom();
  const engineEl = doc.createElement('span');
  const bar = createStatusBar({ engineEl });
  t.after(() => bar.destroy());

  const expected = [
    ['ready', '● 엔진 정상', 'dot-ok', 'ready'],
    ['restarting', '◐ 엔진 재시작 중', 'dot-warn', 'restarting'],
    ['connecting', '◐ 엔진 연결 중', 'dot-warn', 'connecting'],
    ['crashed', '○ 엔진 오류', 'dot-off', 'crashed'],
    ['error', '○ 엔진 오류', 'dot-off', 'error'],
    ['unknown-state', '○ 엔진 오류', 'dot-off', 'unknown-state'],
    ['__proto__', '○ 엔진 오류', 'dot-off', '__proto__'],
  ];

  for (const [state, text, dotClass, datasetState] of expected) {
    bar.setEngineState(state);
    assert.equal(engineEl.textContent, text);
    assert.equal(engineEl.dataset.state, datasetState);
    assert.equal(engineEl.classList.contains(dotClass), true);
    const activeDots = ['dot-ok', 'dot-warn', 'dot-off'].filter(cls =>
      engineEl.classList.contains(cls),
    );
    assert.deepEqual(activeDots, [dotClass]);
  }
});

test('createStatusBar: venue status pills (Binance/Upbit, KRX, US) and symbol/feed/quality updates', t => {
  const doc = createFakeDom();
  const venuesEl = doc.createElement('div');
  const bar = createStatusBar({ venuesEl });
  t.after(() => bar.destroy());

  // 1. Crypto (Binance) active, KRX delayed/sample, US depth unavailable
  bar.setVenueSummary({
    market: 'crypto',
    access: { kr: false, usDepth: false },
    depthQuality: { mode: 'unavailable' },
    quoteSource: 'binance',
  });
  assert.equal(venuesEl.children.length, 3);
  assert.deepEqual(
    venuesEl.children.map(el => ({
      text: el.textContent,
      ok: el.classList.contains('dot-ok'),
      warn: el.classList.contains('dot-warn'),
      off: el.classList.contains('dot-off'),
      active: el.classList.contains('is-active'),
    })),
    [
      { text: '● Binance', ok: true, warn: false, off: false, active: true },
      { text: '◐ 국장 지연 · 표본', ok: false, warn: true, off: false, active: false },
      { text: '○ 미장 호가 없음', ok: false, warn: false, off: true, active: false },
    ],
  );

  // 2. Symbol switch to Upbit quote source -> updates crypto pill to Upbit
  bar.setVenueSummary({
    market: 'upbit',
    access: { kr: false, usDepth: false },
    depthQuality: { mode: 'unavailable' },
    quoteSource: 'upbit-ws',
  });
  assert.equal(venuesEl.children[0].textContent, '● Upbit');
  assert.equal(venuesEl.children[0].classList.contains('is-active'), true);

  // 3. Symbol switch to KRX with KR realtime access -> retains last crypto venue (Upbit)
  bar.setVenueSummary({
    market: 'kr',
    access: { kr: true, usDepth: false },
    depthQuality: { mode: 'unavailable' },
  });
  assert.equal(venuesEl.children.length, 3);
  assert.equal(venuesEl.children[0].textContent, '● Upbit');
  assert.equal(venuesEl.children[0].classList.contains('is-active'), false);
  assert.equal(venuesEl.children[1].textContent, '● 국장 실시간');
  assert.equal(venuesEl.children[1].classList.contains('dot-ok'), true);
  assert.equal(venuesEl.children[1].classList.contains('is-active'), true);
  assert.equal(venuesEl.children[2].textContent, '○ 미장 호가 없음');
  assert.equal(venuesEl.children[2].classList.contains('dot-off'), true);

  // 4. Symbol switch to US with stale depth quality & no usDepth access
  bar.setVenueSummary({
    market: 'us',
    access: { kr: true, usDepth: false },
    depthQuality: { mode: 'realtime', stale: true },
    quoteSource: 'binance-spot',
  });
  assert.equal(venuesEl.children[0].textContent, '● Binance');
  assert.equal(venuesEl.children[1].textContent, '● 국장 실시간');
  assert.equal(venuesEl.children[2].textContent, '○ 미장 호가 없음');
  assert.equal(venuesEl.children[2].classList.contains('dot-off'), true);
  assert.equal(venuesEl.children[2].classList.contains('is-active'), true);

  // 5. US depth feed becomes active -> US pill switches to dot-ok
  bar.setVenueSummary({
    market: 'us',
    access: { kr: true, usDepth: true },
    depthQuality: { mode: 'realtime' },
  });
  assert.equal(venuesEl.children[2].textContent, '● 미장 호가');
  assert.equal(venuesEl.children[2].classList.contains('dot-ok'), true);
  assert.equal(venuesEl.children[2].classList.contains('is-active'), true);
});

test('createStatusBar: KST clock initialization, periodic updates, and destroy() timer cleanup', t => {
  const doc = createFakeDom();
  const engineEl = doc.createElement('span');
  const venuesEl = doc.createElement('div');
  const clockEl = doc.createElement('span');

  const intervals = installFakeIntervals(t);
  const origDateNow = Date.now;
  let fakeNow = 1700000000000; // 2023-11-15 07:13:20 KST
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = origDateNow;
  });

  const bar = createStatusBar({ engineEl, venuesEl, clockEl });

  // Initial clock tick renders immediately and registers 1000ms interval
  assert.equal(clockEl.textContent, '07:13:20 KST');
  assert.equal(intervals.created.length, 1);
  assert.equal(intervals.created[0].ms, 1000);

  // Interval callback updates KST clock when Date.now advances
  fakeNow = 1700000005000; // +5s -> 07:13:25 KST
  intervals.created[0].fn();
  assert.equal(clockEl.textContent, '07:13:25 KST');

  // destroy() clears interval once and ignores subsequent updates
  bar.setEngineState('ready');
  bar.setVenueSummary({ market: 'kr', access: { kr: true, usDepth: false } });
  bar.destroy();
  assert.deepEqual(intervals.cleared, [intervals.created[0]]);

  // Idempotent second destroy() does not call clearInterval again
  bar.destroy();
  assert.equal(intervals.cleared.length, 1);

  // Post-destroy mutations and stale interval callbacks are no-ops
  fakeNow = 1700000060000;
  intervals.created[0].fn();
  bar.setEngineState('crashed');
  bar.setVenueSummary({ market: 'us', access: { kr: false, usDepth: true } });
  assert.equal(clockEl.textContent, '07:13:25 KST');
  assert.equal(engineEl.textContent, '● 엔진 정상');
  assert.equal(venuesEl.children[1].textContent, '● 국장 실시간');

  // Without clockEl, no timer is allocated
  const headless = createStatusBar({ engineEl });
  assert.equal(intervals.created.length, 1);
  headless.destroy();
  assert.equal(intervals.cleared.length, 1);
});

test('formatQualityBadge & renderQualityBadge: all 5 quality modes, stale flag, tooltips, and XSS-safe textContent', () => {
  const doc = createFakeDom();

  // 1. realtime
  const rt = formatQualityBadge({ mode: 'realtime' }, 'kr');
  assert.deepEqual(rt.items, [{ label: '실시간', tone: 'realtime' }]);
  assert.equal(rt.title, '국장 · 실시간');

  // 2. delayed
  const dl = formatQualityBadge({ mode: 'delayed', sourceTime: 1700000000 }, 'us');
  assert.deepEqual(dl.items, [{ label: '지연', tone: 'delayed' }]);
  assert.equal(dl.title, '미장 · 지연 · 기준 07:13:20 KST');

  // 3. sample
  const sp = formatQualityBadge({ mode: 'sample', sourceTime: 1700000005000 }, 'binance');
  assert.deepEqual(sp.items, [{ label: '표본', tone: 'sample' }]);
  assert.equal(sp.title, 'Binance · 표본 · 기준 07:13:25 KST');

  // 4. inferred / sideInferred (paired with primary mode)
  const infRt = formatQualityBadge({ mode: 'realtime', sideInferred: true }, 'spot');
  assert.deepEqual(infRt.items, [
    { label: '실시간', tone: 'realtime' },
    { label: '방향 추정', tone: 'delayed' },
  ]);
  assert.equal(infRt.title, '코인 현물 · 실시간 · 방향 추정');

  const infDl = formatQualityBadge({ mode: 'delayed', sideInferred: true }, 'crypto');
  assert.deepEqual(infDl.items, [
    { label: '지연', tone: 'delayed' },
    { label: '방향 추정', tone: 'delayed' },
  ]);
  assert.equal(infDl.title, '코인 · 지연 · 방향 추정');

  // 5. unavailable / none
  assert.deepEqual(formatQualityBadge({ mode: 'unavailable' }, 'us').items, [
    { label: '호가 없음', tone: 'unavailable' },
  ]);
  assert.deepEqual(formatQualityBadge(null, 'us').items, [
    { label: '호가 없음', tone: 'unavailable' },
  ]);
  assert.deepEqual(formatQualityBadge({}, 'kr').items, [
    { label: '호가 없음', tone: 'unavailable' },
  ]);
  assert.deepEqual(
    formatQualityBadge({ mode: 'unavailable', note: '최근 체결 없음' }, 'kr').items,
    [{ label: '없음', tone: 'unavailable' }],
  );
  assert.deepEqual(
    formatQualityBadge({ mode: 'unavailable', note: '분봉 데이터 없음' }, 'kr').items,
    [{ label: '없음', tone: 'unavailable' }],
  );

  // stale: true overrides realtime/delayed/sample and appends stale notice to title
  const staleRt = formatQualityBadge(
    { mode: 'realtime', stale: true, sideInferred: true, note: '재연결 대기' },
    'upbit',
  );
  assert.deepEqual(staleRt.items, [
    { label: '호가 없음', tone: 'unavailable' },
    { label: '방향 추정', tone: 'delayed' },
  ]);
  assert.equal(
    staleRt.title,
    '업비트 · 호가 없음 · 방향 추정 · 오래된 스냅샷 · 재연결 대기',
  );

  const staleSample = formatQualityBadge(
    { mode: 'sample', stale: true, note: '체결 데이터 없음' },
    'kr',
  );
  assert.deepEqual(staleSample.items, [{ label: '없음', tone: 'unavailable' }]);
  assert.equal(staleSample.title, '국장 · 없음 · 오래된 스냅샷 · 체결 데이터 없음');

  // renderQualityBadge: null target does not throw
  assert.equal(renderQualityBadge(null, { mode: 'realtime' }, 'kr').items[0].tone, 'realtime');

  // renderQualityBadge: replaces previous children and prevents XSS via textContent only
  const badgeHost = doc.createElement('div');
  const legacyChild = doc.createElement('span');
  legacyChild.textContent = 'old';
  badgeHost.appendChild(legacyChild);

  const xssPayload = '<img src=x onerror="alert(1)"><script>window.__xss=1</script>';
  const rendered = renderQualityBadge(
    badgeHost,
    { mode: 'delayed', sideInferred: true, stale: true, note: xssPayload },
    xssPayload,
  );

  assert.equal(badgeHost._innerHtmlWrites, 0);
  assert.equal(badgeHost.children.length, 2);
  assert.equal(badgeHost.children[0].className, 'quality-badge q-unavailable');
  assert.equal(badgeHost.children[0].textContent, '호가 없음');
  assert.equal(badgeHost.children[0]._innerHtmlWrites, 0);
  assert.equal(badgeHost.children[1].className, 'quality-badge q-delayed');
  assert.equal(badgeHost.children[1].textContent, '방향 추정');
  assert.equal(badgeHost.children[1]._innerHtmlWrites, 0);
  assert.equal(badgeHost.querySelector('script'), null);
  assert.equal(badgeHost.querySelector('img'), null);
  assert.ok(rendered.title.includes(xssPayload));
  assert.equal(badgeHost.title, rendered.title);
  assert.equal(badgeHost.children[0].title, rendered.title);
});

test('createShortcutsModal: "차트 작도 단축키 보기" shows inline guidance when active widget is missing', t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  let activeWidget = null;
  const modal = createShortcutsModal(host, { getActiveWidget: () => activeWidget });
  t.after(() => modal.destroy());

  modal.open();
  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  const noteEl = host.querySelector('.shortcuts-note');
  assert.equal(chartBtn.textContent, '차트 작도 단축키 보기');
  assert.equal(noteEl.hidden, true);
  assert.equal(noteEl.getAttribute('role'), 'status');

  // 1. Missing widget (null) -> stays open and displays inline guidance
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');

  // Re-opening resets inline guidance
  modal.close();
  modal.open();
  assert.equal(noteEl.hidden, true);
  assert.equal(noteEl.textContent, '');

  // 2. Widget present but without .context -> still shows inline guidance
  activeWidget = { id: 'pane-0' };
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');

  // 3. Omitted getActiveWidget option -> safe inline guidance
  const bareHost = doc.createElement('div');
  doc.body.appendChild(bareHost);
  const bareModal = createShortcutsModal(bareHost);
  t.after(() => bareModal.destroy());
  bareModal.open();
  bareHost.querySelector('.shortcuts-chart-btn').dispatchEvent({ type: 'click' });
  assert.equal(bareModal.isOpen(), true);
  assert.equal(bareHost.querySelector('.shortcuts-note').hidden, false);
  assert.equal(
    bareHost.querySelector('.shortcuts-note').textContent,
    '활성 차트 위젯이 없습니다.',
  );
});

test('createShortcutsModal: "차트 작도 단축키 보기" calls openShortcutsPanel(activeWidget.context) and cleans up closer', async t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  const triggerBtn = doc.createElement('button');
  doc.body.append(triggerBtn, host);

  const keymap = new Keymap();
  t.after(() => keymap.destroy());

  const overlayCalls = [];
  let overlayCloseCount = 0;
  const activeWidget = {
    context: {
      document: doc,
      chart: { isDestroyed: false },
      keymap,
      locale: 'ko-KR',
      toast() {},
      openOverlay(dialogEl, opts) {
        overlayCalls.push({ dialogEl, opts });
        return () => {
          overlayCloseCount += 1;
        };
      },
    },
  };

  const modal = createShortcutsModal(host, { getActiveWidget: () => activeWidget });
  t.after(() => modal.destroy());

  triggerBtn.focus();
  modal.open();

  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  const noteEl = host.querySelector('.shortcuts-note');

  // Clicking launches openShortcutsPanel(activeWidget.context), closes modal, and restores focus
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(modal.isOpen(), false);
  assert.equal(noteEl.hidden, true);
  assert.equal(doc.activeElement, triggerBtn);

  // Wait for openShortcutsPanel's async chunk import to mount into activeWidget.context
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(overlayCalls.length, 1);
  assert.equal(overlayCalls[0].dialogEl.classList.contains('oac-keys-dialog'), true);
  assert.equal(overlayCalls[0].opts.placement, 'center');
  assert.equal(overlayCalls[0].opts.dismissOnOutside, true);

  // Re-opening and clicking again closes the previous chart shortcuts panel before opening a new one
  modal.open();
  chartBtn.dispatchEvent({ type: 'click' });
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(overlayCloseCount, 1);
  assert.equal(overlayCalls.length, 2);

  // destroy() closes any still-open chart shortcuts panel
  modal.destroy();
  assert.equal(overlayCloseCount, 2);

  // Error resilience when openShortcutsPanel throws synchronously on invalid non-object context
  const errHost = doc.createElement('div');
  doc.body.appendChild(errHost);
  const errModal = createShortcutsModal(errHost, {
    getActiveWidget: () => ({ context: 'invalid-non-object' }),
  });
  t.after(() => errModal.destroy());
  errModal.open();
  assert.doesNotThrow(() => {
    errHost.querySelector('.shortcuts-chart-btn').dispatchEvent({ type: 'click' });
  });
  assert.equal(errModal.isOpen(), false);
});
