import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutActions } from '../src/shortcuts-actions.js';
import { createShortcutManager } from '../src/shortcuts.js';

function createMockContext() {
  const calls = [];
  let magnet = 'off';
  let erasing = false;
  let selection = ['d-1'];
  const scaleState = { auto: true, log: false, percent: false, invert: false };

  const widget = {
    draw: {
      setTool(id) {
        calls.push(['draw.setTool', id]);
      },
      setEraser(active) {
        erasing = Boolean(active);
        calls.push(['draw.setEraser', erasing]);
      },
      erasing() {
        return erasing;
      },
      magnetMode() {
        return magnet;
      },
      setOptions(opts) {
        if (opts && 'magnet' in opts) {
          magnet = opts.magnet;
        }
        calls.push(['draw.setOptions', opts]);
      },
      selection() {
        return selection;
      },
      remove(ids) {
        calls.push(['draw.remove', ids]);
      },
      clear() {
        calls.push(['draw.clear']);
      },
      undo() {
        calls.push(['draw.undo']);
      },
      redo() {
        calls.push(['draw.redo']);
      },
      setSnap(active) {
        calls.push(['draw.setSnap', active]);
      },
    },
    history: {
      undo() {
        calls.push(['history.undo']);
      },
      redo() {
        calls.push(['history.redo']);
      },
    },
    chart: {
      downloadScreenshot() {
        calls.push(['chart.downloadScreenshot']);
      },
    },
    setInterval(tf) {
      calls.push(['widget.setInterval', tf]);
    },
  };

  const chartInteractions = {
    zoomTime(factor) {
      calls.push(['ci.zoomTime', factor]);
    },
    zoomPrice(factor) {
      calls.push(['ci.zoomPrice', factor]);
    },
    panBars(n) {
      calls.push(['ci.panBars', n]);
    },
    panPrice(delta) {
      calls.push(['ci.panPrice', delta]);
    },
    scrollToLatest() {
      calls.push(['ci.scrollToLatest']);
    },
    getScaleState() {
      return { ...scaleState };
    },
    setAutoScale(enabled) {
      scaleState.auto = Boolean(enabled);
      calls.push(['ci.setAutoScale', scaleState.auto]);
      return scaleState.auto;
    },
    setLog(enabled) {
      scaleState.log = Boolean(enabled);
      if (scaleState.log) scaleState.percent = false;
      calls.push(['ci.setLog', scaleState.log]);
      return scaleState.log;
    },
    setPercent(enabled) {
      scaleState.percent = Boolean(enabled);
      if (scaleState.percent) scaleState.log = false;
      calls.push(['ci.setPercent', scaleState.percent]);
      return scaleState.percent;
    },
    invert() {
      scaleState.invert = !scaleState.invert;
      calls.push(['ci.invert', scaleState.invert]);
      return scaleState.invert;
    },
    resetScales() {
      scaleState.auto = true;
      calls.push(['ci.resetScales']);
    },
  };

  const actions = createShortcutActions({
    getActiveWidget: () => widget,
    getChartInteractions: () => chartInteractions,
    openSymbolSearch: () => {
      calls.push(['openSymbolSearch']);
    },
    togglePanel: (panel) => {
      calls.push(['togglePanel', panel]);
    },
    setLayout: (preset) => {
      calls.push(['setLayout', preset]);
    },
    saveWorkspace: () => {
      calls.push(['saveWorkspace']);
    },
    toggleOverlay: (overlay) => {
      calls.push(['toggleOverlay', overlay]);
    },
    toggleFullscreen: () => {
      calls.push(['toggleFullscreen']);
    },
    onHoldMagnet: (active, held) => {
      calls.push(['onHoldMagnet', active, held]);
    },
    onHoldSnap: (active, held) => {
      calls.push(['onHoldSnap', active, held]);
    },
  });

  return {
    actions,
    calls,
    widget,
    chartInteractions,
    setSelection: (next) => { selection = next; },
    getMagnet: () => magnet,
  };
}

