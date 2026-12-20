import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTpoController, TpoPrimitive } from '../src/tpo.js';
import { drawTpoProfiles, drawTpoNoticeBanner } from '../src/tpo-renderer.js';
import { drawTpoSummaryTable } from '../src/tpo-table.js';
import {
  createTpoSettingsController,
  bindTpoSettingsButton,
} from '../src/tpo-settings.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function makeMockElement(tagName, doc) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    value: '',
    checked: false,
    hidden: false,
    textContent: '',
    parentNode: null,
    children: [],
    ownerDocument: doc,
    focused: false,
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    get className() { return [...classes].join(' '); },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      this.parentNode?.removeChild(this);
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains?.(target));
    },
    querySelector(sel) {
      const match = (node) => {
        if (sel.startsWith('.')) return node.classList?.contains(sel.slice(1));
        if (sel.startsWith('#')) return node.id === sel.slice(1);
        const attrMatch = sel.match(/^([a-z0-9-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && node.tagName !== tag.toUpperCase()) return false;
          const got = node.getAttribute?.(attr);
          return val === undefined ? got !== null : got === val;
        }
        return node.tagName === sel.toUpperCase();
      };
      const walk = (node) => {
        for (const child of node.children || []) {
          if (match(child)) return child;
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const e = evt || {};
      e.target = e.target || this;
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    },
    focus() {
      this.focused = true;
    },
  };
  return el;
}

function makeMockDocument() {
  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return makeMockElement(tag, doc);
    },
    getElementById() { return null; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      const e = { type, ...evt };
      for (const fn of [...(docListeners.get(type) || [])]) fn(e);
    },
  };
  doc.head = makeMockElement('head', doc);
  doc.body = makeMockElement('body', doc);
  return doc;
}

function makeRecordingCtx(width = 600, height = 400) {
  const texts = [];
  const rects = [];
  const clips = [];
  let pendingRect = null;
  const ctx = {
    canvas: { width, height },
    font: '11px Inter, sans-serif',
    fillStyle: '#fff',
    strokeStyle: '#fff',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() { pendingRect = null; },
    closePath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    rect(x, y, w, h) { pendingRect = { x, y, w, h }; },
    clip() { if (pendingRect) clips.push({ ...pendingRect }); },
    fillRect(x, y, w, h) { rects.push({ x, y, w, h }); },
    strokeRect() {},
    measureText(text) {
      const m = String(this.font || '').match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 11;
      let w = 0;
      for (const ch of String(text || '')) {
        w += /[\u3131-\uD79D]/.test(ch) ? px * 0.95 : px * 0.6;
      }
      return { width: w };
    },
    fillText(text, x, y, maxWidth) {
      const measured = this.measureText(text).width;
      const effW = Number.isFinite(maxWidth) ? Math.min(measured, maxWidth) : measured;
      texts.push({ text: String(text), x, y, maxWidth, width: effW, align: this.textAlign, font: this.font });
    },
  };
  return { ctx, texts, rects, clips };
}

