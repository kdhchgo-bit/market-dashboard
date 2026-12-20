import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEFAULT_TPO_SETTINGS,
  createTpoSettingsController,
  toTpoOptionsPatch,
} from '../src/tpo-settings.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';

class FakeEl {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this._text = '';
    this.value = '';
    this.checked = false;
    this.hidden = false;
    this.disabled = false;
    this.className = '';
    this.classList = {
      contains: (c) => this.className.split(/\s+/).includes(c),
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v ?? ''); }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'class') this.className = String(v);
    if (k === 'value') this.value = String(v);
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  remove() { this.parentNode?.removeChild(this); }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.children.length
      ? this.parentNode.children[idx + 1]
      : null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(evt) {
    const type = typeof evt === 'string' ? evt : evt?.type;
    const payload = typeof evt === 'string' ? { type, target: this } : { ...evt, target: evt?.target ?? this };
    for (const fn of [...(this.listeners.get(type) || [])]) fn(payload);
    return true;
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  querySelector(sel) {
    const all = this.querySelectorAll(sel);
    return all[0] || null;
  }
  querySelectorAll(sel) {
    const out = [];
    const match = (el) => {
      if (sel.startsWith('.')) return el.className.split(/\s+/).includes(sel.slice(1));
      const attrMatch = sel.match(/^([a-z0-9_-]*)\[([^\]=]+)="([^"]+)"\]$/i);
      if (attrMatch) {
        const [, tag, k, v] = attrMatch;
        if (tag && el.tagName !== tag.toUpperCase()) return false;
        return el.getAttribute(k) === v;
      }
      return el.tagName === sel.toUpperCase();
    };
    const walk = (node) => {
      for (const c of node.children) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

function makeFakeDoc() {
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new FakeEl(tag, doc); },
    addEventListener() {},
    removeEventListener() {},
    getElementById() { return null; },
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  return doc;
}

function makeRecordingCtx(width = 1000, height = 500) {
  const fillTexts = [];
  const strokes = [];
  let curPath = [];
  const ctx = {
    canvas: { width, height },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() { curPath = []; },
    moveTo(x, y) { curPath.push({ op: 'M', x, y }); },
    lineTo(x, y) { curPath.push({ op: 'L', x, y }); },
    rect() {},
    closePath() {},
    clip() {},
    fill() {},
    stroke() {
      if (curPath.length >= 2) {
        strokes.push({
          points: curPath.map((p) => ({ ...p })),
          strokeStyle: ctx.strokeStyle,
          lineWidth: ctx.lineWidth,
          globalAlpha: ctx.globalAlpha,
        });
      }
    },
    fillRect() {},
    strokeRect() {},
    strokeText() {},
    fillText(text, x, y) {
      fillTexts.push({ text: String(text), x, y });
    },
  };
  return { ctx, fillTexts, strokes };
}

test('V07-1: 세션 1d + KST + 블록 1h → 세부 설정 → 기본값 복원이 한 번에 4h/UTC/30m으로 복원된다', () => {
  const doc = makeFakeDoc();
  const host = doc.createElement('div');
  const legacySelect = doc.createElement('select');
  legacySelect.value = 'utc';
  host.appendChild(legacySelect);
  doc.body.appendChild(host);

  const wsState = {
    tpoSessionMode: 'utc',
    tpoOptions: toTpoOptionsPatch(DEFAULT_TPO_SETTINGS),
  };
  let ctrl = null;
  const emitActiveChange = () => {
    ctrl?.setSettings({
      ...wsState.tpoOptions,
      sessionMode: wsState.tpoSessionMode,
    }, { emit: false });
  };
  const workspace = {
    setTpoOptions(patch) {
      wsState.tpoOptions = { ...wsState.tpoOptions, ...patch };
      if (patch.sessionMode) wsState.tpoSessionMode = patch.sessionMode;
      emitActiveChange();
    },
    setTpoSessionMode(mode) {
      wsState.tpoSessionMode = mode;
      wsState.tpoOptions = { ...wsState.tpoOptions, sessionMode: mode };
      emitActiveChange();
    },
  };

  legacySelect.addEventListener('change', (evt) => {
    workspace.setTpoSessionMode(evt.target.value);
  });

  ctrl = createTpoSettingsController({
    anchorEl: legacySelect,
    sessionModeSelect: legacySelect,
    placement: 'after',
    onChange(next) {
      workspace.setTpoOptions(toTpoOptionsPatch(next));
    },
  });

  const sessionSel = ctrl.element.querySelector('select[data-setting="session"]');
  const modeSel = ctrl.element.querySelector('select[data-setting="sessionMode"]');
  const blockSel = ctrl.element.querySelector('select[data-setting="blockMinutes"]');
  const detailBtn = ctrl.element.querySelector('.tpo-settings-detail-btn');
  const resetBtn = ctrl.element.querySelector('button[data-action="reset"]');

  sessionSel.value = '1d';
  sessionSel.dispatchEvent('change');
  modeSel.value = 'kst';
  modeSel.dispatchEvent('change');
  blockSel.value = '60';
  blockSel.dispatchEvent('change');

  assert.equal(wsState.tpoOptions.session, '1d');
  assert.equal(wsState.tpoSessionMode, 'kst');
  assert.equal(wsState.tpoOptions.blockMinutes, 60);

  detailBtn.dispatchEvent('click');
  resetBtn.dispatchEvent('click');

  const after = ctrl.getSettings();
  assert.equal(after.session, '4h', '한 번 클릭으로 세션이 4h로 복원되어야 함');
  assert.equal(after.sessionMode, 'utc', '한 번 클릭으로 일간 기준이 utc로 복원되어야 함');
  assert.equal(after.blockMinutes, 30, '한 번 클릭으로 블록이 30m으로 복원되어야 함');
  assert.equal(wsState.tpoOptions.session, '4h', 'workspace 세션도 4h로 복원되어야 함');
  assert.equal(wsState.tpoSessionMode, 'utc', 'workspace 세션 기준도 utc로 복원되어야 함');
  assert.equal(wsState.tpoOptions.blockMinutes, 30, 'workspace 블록도 30m으로 복원되어야 함');
  assert.equal(legacySelect.value, 'utc');
});

test('V07-2: 15m/1h/2h 인접 세션에서 라벨이 선에서 멀리 떠다니거나 이전 세션과 겹치지 않는다', () => {
  const base = 1700000000;
  for (const [label, stepSec, pxPerSession] of [
    ['15m', 900, 85],
    ['1h', 3600, 100],
    ['2h', 7200, 110],
  ]) {
    const sessions = [];
    for (let i = 0; i < 4; i++) {
      const shift = (i % 2) * 3;
      sessions.push({
        startTime: base + i * stepSec,
        endTime: base + (i + 1) * stepSec,
        high: 110 + shift,
        low: 100 + shift,
        poc: 105 + shift,
        vah: 107 + shift,
        val: 103 + shift,
        poorHigh: true,
        poorLow: true,
        levels: Array.from({ length: 11 }, (_, k) => ({
          price: 100 + shift + k,
          periods: [0, 1, 2, 3, 4, 5].slice(0, k === 5 ? 6 : 4),
          count: k === 5 ? 6 : 4,
          isSinglePrint: false,
        })),
      });
    }

    const { ctx } = makeRecordingCtx(1000, 500);
    const stats = drawTpoProfiles(ctx, {
      sessions,
      plotWidth: 1000,
      plotHeight: 500,
      timeToX: (t) => 90 + ((t - base) / stepSec) * pxPerSession,
      priceToY: (p) => 380 - (p - 98) * 18,
      rowSize: 1,
      options: {
        showLabels: true,
        showPoorHighLow: true,
        autoBlockLetters: true,
      },
    });

    for (let i = 0; i < stats.sessionLayouts.length; i++) {
      const lay = stats.sessionLayouts[i];
      const prevLay = i > 0 ? stats.sessionLayouts[i - 1] : null;
      for (const lbl of lay.placedLabels) {
        assert.ok(
          Number.isFinite(lbl.anchorY),
          `${label} session ${i}: placedLabel must expose anchorY`,
        );
        const drift = Math.abs(lbl.y - lbl.anchorY);
        assert.ok(
          drift <= 30,
          `${label} session ${i}: label "${lbl.text}" drifted ${drift.toFixed(1)}px from its line`,
        );
        if (prevLay) {
          assert.ok(
            lbl.box.x1 >= prevLay.profileRight + 1,
            `${label} session ${i}: label "${lbl.text}" (x1=${lbl.box.x1.toFixed(1)}) overlapped prev session profileRight=${prevLay.profileRight.toFixed(1)}`,
          );
        }
      }
    }
  }
});

test('V07-3: 좁은 가격 범위에서 밀린 라벨은 선에 가깝게 유지되고 연결선을 그으며 기존 용어를 유지한다', () => {
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 102,
    low: 100,
    poc: 101,
    vah: 101.2,
    val: 100.8,
    poorHigh: true,
    poorLow: true,
    levels: [
      { price: 102, periods: [0, 1], count: 2, isSinglePrint: false },
      { price: 101, periods: [0, 1, 2], count: 3, isSinglePrint: false },
      { price: 100, periods: [0], count: 1, isSinglePrint: false },
    ],
  };

  const { ctx, fillTexts, strokes } = makeRecordingCtx(1000, 600);
  const stats = drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY: (p) => 300 - (p - 100) * 2,
    timeToX: (t) => 120 + (t - 1000) * 0.1,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: { showLabels: true, showPoorHighLow: true },
  });

  const placed = stats.sessionLayouts[0]?.placedLabels ?? [];
  assert.ok(placed.length >= 4, 'at least 4 labels should be placed');
  const poc = placed.find((l) => l.text === 'POC ▸');
  assert.ok(poc, 'POC ▸ label must preserve exact text');
  assert.ok(Math.abs(poc.y - poc.anchorY) <= 1.5, 'POC label must sit directly on its line');
  assert.equal(poc.hasConnector, false, 'Unshifted POC label does not need a connector');

  const shifted = placed.filter((l) => Math.abs(l.y - l.anchorY) > 1.5);
  assert.ok(shifted.length > 0, 'tightly stacked labels should have shifted labels');
  for (const lbl of shifted) {
    assert.ok(Math.abs(lbl.y - lbl.anchorY) <= 30, `shifted label "${lbl.text}" drifted too far`);
    assert.equal(lbl.hasConnector, true, `shifted label "${lbl.text}" must draw a connector line`);
    const matchedStroke = strokes.some((s) => {
      const p0 = s.points[0];
      const pLast = s.points[s.points.length - 1];
      return Math.abs(p0.y - lbl.y) <= 1.5 && Math.abs(pLast.y - lbl.anchorY) <= 1.5;
    });
    assert.ok(matchedStroke, `expected canvas connector stroke for shifted label "${lbl.text}"`);
  }

  const texts = fillTexts.map((t) => t.text);
  assert.ok(texts.includes('POC ▸'));
  assert.ok(texts.includes('VAH ▸'));
  assert.ok(texts.includes('VAL ▸'));
  assert.ok(texts.includes('미드 ▸'));
});

