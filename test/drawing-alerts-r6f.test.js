import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_DRAWING_TOOLS, getDrawingTool } from 'openalgo-charts/draw';
import {
  EXCLUDED_DRAWING_ALERT_TOOLS,
  SUPPORTED_DRAWING_ALERT_TOOLS,
  isDrawingAlertSupported,
  computeDrawingAlertPrice,
  buildDrawingAlertSeed,
  syncDrawingAlertOnUpdate,
  handleDrawingAlertOnDelete,
  getDrawingAlertBadgeMap,
  buildServerAlertPayload,
  openDrawingAlertDialog,
  attachDrawingAlerts,
} from '../src/drawing-alerts.js';

const EXPECTED_12_ALERT_VALUE_TOOLS = [
  'trend-line',
  'ray',
  'extended-line',
  'horizontal-line',
  'horizontal-ray',
  'parallel-channel',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
  'disjoint-channel',
  'flat-top-bottom',
  'fib-extension-two-point',
];

test('SUPPORTED_DRAWING_ALERT_TOOLS has 13 tools and EXCLUDED_DRAWING_ALERT_TOOLS has 3', () => {
  assert.equal(EXCLUDED_DRAWING_ALERT_TOOLS.size, 3);
  assert.deepEqual(
    [...EXCLUDED_DRAWING_ALERT_TOOLS].sort(),
    ['arrow', 'info-line', 'trend-angle'],
  );

  assert.equal(SUPPORTED_DRAWING_ALERT_TOOLS.size, 13);
  for (const id of EXPECTED_12_ALERT_VALUE_TOOLS) {
    assert.equal(SUPPORTED_DRAWING_ALERT_TOOLS.has(id), true, `${id} should be supported`);
  }
  assert.equal(SUPPORTED_DRAWING_ALERT_TOOLS.has('vertical-line'), true);

  // Verify against openalgo-charts built-ins: every alertValue tool except excluded is supported
  const builtinAlertValueIds = BUILTIN_DRAWING_TOOLS
    .filter(t => typeof t.alertValue === 'function' && !EXCLUDED_DRAWING_ALERT_TOOLS.has(t.id))
    .map(t => t.id)
    .sort();
  assert.deepEqual(builtinAlertValueIds, [...EXPECTED_12_ALERT_VALUE_TOOLS].sort());
});

test('isDrawingAlertSupported accepts 13 supported tools and strictly rejects excluded/unsupported tools', () => {
  for (const id of SUPPORTED_DRAWING_ALERT_TOOLS) {
    assert.equal(isDrawingAlertSupported(id), true, `expected ${id} to be supported`);
  }

  // trend-angle exposes alertValue in openalgo-charts, but must be strictly rejected
  assert.equal(typeof getDrawingTool('trend-angle')?.alertValue, 'function');
  for (const excluded of EXCLUDED_DRAWING_ALERT_TOOLS) {
    assert.equal(isDrawingAlertSupported(excluded), false, `expected ${excluded} to be rejected`);
  }

  for (const invalid of ['rectangle', 'brush', 'text', 'unknown-tool', '', null, undefined, 123]) {
    assert.equal(isDrawingAlertSupported(invalid), false);
  }
});

