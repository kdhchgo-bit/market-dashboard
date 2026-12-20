import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_TPO_SETTINGS,
  bindTpoSettingsButton,
  normalizeTpoSettings,
  toTpoOptionsPatch,
} from '../src/tpo-settings.js';
import { DESK_BAR_ICON_MAP } from '../src/tv-ui-icons.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function makeEl() {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  return {
    hidden: false,
    classList: {
      contains: (name) => classes.has(name),
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    querySelector: () => null,
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    click() { for (const fn of listeners.get('click') ?? []) fn(); },
  };
}

function setup() {
  const button = makeEl();
  const element = makeEl();
  element.hidden = true;
  const controller = {
    element,
    show() { element.hidden = false; },
    hide() { element.hidden = true; },
    isVisible: () => !element.hidden,
  };
  return { button, element, toggle: bindTpoSettingsButton(button, controller) };
}

test('TPO 설정 버튼은 TPO가 켜졌을 때만 보이고 창은 눌러야 열린다', () => {
  const { button, element, toggle } = setup();
  toggle.sync(false);
  assert.equal(button.hidden, true);

  toggle.sync(true);
  assert.equal(button.hidden, false);
  assert.equal(element.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  button.click();
  assert.equal(element.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');

  // 상태 갱신(설정 변경, 작업공간 복원)은 열린 창을 닫지 않는다.
  toggle.sync(true);
  assert.equal(element.hidden, false);

  button.click();
  assert.equal(element.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  button.click();
  toggle.sync(false);
  assert.equal(button.hidden, true);
  assert.equal(element.hidden, true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  toggle.sync(true);
  assert.equal(element.hidden, true, 'TPO를 다시 켜도 창은 닫힌 상태');
});

test('접힌 설정 창은 TPO 설정 버튼으로 펼친다', () => {
  const { button, element, toggle } = setup();
  toggle.sync(true);
  button.click();
  element.classList.add('is-tool-collapsed');
  element.click();
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  button.click();
  assert.equal(element.hidden, false);
  assert.equal(element.classList.contains('is-tool-collapsed'), false);
  assert.equal(element.getAttribute('data-user-toggled'), '1');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
});

test('설정 컨트롤러가 없으면 버튼은 숨겨진 채로 남는다', () => {
  const button = makeEl();
  const toggle = bindTpoSettingsButton(button, null);
  toggle.sync(true);
  assert.equal(button.hidden, true);
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('기본값 복원 결과도 모든 확장 항목이 TPO 옵션 패치에 담긴다', () => {
  const patch = { ...toTpoOptionsPatch(normalizeTpoSettings(DEFAULT_TPO_SETTINGS)) };
  assert.equal(patch.colorScheme, 'gradient');
  assert.equal(patch.valueAreaPct, 70);
  assert.equal(patch.showPoc, true);
  assert.equal(patch.dimCandles, true);
  assert.ok(Array.isArray(patch.tableRows));
});

test('상단 바 마크업, 접힘 순서, 아이콘, 스타일, main.js 연결', () => {
  const html = read('index.html');
  assert.match(html, /id="tpo" [^\n]*\n\s*<button type="button" id="tpo-options" hidden aria-expanded="false"/);
  assert.match(read('src/panel-manager.js'), /'footprint-options',\s*'tpo-options',\s*'tpo',/);
  assert.equal(DESK_BAR_ICON_MAP['tpo-options'], 'sliders');
  assert.match(read('src/tv-theme.css'), /\.desk-bar #tpo-options/);
  const main = read('src/main.js');
  assert.match(main, /bindTpoSettingsButton\(tpoOptionsButton, tpoSettings\)/);
  assert.match(main, /setTpoOptions\?\.\(toTpoOptionsPatch\(next\)\)/);
  assert.doesNotMatch(main, /tpoSettings\.show\(\)/);
});
