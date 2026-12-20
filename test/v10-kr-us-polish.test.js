import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { formatScreenerClose } from '../src/screener.js';
import { OverlayRenderer, computeLayout } from '../src/heatmap-pro/overlay.js';
import { createLiquidityHeatmapController } from '../src/liquidity-heatmap.js';

const ROOT = resolve(import.meta.dirname, '..');

test('V10-(1): formatScreenerClose removes IEEE-754 float noise on US close prices and formats KR/Upbit/Crypto cleanly', () => {
  // US stock float32->float64 noise like 285.3900146484375 must render cleanly as 285.39
  assert.equal(formatScreenerClose('us', 285.3900146484375), '285.39');
  assert.equal(formatScreenerClose('us', 285.39001), '285.39');
  assert.equal(formatScreenerClose('us', 150), '150.00');
  assert.equal(formatScreenerClose('us', 0.45210001), '0.4521');

  // KR stocks format as integer KRW with grouping
  assert.equal(formatScreenerClose('kr', 71500.00001), '71,500');

  // Upbit >= 100 as integer KRW, < 100 with decimals
  assert.equal(formatScreenerClose('upbit', 142500000), '142,500,000');
  assert.equal(formatScreenerClose('upbit', 42.35), '42.35');

  // Crypto preserves decimals without float artifacts
  assert.equal(formatScreenerClose('crypto', 65432.12), '65,432.12');
  assert.equal(formatScreenerClose('crypto', 0.004512), '0.004512');

  // Null / empty / NaN returns dash
  assert.equal(formatScreenerClose('us', null), '–');
  assert.equal(formatScreenerClose('us', undefined), '–');
  assert.equal(formatScreenerClose('us', Number.NaN), '–');
});

test('V10-(2): split-chart.css prevents status/quality badges from overlapping open .oac-panel-dock tabs', () => {
  const css = readFileSync(resolve(ROOT, 'src/split-chart.css'), 'utf8');
  assert.doesNotMatch(css, /\r\n/, 'src/split-chart.css must use LF line endings');

  // Panel dock must sit above the cell status badge when open
  const dockZ = css.match(/\.oac-panel-dock:not\(\[hidden\]\)\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(dockZ, 'open .oac-panel-dock must have explicit z-index');
  assert.ok(Number(dockZ[1]) > 35, 'open .oac-panel-dock z-index must exceed badge z-index (35)');

  // Badge shifts left of default 300px panel dock when dock is open
  const shiftedBadge = css.match(
    /\.oac-grid__cell:has\(\.oac-panel-dock:not\(\[hidden\]\)\)\s*>\s*\.cell-quality-badge\s*\{[^}]*right:\s*(\d+)px/,
  );
  assert.ok(shiftedBadge, 'cell-quality-badge must shift left when .oac-panel-dock is open');
  assert.ok(Number(shiftedBadge[1]) >= 340, `shifted right offset (${shiftedBadge[1]}px) must clear 300px panel dock`);

  // Sheet mode hides badge completely
  assert.match(
    css,
    /\.oac-panel-dock\[data-sheet="true"\]:not\(\[hidden\]\)\)[\s\S]*visibility:\s*hidden;/,
  );
});

test('V10-(3): HeatmapOverlay omits bogus 0..100 price ticks and 09:00..09:01 time ticks when snapshots.length === 0', () => {
  const texts = [];
  const ctx = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc() {},
    setLineDash() {},
    measureText: (t) => ({ width: String(t).length * 7 }),
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y });
    },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const canvas = { getContext: () => ctx };
  const overlay = new OverlayRenderer(canvas);
  const layout = computeLayout(900, 320, { showLadder: true, showSvp: false, showSubpanel: true });

  overlay.render({
    dpr: 1,
    layout,
    snapshots: [],
    trades: [],
    cvdSeries: [],
    tStart: 0,
    tEnd: 60_000,
    priceBottom: 0,
    priceTop: 100,
    options: {
      palette: 'bookmap',
      emptyReason: '미장 공개 호가(Cboe EDGX)는 장중·지원 종목만 제공',
    },
    crosshair: { insidePlot: true, x: 200, y: 120 },
    backendKind: 'canvas2d',
    symbolLabel: 'AAPL · 미장',
    follow: true,
    autoPrice: true,
    hasDomControls: false,
  });

  const drawnStrings = texts.map((t) => t.text);
  // Must NOT draw bogus epoch-zero clock labels or 0..100 numeric price ticks
  assert.equal(drawnStrings.some((s) => /^09:0[01]:\d{2}$/.test(s) || /^00:0[01]:\d{2}$/.test(s)), false);
  assert.equal(drawnStrings.some((s) => /^(10|20|30|40|50|60|70|80|90|100)(\.0+)?$/.test(s)), false);
  // Must show clear waiting message and reason
  assert.ok(drawnStrings.some((s) => s.includes('호가 스냅샷 수집 대기 중')));
  assert.ok(drawnStrings.some((s) => s.includes('Cboe EDGX')));
});

test('V10-(4): LiquidityHeatmap surfaces US wait reason alongside waiting notice and chart-workspace wires US reason', () => {
  const ctrl = createLiquidityHeatmapController({ field: true });
  assert.equal(ctrl.primitive._buildNoticeText(), '호가 데이터 수집 대기 중...');

  const usReason = '미장 공개 호가(Cboe EDGX)는 장중·지원 종목만 제공 (실시간은 DATABENTO_API_KEY 필요)';
  ctrl.setEmptyReason(usReason);
  assert.equal(
    ctrl.primitive._buildNoticeText(),
    `호가 데이터 수집 대기 중 · ${usReason}`,
  );

  // Clearing reason restores default notice
  ctrl.setEmptyReason('');
  assert.equal(ctrl.primitive._buildNoticeText(), '호가 데이터 수집 대기 중...');

  // chart-workspace.js sets US empty reason when usDepth is false and updates onUnavailable
  const cwSrc = readFileSync(resolve(ROOT, 'src/chart-workspace.js'), 'utf8');
  assert.match(cwSrc, /market === 'us' && !safeAccess\.usDepth/);
  assert.match(cwSrc, /setEmptyReason\?\.\(defaultEmptyReason\)/);
  assert.match(cwSrc, /onUnavailable\(ev\)/);
});

test('V10-(5): screener.css uses compact 3-column controls/filters and row padding inside #right-dock for 1280x720 density', () => {
  const css = readFileSync(resolve(ROOT, 'src/screener.css'), 'utf8');
  assert.doesNotMatch(css, /\r\n/, 'src/screener.css must use LF line endings');

  // Inside #right-dock #screener, controls and filters pack into 3 columns to save ~100px vertically
  assert.match(css, /#right-dock\s+#screener\s+\.scan-controls\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(css, /#right-dock\s+#screener\s+\.scan-filters\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(css, /#right-dock\s+#screener\s+\.scan-search-label\s*\{[^}]*grid-column:\s*span 2;/);
  assert.match(css, /#right-dock\s+#screener\s+\.scan-controls\s+:is\(input,\s*select\)\s*\{[^}]*height:\s*22px;/);
  assert.match(css, /#right-dock\s+#screener\s+:is\(th,\s*td\)\s*\{[^}]*padding:\s*2px\s+3px;/);
});