test('computeDrawingAlertPrice evaluates trend-line, horizontal-line, channels, fibs, and returns null for vertical-line or invalid inputs', () => {
  const trendLine = {
    id: 'tl-1',
    tool: 'trend-line',
    points: [
      { time: 100, price: 100 },
      { time: 200, price: 200 },
    ],
    style: {},
  };
  assert.equal(computeDrawingAlertPrice(trendLine, 150), 150);
  assert.equal(computeDrawingAlertPrice(trendLine, 250), null);
  assert.equal(
    computeDrawingAlertPrice({ ...trendLine, style: { extendRight: true } }, 250),
    250,
  );

  const hLine = {
    id: 'hl-1',
    tool: 'horizontal-line',
    points: [{ time: 100, price: 42500 }],
  };
  assert.equal(computeDrawingAlertPrice(hLine, 999), 42500);

  const channel = {
    id: 'ch-1',
    tool: 'parallel-channel',
    points: [
      { time: 100, price: 100 },
      { time: 200, price: 200 },
      { time: 150, price: 120 },
    ],
    style: {},
  };
  assert.equal(computeDrawingAlertPrice(channel, 150, 'base'), 150);
  assert.equal(computeDrawingAlertPrice(channel, 150, 'boundary'), 120);
  assert.equal(computeDrawingAlertPrice(channel, 150, 'middle'), 135);

  const fib = {
    id: 'fib-1',
    tool: 'fib-retracement',
    points: [
      { time: 100, price: 100 },
      { time: 200, price: 200 },
    ],
    style: {},
  };
  assert.equal(computeDrawingAlertPrice(fib, 150, 'ratio:0.618'), 161.8);
  assert.notEqual(computeDrawingAlertPrice(fib, 150), null);

  // vertical-line always returns null
  assert.equal(
    computeDrawingAlertPrice({ id: 'vl-1', tool: 'vertical-line', points: [{ time: 150, price: 0 }] }, 150),
    null,
  );

  // excluded / viewport / invalid inputs return null
  assert.equal(
    computeDrawingAlertPrice({ id: 'ta-1', tool: 'trend-angle', points: [{ time: 100, price: 100 }, { time: 200, price: 200 }] }, 150),
    null,
  );
  assert.equal(
    computeDrawingAlertPrice({ ...trendLine, space: 'viewport' }, 150),
    null,
  );
  assert.equal(computeDrawingAlertPrice(trendLine, Number.NaN), null);
  assert.equal(computeDrawingAlertPrice(null, 150), null);
});

test('buildDrawingAlertSeed creates pre-filled config for price drawings and vertical-line', () => {
  const trendLine = {
    id: 'tl-seed',
    tool: 'trend-line',
    points: [
      { time: 1000, price: 50000 },
      { time: 2000, price: 60000 },
    ],
    style: {},
  };

  const seedUp = buildDrawingAlertSeed(trendLine, {
    exchange: 'spot',
    symbol: 'BTCUSDT',
    interval: '1h',
    barTime: 1500,
    currentPrice: 54000,
  });
  assert.deepEqual(seedUp.source, { kind: 'drawing', drawingId: 'tl-seed', tool: 'trend-line' });
  assert.deepEqual(seedUp.scope, { exchange: 'spot', symbol: 'BTCUSDT', interval: '1h' });
  assert.equal(seedUp.condition, 'crossingUp');
  assert.equal(seedUp.targetPrice, 55000);
  assert.deepEqual(seedUp.levels, []);
  assert.equal(seedUp.geometry.drawing.id, 'tl-seed');
  assert.match(seedUp.title, /BTCUSDT/);

  const seedDown = buildDrawingAlertSeed(trendLine, {
    exchange: 'spot',
    symbol: 'BTCUSDT',
    interval: '1h',
    barTime: 1500,
    currentPrice: 56000,
  });
  assert.equal(seedDown.condition, 'crossingDown');

  const fib = {
    id: 'fib-seed',
    tool: 'fib-retracement',
    points: [
      { time: 1000, price: 100 },
      { time: 2000, price: 200 },
    ],
    style: {},
  };
  const fibSeed = buildDrawingAlertSeed(fib, {
    symbol: 'ETHUSDT',
    barTime: 1500,
    currentPrice: 150,
    level: 'ratio:0.618',
  });
  assert.ok(fibSeed.levels.length > 0);
  assert.equal(fibSeed.level, 'ratio:0.618');
  assert.equal(fibSeed.targetPrice, 161.8);
  assert.equal(fibSeed.condition, 'crossingUp');

  const vLine = {
    id: 'vl-seed',
    tool: 'vertical-line',
    points: [{ time: 1700000600, price: 0 }],
  };
  const vSeed = buildDrawingAlertSeed(vLine, {
    exchange: 'spot',
    symbol: 'BTCUSDT',
    interval: '15m',
  });
  assert.deepEqual(vSeed.source, { kind: 'drawing', drawingId: 'vl-seed', tool: 'vertical-line' });
  assert.equal(vSeed.targetTime, 1700000600);
  assert.equal(vSeed.geometry.targetTime, 1700000600);
  assert.equal(vSeed.condition, 'crossingUp');
  assert.deepEqual(vSeed.levels, []);

  assert.throws(() => buildDrawingAlertSeed({ id: 'bad', tool: 'trend-angle', points: [{ time: 1, price: 1 }] }));
  assert.throws(() => buildDrawingAlertSeed({ id: 'bad-vl', tool: 'vertical-line', points: [{ time: Number.NaN }] }));
});