test('U13-1: TPO 설정 창이 접힐 때 열린 세부 팝오버를 닫고 접힌 상태에서 Escape를 가로채지 않는다', () => {
  const doc = makeMockDocument();
  const anchor = doc.createElement('div');
  const button = doc.createElement('button');
  doc.body.appendChild(anchor);
  doc.body.appendChild(button);

  const ctrl = createTpoSettingsController({
    anchorEl: anchor,
    placement: 'append',
    storage: null,
  });
  ctrl.hide();
  const binding = bindTpoSettingsButton(button, ctrl);
  binding.sync(true);

  // Open panel via topbar button
  button.click();
  assert.equal(binding.isOpen(), true);

  // Open detail popover
  const detailBtn = ctrl.element.querySelector('.tpo-settings-detail-btn');
  const popover = ctrl.element.querySelector('.tpo-settings-popover');
  assert.ok(detailBtn && popover);
  detailBtn.click();
  assert.equal(popover.hidden, false);
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'true');

  // Fold panel as narrow-window chrome does
  ctrl.element.classList.add('is-tool-collapsed');
  ctrl.element.click();
  assert.equal(popover.hidden, true, '접힘 시 세부 팝오버가 닫혀야 한다');
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  // Escape while collapsed should not focus detailBtn or preventDefault
  let prevented = false;
  detailBtn.focused = false;
  doc.dispatch('keydown', { key: 'Escape', preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(detailBtn.focused, false);

  // Re-opening via topbar button unfolds cleanly with popover still closed
  button.click();
  assert.equal(binding.isOpen(), true);
  assert.equal(popover.hidden, true);
  ctrl.destroy();
});

test('U13-2: TpoPrimitive.setOptions는 적응형 캐시를 비우고 즉시 재렌더를 요청한다', () => {
  const prim = new TpoPrimitive(null, { sessionInterval: '4h' });
  let updates = 0;
  prim.attached({ requestUpdate() { updates += 1; } });
  prim._adaptiveCache = { key: 'stale' };

  prim.setOptions({ sessionMode: 'kst', showMid: false });
  assert.equal(prim._adaptiveCache, null);
  assert.ok(updates >= 1);
});

test('U13-2: 명시적 짧은 세션(30m)과 자동 블록 조합 시 블록 길이가 세션 길이를 넘지 않도록 보정한다', () => {
  const start = 1700000000;
  // 15m chart bars would normally suggest 30m or 60m adaptive block
  const bars = [];
  for (let i = 0; i < 60; i++) {
    bars.push({
      time: start + i * 900,
      open: 100 + (i % 5),
      high: 102 + (i % 5),
      low: 99 + (i % 5),
      close: 101 + (i % 5),
      volume: 10,
    });
  }
  const ctrl = createTpoController({ session: '30m', blockMinutes: 'auto' });
  const result = ctrl.compute(bars, { session: '30m', blockMinutes: 'auto', chartBars: bars });
  assert.equal(result.effectiveSession, '30m');
  assert.ok(result.effectiveBlockMinutes <= 30, `effectiveBlockMinutes(${result.effectiveBlockMinutes}) <= 30`);
});

test('U13-3: 우측 경계를 넘는 라벨은 잘리지 않고 생략되며, 상단 안내 배너 영역과 라벨이 겹치지 않는다', () => {
  const plotW = 320;
  const plotH = 240;
  const { ctx } = makeRecordingCtx(plotW, plotH);

  const sessionNearRight = {
    startTime: 1000,
    endTime: 1600,
    high: 105,
    low: 95,
    poc: 100,
    vah: 103,
    val: 97,
    poorHigh: true,
    poorLow: true,
    rowSize: 1,
    levels: [
      { price: 95, count: 2, periods: [0, 1] },
      { price: 100, count: 4, periods: [0, 1, 2, 3] },
      { price: 105, count: 2, periods: [0, 1] },
    ],
  };

  // Session anchored at x = 326 (past plotW - 2): left labels would clip off right edge
  const rightStats = drawTpoProfiles(ctx, {
    sessions: [sessionNearRight],
    plotWidth: plotW,
    plotHeight: plotH,
    timeToX: (t) => (t === 1000 ? 326 : 360),
    priceToY: (p) => 220 - (p - 94) * 18,
    options: { showLabels: true, showPoorHighLow: true },
  });
  assert.equal(rightStats.sessionLayouts[0]?.placedLabels?.length ?? 0, 0);
  assert.ok((rightStats.sessionLayouts[0]?.omittedLabels?.length ?? 0) > 0);

  // Notice banner collision check: session near top-left where notice banner lives (y=10..34)
  const { ctx: ctx2 } = makeRecordingCtx(420, 260);
  const bannerStats = drawTpoProfiles(ctx2, {
    sessions: [sessionNearRight],
    plotWidth: 420,
    plotHeight: 260,
    timeToX: (t) => (t === 1000 ? 110 : 260),
    priceToY: (p) => {
      // Map session top (105) right into banner y=18
      return 18 + (105 - p) * 14;
    },
    options: {
      showLabels: true,
      showPoorHighLow: true,
      noticeText: '1m 차트에서 4h/30m 설정 적용 중',
    },
  });
  const placed = bannerStats.sessionLayouts[0]?.placedLabels ?? [];
  for (const lbl of placed) {
    const overlapsBanner = lbl.box.x1 < 320 && lbl.box.x2 > 8 && lbl.box.y1 < 38 && lbl.box.y2 > 6;
    assert.equal(overlapsBanner, false, `라벨 "${lbl.text}"가 상단 배너 영역과 겹치면 안 된다`);
  }
});

test('U13-4 & U13-5: 좁은 요약표에서 세션 타임스탬프가 겹치지 않고 고정 라벨 컬럼에 maxWidth가 적용된다', () => {
  const width = 480;
  const height = 260;
  const { ctx, texts } = makeRecordingCtx(width, height);
  const sessions = Array.from({ length: 6 }, (_, i) => ({
    startTime: 1700000000 + i * 14400,
    endTime: 1700000000 + (i + 1) * 14400,
    high: 105,
    low: 95,
    poc: 100,
    vah: 103,
    val: 97,
    totalTpo: 42,
    volume: 1200,
    rotationFactor: i % 2 === 0 ? 2 : -1,
    initialBalance: { high: 102, low: 98 },
    levels: [{ price: 100, count: 4, periods: [0, 1, 2, 3] }],
  }));

  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    width,
    height,
    timeToCoordinate: (t) => 10 + ((t - 1700000000) / 14400) * 56,
    labelColumnWidth: 74,
    minColWidth: 32,
    sessionMode: 'utc',
    timeframe: '4h',
  });

  assert.ok(layout.visibleColumns >= 2);

  // Session timestamp labels drawn in bottom session row must not overlap horizontally
  const sessionRowTexts = texts.filter((t) => /^\d{1,2}\/\d{1,2}\s+\d{2}:\d{2}$|^\d{2}:\d{2}$/.test(t.text));
  for (let i = 1; i < sessionRowTexts.length; i++) {
    const prev = sessionRowTexts[i - 1];
    const curr = sessionRowTexts[i];
    const prevRight = prev.x + prev.width / 2;
    const currLeft = curr.x - curr.width / 2;
    assert.ok(
      currLeft >= prevRight + 2,
      `세션 라벨 "${prev.text}"(${prevRight.toFixed(1)})와 "${curr.text}"(${currLeft.toFixed(1)})가 겹치면 안 된다`,
    );
  }

  // Fixed label column passes maxWidth so Korean labels never overflow narrow label column
  const rotLabel = texts.find((t) => t.text === '로테이션 팩터');
  assert.ok(rotLabel);
  assert.ok(Number.isFinite(rotLabel.maxWidth) && rotLabel.maxWidth <= 62);
});