test('tool.* actions map accurately to openalgo-charts widget.draw API', () => {
  const { actions, calls, setSelection, getMagnet } = createMockContext();

  const expectedToolMap = {
    'tool.trendLine': 'trend-line',
    'tool.ray': 'ray',
    'tool.extendedLine': 'extended-line',
    'tool.arrow': 'arrow',
    'tool.horizontalLine': 'horizontal-line',
    'tool.horizontalRay': 'horizontal-ray',
    'tool.verticalLine': 'vertical-line',
    'tool.crossLine': 'cross-line',
    'tool.parallelChannel': 'parallel-channel',
    'tool.fibRetracement': 'fib-retracement',
    'tool.fibExtension': 'fib-extension',
    'tool.rectangle': 'rectangle',
    'tool.text': 'text',
    'tool.brush': 'brush',
    'tool.highlighter': 'highlighter',
    'tool.measure': 'measure',
  };

  for (const [actionName, toolId] of Object.entries(expectedToolMap)) {
    assert.equal(actions[actionName](), true);
    assert.deepEqual(calls.at(-1), ['draw.setTool', toolId]);
  }

  // tool.cursor disables eraser and clears active tool
  assert.equal(actions['tool.cursor'](), true);
  assert.deepEqual(calls.slice(-2), [
    ['draw.setEraser', false],
    ['draw.setTool', null],
  ]);

  // tool.toggleMagnet cycles off -> weak -> strong -> off
  assert.equal(getMagnet(), 'off');
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(getMagnet(), 'weak');
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(getMagnet(), 'strong');
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(getMagnet(), 'off');

  // tool.eraser toggles erasing state
  assert.equal(actions['tool.eraser'](), true);
  assert.deepEqual(calls.at(-1), ['draw.setEraser', true]);
  assert.equal(actions['tool.eraser'](), true);
  assert.deepEqual(calls.at(-1), ['draw.setEraser', false]);

  // tool.deleteSelected removes selected drawings, or returns false if empty
  assert.equal(actions['tool.deleteSelected'](), true);
  assert.deepEqual(calls.at(-1), ['draw.remove', ['d-1']]);

  setSelection([]);
  assert.equal(actions['tool.deleteSelected'](), false);

  // tool.clearAll clears drawings
  assert.equal(actions['tool.clearAll'](), true);
  assert.deepEqual(calls.at(-1), ['draw.clear']);
});

test('chart.* and scale.* actions connect to chart-interactions and widget API', () => {
  const { actions, calls, widget } = createMockContext();

  assert.equal(actions['chart.zoomTimeIn'](), true);
  assert.equal(calls.at(-1)[0], 'ci.zoomTime');
  assert.ok(calls.at(-1)[1] > 1);

  assert.equal(actions['chart.zoomTimeOut'](), true);
  assert.equal(calls.at(-1)[0], 'ci.zoomTime');
  assert.ok(calls.at(-1)[1] < 1);

  assert.equal(actions['chart.zoomPriceIn'](), true);
  assert.equal(calls.at(-1)[0], 'ci.zoomPrice');
  assert.ok(calls.at(-1)[1] > 1);

  assert.equal(actions['chart.zoomPriceOut'](), true);
  assert.equal(calls.at(-1)[0], 'ci.zoomPrice');
  assert.ok(calls.at(-1)[1] < 1);

  assert.equal(actions['chart.panLeft'](), true);
  assert.deepEqual(calls.at(-1), ['ci.panBars', -5]);

  assert.equal(actions['chart.panRight'](), true);
  assert.deepEqual(calls.at(-1), ['ci.panBars', 5]);

  assert.equal(actions['chart.panUp'](), true);
  assert.deepEqual(calls.at(-1), ['ci.panPrice', 0.1]);

  assert.equal(actions['chart.panDown'](), true);
  assert.deepEqual(calls.at(-1), ['ci.panPrice', -0.1]);

  assert.equal(actions['chart.scrollToLatest'](), true);
  assert.deepEqual(calls.at(-1), ['ci.scrollToLatest']);

  // undo / redo prefer widget.history, fallback to widget.draw
  assert.equal(actions['chart.undo'](), true);
  assert.deepEqual(calls.at(-1), ['history.undo']);
  assert.equal(actions['chart.redo'](), true);
  assert.deepEqual(calls.at(-1), ['history.redo']);

  delete widget.history;
  assert.equal(actions['chart.undo'](), true);
  assert.deepEqual(calls.at(-1), ['draw.undo']);
  assert.equal(actions['chart.redo'](), true);
  assert.deepEqual(calls.at(-1), ['draw.redo']);

  assert.equal(actions['chart.screenshot'](), true);
  assert.deepEqual(calls.at(-1), ['chart.downloadScreenshot']);

  // scale.*
  assert.equal(actions['scale.toggleAuto'](), true);
  assert.deepEqual(calls.at(-1), ['ci.setAutoScale', false]);

  assert.equal(actions['scale.toggleLog'](), true);
  assert.deepEqual(calls.at(-1), ['ci.setLog', true]);

  assert.equal(actions['scale.togglePercent'](), true);
  assert.deepEqual(calls.at(-1), ['ci.setPercent', true]);

  assert.equal(actions['scale.invert'](), true);
  assert.deepEqual(calls.at(-1), ['ci.invert', true]);

  assert.equal(actions['scale.reset'](), true);
  assert.deepEqual(calls.at(-1), ['ci.resetScales']);
});

