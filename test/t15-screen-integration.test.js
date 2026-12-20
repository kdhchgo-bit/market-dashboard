import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { createDeskDebug } from '../src/desk-debug.js';

async function readText(relPath) {
  return readFile(new URL(`../${relPath}`, import.meta.url), 'utf8');
}

async function exists(relPath) {
  try {
    await access(new URL(`../${relPath}`, import.meta.url));
    return true;
  } catch {
    return false;
  }
}

test('index.html links all feature stylesheets and all local /src/ assets exist', async () => {
  const html = await readText('index.html');
  const requiredCss = [
    '/src/style.css',
    '/src/split-chart.css',
    '/src/screener.css',
    '/src/order-history.css',
    '/src/bar-replay.css',
    '/src/heatmap-controls.css',
    '/src/tpo-settings.css',
    '/src/tpo-table.css',
    '/src/shortcuts-quick-interval.css',
  ];
  for (const href of requiredCss) {
    assert.ok(html.includes(`href="${href}"`), `index.html missing stylesheet link: ${href}`);
    assert.equal(await exists(href.slice(1)), true, `missing stylesheet file on disk: ${href}`);
  }
});

test('index.html and main.js wire heatmap-settings and footprint-settings buttons', async () => {
  const html = await readText('index.html');
  const main = await readText('src/main.js');

  for (const id of ['heatmap-overlay', 'heatmap-settings', 'footprint', 'footprint-settings', 'tpo', 'tpo-session-mode']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing element #${id}`);
  }
  assert.match(main, /byId\(['"]heatmap-settings['"]\)/);
  assert.match(main, /byId\(['"]footprint-settings['"]\)/);
  assert.match(main, /workspace\.openFootprintSettings\?\.\(\)/);
  assert.match(main, /workspace\.closeFootprintSettings\?\.\(\)/);
  assert.match(main, /\.fp-settings-dialog/);
  assert.match(main, /\.hm-settings-backdrop/);
  assert.match(main, /\.tpo-settings-popover/);
});

test('all target feature modules are reachable via static imports from main.js', async () => {
  const visited = new Set();
  const queue = ['src/main.js'];
  while (queue.length) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (!(await exists(cur))) continue;
    const src = await readText(cur);
    for (const [, spec] of src.matchAll(/from\s+['"](\.\/[^'"]+\.js)['"]/g)) {
      const next = `src/${spec.slice(2)}`;
      if (!visited.has(next)) queue.push(next);
    }
  }
  const requiredModules = [
    'src/chart-workspace.js',
    'src/liquidity-heatmap.js',
    'src/heatmap-settings.js',
    'src/heatmap-controls.js',
    'src/heatmap-gl-adapter.js',
    'src/heatmap-bubbles.js',
    'src/heatmap-colormap.js',
    'src/heatmap-ladder.js',
    'src/heatmap-subpanel.js',
    'src/footprint-settings.js',
    'src/tpo.js',
    'src/tpo-calc.js',
    'src/tpo-renderer.js',
    'src/tpo-settings.js',
    'src/tpo-table.js',
    'src/indicator-legend.js',
    'src/indicator-visibility.js',
    'src/indicator-alert-dialog.js',
    'src/drawing-alerts.js',
    'src/pine-catalog.js',
    'src/pine-inputs.js',
    'src/pine-renderer.js',
  ];
  for (const mod of requiredModules) {
    assert.ok(visited.has(mod), `module not reachable from src/main.js: ${mod}`);
  }
});

test('chart-workspace.js wires drawingAlerts context menu, independent detach, T02 heatmap offset, and Korean labels', async () => {
  const cw = await readText('src/chart-workspace.js');
  assert.match(cw, /activeStateRef\?\.drawingAlerts\?\.getContextMenuItems\?\.\(event\)/);
  assert.match(cw, /if \(state\.drawingAlerts\)\s*\{\s*try\s*\{\s*state\.drawingAlerts\.detach\?\.\(\)/);
  assert.match(cw, /hmSubpanelVisible/);
  assert.match(cw, /return fpPx \+ tpoPx \+ hmPx;/);
  for (const label of ["Candles: '캔들'", "'Go to': '이동'", "Objects: '작도'", "Data: '데이터'"]) {
    assert.ok(cw.includes(label), `CHART_LABELS missing Korean translation: ${label}`);
  }
});

test('main.js applies T13 isTextInput ARIA check and activeCatalogStudy lifecycle fixes', async () => {
  const main = await readText('src/main.js');
  assert.match(main, /target\.isContentEditable/);
  assert.match(main, /role === 'textbox' \|\| role === 'searchbox' \|\| role === 'combobox'/);
  const catalogCalls = main.match(/runCatalogSelection\(/g) ?? [];
  assert.ok(catalogCalls.length >= 5, `expected catalog re-run hooks across cell/symbol/bar/visibility, found ${catalogCalls.length}`);
});

test('desk-debug.js preserves base contract and optionally surfaces heatmapOptions', () => {
  const base = createDeskDebug({
    getWorkspaceState: () => ({ symbol: 'BTCUSDT', interval: '5m', barCount: 100 }),
    getHeatmapState: () => ({ enabled: true, columns: 42 }),
  }).getState();
  assert.equal(Object.isFrozen(base), true);
  assert.equal(base.symbol, 'BTCUSDT');
  assert.equal('heatmapOptions' in base, false);

  const withOpts = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '5m',
      barCount: 100,
      heatmapOptions: { palette: 'bookmap', showSubpanel: true },
    }),
    getHeatmapState: () => ({ enabled: true, columns: 42 }),
  }).getState();
  assert.deepEqual(withOpts.heatmapOptions, { palette: 'bookmap', showSubpanel: true });
  assert.equal(Object.isFrozen(withOpts.heatmapOptions), true);
});

test('T04/T06/T10 integration requests are wired in chart-workspace.js and main.js', async () => {
  const cw = await readText('src/chart-workspace.js');
  const main = await readText('src/main.js');
  assert.match(cw, /loadHeatmapSettings\(syncStorage\)/);
  assert.match(cw, /loadFootprintSettings\(syncStorage\)/);
  assert.match(cw, /locale:\s*['"]ko['"]/);
  assert.match(cw, /storage:\s*syncStorage/);
  assert.match(cw, /getRules:\s*\(\)\s*=>\s*getAlertRules\?\.\(\)\s*\?\?\s*\[\]/);
  assert.match(cw, /refreshDrawingAlertBadges\(rules\)/);
  assert.match(main, /getAlertRules:\s*\(\)\s*=>\s*alertsCtrl\?\.\s*getRules\?\.\(\)\s*\?\?\s*\[\]/);
  assert.match(main, /onAlertNotify:/);
});