test('U13-5: 좁은 화면에서 설정 팝오버 CSS와 안내 배너 캔버스 클리핑이 안전하게 유지된다', () => {
  const cssFile = readFileSync(resolve(repoRoot, 'src/tpo-settings.css'), 'utf8').trim();
  const jsFile = readFileSync(resolve(repoRoot, 'src/tpo-settings.js'), 'utf8');
  const m = jsFile.match(/const TPO_SETTINGS_CSS = `([\s\S]*?)`\.trim\(\);/);
  assert.ok(m, 'TPO_SETTINGS_CSS template must exist');
  assert.equal(m[1].trim(), cssFile, 'tpo-settings.css와 TPO_SETTINGS_CSS가 일치해야 한다');
  assert.match(cssFile, /min-width:\s*min\(340px,\s*92vw\)/);
  assert.match(cssFile, /\.tpo-settings-notice\s*\{[^}]*max-width:\s*100%[^}]*text-overflow:\s*ellipsis/s);

  const { ctx, texts, clips } = makeRecordingCtx(180, 120);
  drawTpoNoticeBanner(ctx, '매우 긴 TPO 안내 문구가 좁은 화면에서 박스 밖으로 넘치지 않아야 합니다', 180, 'dark');
  assert.equal(clips.length, 1);
  assert.equal(texts.length, 1);
  assert.ok(Number.isFinite(texts[0].maxWidth) && texts[0].maxWidth <= 180 - 24);
});

test('U13-6: 주기·종목 전환 시 stale seriesBars를 무시하고 data 로드 후 TPO를 재계산한다', () => {
  const wsCode = readFileSync(resolve(repoRoot, 'src/chart-workspace.js'), 'utf8');
  assert.match(wsCode, /tpoNeedsRefresh:\s*false/);
  assert.match(wsCode, /tpoSeriesStale:\s*false/);
  assert.match(wsCode, /state\.tpoNeedsRefresh\s*=\s*true;[\s\S]{0,80}state\.tpoSeriesStale\s*=\s*true;/);
  assert.match(wsCode, /state\.tpoSeriesStale\s*=\s*false;[\s\S]{0,120}state\.tpoNeedsRefresh \|\| state\.tpoSourceBars\.length === 0/);
  assert.match(wsCode, /function setTpoSessionMode[\s\S]{0,2000}syncCellBottomMargin\(widget,\s*state\)/);
});