test('V07-4: setSettings(defaults, { emit: true })도 옛 값으로 덮이지 않으며 main.js가 tpoSettings 활성 시 중복 모드 리스너를 차단한다', () => {
  const doc = makeFakeDoc();
  const host = doc.createElement('div');
  const legacySelect = doc.createElement('select');
  legacySelect.value = 'utc';
  host.appendChild(legacySelect);
  doc.body.appendChild(host);

  const wsState = {
    tpoSessionMode: 'kst',
    tpoOptions: { ...toTpoOptionsPatch(DEFAULT_TPO_SETTINGS), session: '1d', sessionMode: 'kst', blockMinutes: 60 },
  };
  let ctrl = null;
  legacySelect.addEventListener('change', (evt) => {
    wsState.tpoSessionMode = evt.target.value;
    wsState.tpoOptions = { ...wsState.tpoOptions, sessionMode: evt.target.value };
    ctrl?.setSettings({ ...wsState.tpoOptions, sessionMode: wsState.tpoSessionMode }, { emit: false });
  });

  ctrl = createTpoSettingsController({
    anchorEl: legacySelect,
    sessionModeSelect: legacySelect,
    initialSettings: { session: '1d', sessionMode: 'kst', blockMinutes: 60 },
    onChange(next) {
      wsState.tpoOptions = toTpoOptionsPatch(next);
      wsState.tpoSessionMode = next.sessionMode;
      ctrl?.setSettings({ ...wsState.tpoOptions, sessionMode: wsState.tpoSessionMode }, { emit: false });
    },
  });

  ctrl.setSettings(DEFAULT_TPO_SETTINGS, { emit: true });
  assert.equal(ctrl.getSettings().session, '4h');
  assert.equal(ctrl.getSettings().sessionMode, 'utc');
  assert.equal(ctrl.getSettings().blockMinutes, 30);

  const mainSrc = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(
    mainSrc,
    /tpoSessionModeSelect\?\.addEventListener\('change',\s*event\s*=>\s*\{\s*if\s*\(tpoSettings\)\s*return;/,
    'main.js tpoSessionModeSelect change handler should defer to tpoSettings when mounted',
  );
});

test('V07-5: 아웃라인 모드(rowHeightPx < 2)에서도 다음 세션 라벨이 이전 세션 프로파일과 겹치지 않는다', () => {
  const base = 1700000000;
  const sessions = [0, 1].map((i) => ({
    startTime: base + i * 3600,
    endTime: base + (i + 1) * 3600,
    high: 200,
    low: 100,
    poc: 150 + i * 25,
    vah: 170 + i * 25,
    val: 130 + i * 25,
    levels: Array.from({ length: 101 }, (_, k) => ({
      price: 100 + k,
      periods: [0, 1, 2, 3, 4],
      count: 5,
    })),
  }));

  const { ctx } = makeRecordingCtx(800, 400);
  const stats = drawTpoProfiles(ctx, {
    sessions,
    plotWidth: 800,
    plotHeight: 400,
    timeToX: (t) => 100 + ((t - base) / 3600) * 50,
    priceToY: (p) => 350 - (p - 100) * 1.2, // rowHeightPx = 1.2 < 2 -> outline mode
    rowSize: 1,
    options: { showLabels: true },
  });

  assert.equal(stats.outlineSessions, 2);
  const s0 = stats.sessionLayouts[0];
  const s1 = stats.sessionLayouts[1];
  for (const lbl of s1.placedLabels) {
    assert.ok(
      lbl.box.x1 >= s0.profileRight + 1,
      `outline mode session 1 label "${lbl.text}" overlapped session 0 profile`,
    );
  }
});
