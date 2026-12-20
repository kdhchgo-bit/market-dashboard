import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutManager } from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';

// T3-B01 (r6): Alt+T -> tool.trendLine 회귀 증명.
// 실제 openalgo-charts DrawingController 표면을 모사: setTool은 미등록
// 도구명에 throw(런타임과 동일), setSnap 같은 비실존 메서드는 두지 않음.
const KNOWN_TOOLS = new Set([
  'trend-line', 'ray', 'extended-line', 'arrow', 'horizontal-line',
  'horizontal-ray', 'vertical-line', 'cross-line', 'parallel-channel',
  'fib-retracement', 'fib-extension', 'rectangle', 'text', 'brush',
  'highlighter', 'measure',
]);

function buildHarness() {
  const setToolCalls = [];
  let activeTool = null;
  let tpoToggles = 0;
  const draw = {
    setTool(id) {
      if (id !== null && !KNOWN_TOOLS.has(id)) {
        throw new Error(`openalgo-charts: unknown drawing tool "${id}"`);
      }
      activeTool = id;
      setToolCalls.push(id);
    },
    activeTool() { return activeTool; },
    setOptions() {},
    magnetMode() { return 'off'; },
    setEraser() {},
    erasing() { return false; },
    selection() { return []; },
    remove() {},
    clear() {},
  };
  const actions = createShortcutActions({
    getActiveWidget: () => ({ draw }),
    getChartInteractions: () => null,
    toggleOverlay: (overlay) => {
      if (overlay === 'tpo') tpoToggles += 1;
    },
  });
  const manager = createShortcutManager({
    actions,
    isTextInput: () => false,
    isModalOpen: () => false,
  });
  const dispatch = (event) => {
    if (event.defaultPrevented) return false;
    return manager.handleKeyDown(event);
  };
  return { dispatch, setToolCalls, activeTool: () => activeTool, tpoToggles: () => tpoToggles };
}

function altTEvent(overrides = {}) {
  return {
    key: 't', code: 'KeyT', ctrlKey: false, altKey: true, shiftKey: false,
    metaKey: false, repeat: false, isComposing: false, keyCode: 84,
    target: { tagName: 'DIV' }, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...overrides,
  };
}

test('Alt+T(표준 code+key)가 trend-line 도구를 활성화한다', () => {
  const h = buildHarness();
  const ev = altTEvent();
  assert.equal(h.dispatch(ev), true);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.setToolCalls, ['trend-line']);
  assert.equal(h.activeTool(), 'trend-line');
});

test('Alt+T(한글 자판: code=KeyT, key=ㅅ)가 trend-line 도구를 활성화한다', () => {
  const h = buildHarness();
  const ev = altTEvent({ key: 'ㅅ', keyCode: 84 });
  assert.equal(h.dispatch(ev), true);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.setToolCalls, ['trend-line']);
  assert.equal(h.activeTool(), 'trend-line');
});

test('Alt+T(code 없이 key=ㅅ만 온 경우)도 trend-line 도구를 활성화한다', () => {
  const h = buildHarness();
  const ev = altTEvent({ code: '', key: 'ㅅ', keyCode: 0 });
  assert.equal(h.dispatch(ev), true);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.setToolCalls, ['trend-line']);
  assert.equal(h.activeTool(), 'trend-line');
});

test('Alt+Shift+T는 기존대로 TPO 토글로 라우팅된다(추세선 침범 없음)', () => {
  const h = buildHarness();
  const ev = altTEvent({ key: 'T', shiftKey: true });
  assert.equal(h.dispatch(ev), true);
  assert.deepEqual(h.setToolCalls, []);
  assert.equal(h.activeTool(), null);
  assert.equal(h.tpoToggles(), 1);
});