test('syncDrawingAlertOnUpdate updates geometry and targetTime for matching rules', () => {
  const rules = [
    {
      key: 'spot/BTCUSDT/1h/tl-1',
      alert: { id: 'tl-1', state: 'armed', source: { kind: 'drawing', drawingId: 'tl-1' } },
      geometry: {
        drawing: { id: 'tl-1', tool: 'trend-line', points: [{ time: 100, price: 10 }, { time: 200, price: 20 }], style: {} },
        refTime: 200,
        xs: [-1, 0],
        log: false,
      },
    },
    {
      key: 'spot/BTCUSDT/1h/vl-1',
      alert: { id: 'vl-1', state: 'armed', source: { kind: 'drawing', drawingId: 'vl-1' } },
      geometry: {
        drawing: { id: 'vl-1', tool: 'vertical-line', points: [{ time: 300 }], style: {} },
        targetTime: 300,
      },
    },
    {
      key: 'spot/BTCUSDT/1h/ind-1',
      alert: { id: 'ind-1', state: 'armed', source: { kind: 'indicator', instanceId: 'rsi-1' } },
    },
  ];

  const patches = [];
  const movedTrend = {
    id: 'tl-1',
    tool: 'trend-line',
    points: [{ time: 100, price: 15 }, { time: 200, price: 25 }],
    style: { extendRight: true },
  };
  const res1 = syncDrawingAlertOnUpdate(movedTrend, {
    rules,
    updateRule: (rule, patch) => {
      patches.push({ key: rule.key, patch });
      return patch;
    },
  });
  assert.equal(res1.length, 1);
  assert.equal(patches[0].key, 'spot/BTCUSDT/1h/tl-1');
  assert.equal(patches[0].patch.geometry.drawing.points[0].price, 15);
  assert.equal(patches[0].patch.geometry.refTime, 200);

  const movedVertical = {
    id: 'vl-1',
    tool: 'vertical-line',
    points: [{ time: 999 }],
  };
  const res2 = syncDrawingAlertOnUpdate(movedVertical, {
    rules,
    updateRule: (rule, patch) => {
      patches.push({ key: rule.key, patch });
      return patch;
    },
  });
  assert.equal(res2.length, 1);
  assert.equal(patches[1].key, 'spot/BTCUSDT/1h/vl-1');
  assert.equal(patches[1].patch.targetTime, 999);
  assert.equal(patches[1].patch.geometry.targetTime, 999);
});

test('handleDrawingAlertOnDelete removes only rules linked to deleted drawingId', () => {
  const rules = [
    { key: 'r1', alert: { id: 'r1', state: 'armed', source: { kind: 'drawing', drawingId: 'd-del' } } },
    { key: 'r2', alert: { id: 'r2', state: 'disabled', source: { kind: 'drawing', drawingId: 'd-del' } } },
    { key: 'r3', alert: { id: 'r3', state: 'armed', source: { kind: 'drawing', drawingId: 'd-keep' } } },
    { key: 'r4', alert: { id: 'r4', state: 'armed', source: { kind: 'price', price: 100 } } },
  ];
  const removedKeys = [];
  const removed = handleDrawingAlertOnDelete('d-del', {
    rules,
    removeRule: rule => removedKeys.push(rule.key),
  });

  assert.equal(removed.length, 2);
  assert.deepEqual(removedKeys, ['r1', 'r2']);
});