test('interval.*, symbol.*, panel.*, layout.*, workspace.*, window.*, overlay.* actions dispatch properly', () => {
  const { actions, calls } = createMockContext();

  for (const tf of ['1m', '5m', '15m', '1h', '4h', '1d', '1w']) {
    assert.equal(actions[`interval.${tf}`](), true);
    assert.deepEqual(calls.at(-1), ['widget.setInterval', tf]);
  }

  assert.equal(actions['symbol.search'](), true);
  assert.deepEqual(calls.at(-1), ['openSymbolSearch']);

  assert.equal(actions['panel.toggleRight'](), true);
  assert.deepEqual(calls.at(-1), ['togglePanel', 'right']);
  assert.equal(actions['panel.toggleBottom'](), true);
  assert.deepEqual(calls.at(-1), ['togglePanel', 'bottom']);
  assert.equal(actions['panel.shortcuts'](), true);
  assert.deepEqual(calls.at(-1), ['togglePanel', 'shortcuts']);

  assert.equal(actions['layout.preset1x1'](), true);
  assert.deepEqual(calls.at(-1), ['setLayout', '1x1']);
  assert.equal(actions['layout.preset1x2'](), true);
  assert.deepEqual(calls.at(-1), ['setLayout', '1x2']);
  assert.equal(actions['layout.preset2x2'](), true);
  assert.deepEqual(calls.at(-1), ['setLayout', '2x2']);

  assert.equal(actions['workspace.save'](), true);
  assert.deepEqual(calls.at(-1), ['saveWorkspace']);

  assert.equal(actions['window.fullscreen'](), true);
  assert.deepEqual(calls.at(-1), ['toggleFullscreen']);

  assert.equal(actions['overlay.toggleFootprint'](), true);
  assert.deepEqual(calls.at(-1), ['toggleOverlay', 'footprint']);
  assert.equal(actions['overlay.toggleTpo'](), true);
  assert.deepEqual(calls.at(-1), ['toggleOverlay', 'tpo']);
  assert.equal(actions['overlay.toggleHeatmap'](), true);
  assert.deepEqual(calls.at(-1), ['toggleOverlay', 'heatmap']);
});

test('hold.magnet and hold.snap integrate with createShortcutManager and restore state', () => {
  const { actions, calls, getMagnet } = createMockContext();
  const manager = createShortcutManager({ actions });

  // Control down -> temporarily activates magnet ('off' -> 'weak')
  manager.handleKeyDown({ code: 'ControlLeft', key: 'Control', ctrlKey: true });
  assert.equal(getMagnet(), 'weak');
  assert.deepEqual(calls.at(-1), ['onHoldMagnet', true, ['Control']]);

  // Control up -> restores magnet back to 'off'
  manager.handleKeyUp({ code: 'ControlLeft', key: 'Control', ctrlKey: false });
  assert.equal(getMagnet(), 'off');
  assert.deepEqual(calls.at(-1), ['onHoldMagnet', false, []]);

  // Shift down / up -> hold.snap
  manager.handleKeyDown({ code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  assert.deepEqual(calls.slice(-2), [
    ['draw.setSnap', true],
    ['onHoldSnap', true, ['Shift']],
  ]);

  manager.handleKeyUp({ code: 'ShiftLeft', key: 'Shift', shiftKey: false });
  assert.deepEqual(calls.slice(-2), [
    ['draw.setSnap', false],
    ['onHoldSnap', false, []],
  ]);
});

test('missing widget, chartInteractions, or callbacks safely return false without throwing', () => {
  const actions = createShortcutActions();

  assert.equal(actions['tool.trendLine'](), false);
  assert.equal(actions['tool.cursor'](), false);
  assert.equal(actions['tool.toggleMagnet'](), false);
  assert.equal(actions['tool.eraser'](), false);
  assert.equal(actions['tool.deleteSelected'](), false);
  assert.equal(actions['tool.clearAll'](), false);
  assert.equal(actions['chart.zoomTimeIn'](), false);
  assert.equal(actions['chart.undo'](), false);
  assert.equal(actions['chart.screenshot'](), false);
  assert.equal(actions['scale.toggleAuto'](), false);
  assert.equal(actions['scale.reset'](), false);
  assert.equal(actions['interval.5m'](), false);
  assert.equal(actions['symbol.search'](), false);
  assert.equal(actions['panel.toggleRight'](), false);
  assert.equal(actions['layout.preset1x1'](), false);
  assert.equal(actions['workspace.save'](), false);
  assert.equal(actions['overlay.toggleTpo'](), false);
  assert.equal(actions['hold.magnet'](true, ['Control']), false);
  assert.equal(actions['hold.snap'](true, ['Shift']), false);
});