test('getDrawingAlertBadgeMap aggregates count and activeCount per drawingId', () => {
  const rules = [
    { key: 'r1', alert: { state: 'armed', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r2', alert: { state: 'disabled', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r3', alert: { state: 'armed', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r4', alert: { state: 'triggered', source: { kind: 'drawing', drawingId: 'd2' } } },
    { key: 'r5', alert: { state: 'armed', source: { kind: 'indicator', instanceId: 'i1' } } },
  ];

  const badgeMap = getDrawingAlertBadgeMap(rules);
  assert.equal(badgeMap.size, 2);
  assert.deepEqual(badgeMap.get('d1'), { count: 3, activeCount: 2 });
  assert.deepEqual(badgeMap.get('d2'), { count: 1, activeCount: 0 });
  assert.equal(getDrawingAlertBadgeMap(null).size, 0);
});

test('openDrawingAlertDialog maps source for price drawings, vertical-line, and alertId edits with buildServerAlertPayload', async () => {
  const widget = {
    exchange: () => 'spot',
    symbol: () => 'BTCUSDT',
    interval: () => '1h',
  };

  // 1. Price drawing with level + autoSave: true
  const fib = {
    id: 'fib-dlg-1',
    tool: 'fib-retracement',
    points: [
      { time: 1000, price: 50000 },
      { time: 2000, price: 60000 },
    ],
  };
  let capturedOpts = null;
  await openDrawingAlertDialog(fib, {
    widget,
    level: 'ratio:0.618',
    openDialog: opts => {
      capturedOpts = opts;
      return { ok: true };
    },
  });
  assert.deepEqual(capturedOpts.source, {
    kind: 'drawing',
    drawingId: 'fib-dlg-1',
    tool: 'fib-retracement',
    level: 'ratio:0.618',
    price: 50000,
    points: fib.points,
  });
  assert.equal(capturedOpts.autoSave, true);

  // 2. vertical-line forces autoSave: false and emits serverPayload on save
  const vLine = {
    id: 'vl-dlg-1',
    tool: 'vertical-line',
    points: [{ time: 1700000600, price: 0 }],
  };
  let savedArgs = null;
  await openDrawingAlertDialog(vLine, {
    widget,
    onSave: (alertInput, addedResult, serverPayload) => {
      savedArgs = { alertInput, addedResult, serverPayload };
    },
    openDialog: opts => {
      capturedOpts = opts;
      opts.onSave(
        {
          source: { kind: 'drawing', drawingId: 'vl-dlg-1', tool: 'vertical-line' },
          condition: 'crossingUp',
          policy: 'onTouch',
          repeat: 'once',
          cooldownSeconds: 0,
          title: '지정 시각 도달',
          payload: { trigger: 'once', uiCondition: 'timeReach', targetTime: 1700000600 },
        },
        undefined,
      );
      return { ok: true };
    },
  });
  assert.deepEqual(capturedOpts.source, {
    kind: 'drawing',
    drawingId: 'vl-dlg-1',
    tool: 'vertical-line',
    time: 1700000600,
    points: vLine.points,
  });
  assert.equal(capturedOpts.autoSave, false);
  assert.equal(savedArgs.serverPayload.action, 'create');
  assert.equal(savedArgs.serverPayload.targetTime, 1700000600);
  assert.equal(savedArgs.serverPayload.geometry.targetTime, 1700000600);
  assert.deepEqual(savedArgs.serverPayload.alert.scope, { exchange: 'spot', symbol: 'BTCUSDT', interval: '1h' });

  // 3. alertId edit forces autoSave: false and builds 'edit' serverPayload
  const trendLine = {
    id: 'tl-edit-1',
    tool: 'trend-line',
    points: [
      { time: 1000, price: 50000 },
      { time: 2000, price: 55000 },
    ],
  };
  await openDrawingAlertDialog(trendLine, {
    widget,
    alertId: 'existing-alert-1',
    onSave: (_alertInput, _addedResult, serverPayload) => {
      savedArgs = serverPayload;
    },
    openDialog: opts => {
      capturedOpts = opts;
      opts.onSave({ id: 'existing-alert-1', source: { kind: 'drawing', drawingId: 'tl-edit-1' }, condition: 'crossingUp' });
      return { ok: true };
    },
  });
  assert.equal(capturedOpts.autoSave, false);
  assert.equal(savedArgs.action, 'edit');
  assert.equal(savedArgs.alert.id, 'existing-alert-1');

  // 4. Lazy import fallback without openDialog works in Node (no DOM)
  const fallbackHandle = await openDrawingAlertDialog(trendLine, { widget });
  assert.equal(fallbackHandle.element, null);
  assert.equal(typeof fallbackHandle.getValues, 'function');

  // 5. Rejects excluded tools
  await assert.rejects(() => openDrawingAlertDialog({ id: 'ta-1', tool: 'trend-angle', points: [] }, { widget }));
});

test('attachDrawingAlerts wraps alertInfo, provides getContextMenuItems, and detaches cleanly', async () => {
  const drawings = new Map([
    ['tl-1', { id: 'tl-1', tool: 'trend-line', paneIndex: 0, points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
    ['vl-1', { id: 'vl-1', tool: 'vertical-line', paneIndex: 1, points: [{ time: 1700001200, price: 0 }] }],
    ['ta-1', { id: 'ta-1', tool: 'trend-angle', paneIndex: 0, points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
    ['il-1', { id: 'il-1', tool: 'info-line', paneIndex: 0, points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
    ['ar-1', { id: 'ar-1', tool: 'arrow', paneIndex: 0, points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
  ]);

  const originalAlertInfo = id => {
    const d = drawings.get(id);
    if (!d) return { available: false };
    // Simulate openalgo-charts returning available: true for trend-angle
    return { available: d.tool !== 'vertical-line', paneIndex: d.paneIndex ?? 0, levels: [] };
  };

  const widget = {
    exchange: () => 'spot',
    symbol: () => 'BTCUSDT',
    interval: () => '15m',
    draw: {
      get: id => drawings.get(id),
      alertInfo: originalAlertInfo,
    },
  };

  const mutations = [];
  const opened = [];
  const attached = attachDrawingAlerts(widget, {
    getRules: () => [],
    mutateAlerts: payload => mutations.push(payload),
    openDialog: opts => {
      opened.push(opts);
      opts.onSave({
        source: { kind: 'drawing', drawingId: opts.source.drawingId, tool: opts.source.tool },
        condition: 'crossingUp',
        title: '수직선 알림',
        payload: { trigger: 'once', uiCondition: 'timeReach', targetTime: 1700001200 },
      });
      return { ok: true };
    },
  });

  // Excluded tools must return { available: false }
  for (const excludedId of ['ta-1', 'il-1', 'ar-1']) {
    assert.deepEqual(widget.draw.alertInfo(excludedId), { available: false });
  }

  // vertical-line returns { available: true, paneIndex, levels: [{ id: 'time', title: '시각' }] }
  assert.deepEqual(widget.draw.alertInfo('vl-1'), {
    available: true,
    paneIndex: 1,
    levels: [{ id: 'time', title: '시각' }],
  });

  // Supported drawing delegates to originalAlertInfo
  assert.deepEqual(widget.draw.alertInfo('tl-1'), { available: true, paneIndex: 0, levels: [] });

  // Context menu items: empty for excluded tools, populated for supported tools
  assert.deepEqual(attached.getContextMenuItems({ drawingId: 'ta-1' }), []);
  assert.deepEqual(attached.getContextMenuItems({ drawingId: 'il-1' }), []);
  assert.deepEqual(attached.getContextMenuItems({ drawingId: 'ar-1' }), []);
  assert.deepEqual(attached.getContextMenuItems({}), []);

  const vlItems = attached.getContextMenuItems({ drawingId: 'vl-1' });
  assert.equal(vlItems.length, 1);
  assert.equal(vlItems[0].id, 'drawing-add-alert');
  assert.equal(vlItems[0].label, '알림 추가…');

  await vlItems[0].action();
  assert.equal(opened.length, 1);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'create');
  assert.equal(mutations[0].targetTime, 1700001200);

  // detach restores original alertInfo and disables context menu items
  attached.detach();
  assert.equal(widget.draw.alertInfo, originalAlertInfo);
  assert.deepEqual(attached.getContextMenuItems({ drawingId: 'vl-1' }), []);
});
