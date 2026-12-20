import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createShortcutManager,
  normalizeKeyEvent,
} from '../src/shortcuts.js';
import {
  DEFAULT_RESERVED_CHARS,
  extractSymbolSearchChar,
} from '../src/shortcuts-symbol-trigger.js';

/**
 * 표준 한글 2벌식 자판 전체 알파벳(KeyA~KeyZ) 매핑 테이블
 */
const DUBEOLSIK_MATRIX = [
  { code: 'KeyQ', letter: 'Q', hangul: 'ㅂ', shiftHangul: 'ㅃ' },
  { code: 'KeyW', letter: 'W', hangul: 'ㅈ', shiftHangul: 'ㅉ' },
  { code: 'KeyE', letter: 'E', hangul: 'ㄷ', shiftHangul: 'ㄸ' },
  { code: 'KeyR', letter: 'R', hangul: 'ㄱ', shiftHangul: 'ㄲ' },
  { code: 'KeyT', letter: 'T', hangul: 'ㅅ', shiftHangul: 'ㅆ' },
  { code: 'KeyY', letter: 'Y', hangul: 'ㅛ', shiftHangul: 'ㅛ' },
  { code: 'KeyU', letter: 'U', hangul: 'ㅕ', shiftHangul: 'ㅕ' },
  { code: 'KeyI', letter: 'I', hangul: 'ㅑ', shiftHangul: 'ㅑ' },
  { code: 'KeyO', letter: 'O', hangul: 'ㅐ', shiftHangul: 'ㅒ' },
  { code: 'KeyP', letter: 'P', hangul: 'ㅔ', shiftHangul: 'ㅖ' },
  { code: 'KeyA', letter: 'A', hangul: 'ㅁ', shiftHangul: 'ㅁ' },
  { code: 'KeyS', letter: 'S', hangul: 'ㄴ', shiftHangul: 'ㄴ' },
  { code: 'KeyD', letter: 'D', hangul: 'ㅇ', shiftHangul: 'ㅇ' },
  { code: 'KeyF', letter: 'F', hangul: 'ㄹ', shiftHangul: 'ㄹ' },
  { code: 'KeyG', letter: 'G', hangul: 'ㅎ', shiftHangul: 'ㅎ' },
  { code: 'KeyH', letter: 'H', hangul: 'ㅗ', shiftHangul: 'ㅗ' },
  { code: 'KeyJ', letter: 'J', hangul: 'ㅓ', shiftHangul: 'ㅓ' },
  { code: 'KeyK', letter: 'K', hangul: 'ㅏ', shiftHangul: 'ㅏ' },
  { code: 'KeyL', letter: 'L', hangul: 'ㅣ', shiftHangul: 'ㅣ' },
  { code: 'KeyZ', letter: 'Z', hangul: 'ㅋ', shiftHangul: 'ㅋ' },
  { code: 'KeyX', letter: 'X', hangul: 'ㅌ', shiftHangul: 'ㅌ' },
  { code: 'KeyC', letter: 'C', hangul: 'ㅊ', shiftHangul: 'ㅊ' },
  { code: 'KeyV', letter: 'V', hangul: 'ㅍ', shiftHangul: 'ㅍ' },
  { code: 'KeyB', letter: 'B', hangul: 'ㅠ', shiftHangul: 'ㅠ' },
  { code: 'KeyN', letter: 'N', hangul: 'ㅜ', shiftHangul: 'ㅜ' },
  { code: 'KeyM', letter: 'M', hangul: 'ㅡ', shiftHangul: 'ㅡ' },
];

const BY_LETTER = new Map(DUBEOLSIK_MATRIX.map((entry) => [entry.letter, entry]));

const ALT_SHORTCUT_CASES = [
  { letter: 'T', action: 'tool.trendLine' },
  { letter: 'H', action: 'tool.horizontalLine' },
  { letter: 'V', action: 'tool.verticalLine' },
  { letter: 'C', action: 'tool.crossLine' },
  { letter: 'R', action: 'scale.reset' },
  { letter: 'A', action: 'scale.toggleAuto' },
  { letter: 'L', action: 'scale.toggleLog' },
  { letter: 'P', action: 'scale.togglePercent' },
  { letter: 'I', action: 'scale.invert' },
  { letter: 'F', action: 'tool.fibRetracement' },
  { letter: 'M', action: 'tool.toggleMagnet' },
  { letter: 'B', action: 'tool.rectangle' },
  { letter: 'X', action: 'tool.text' },
  { letter: 'D', action: 'tool.brush' },
  { letter: 'E', action: 'tool.eraser' },
];

const CTRL_SHORTCUT_CASES = [
  { letter: 'K', action: 'symbol.search' },
  { letter: 'Z', action: 'chart.undo' },
  { letter: 'Y', action: 'chart.redo' },
  { letter: 'S', action: 'workspace.save' },
  { letter: 'B', action: 'panel.toggleRight' },
  { letter: 'J', action: 'panel.toggleBottom' },
];

const SHIFT_MOD_SHORTCUT_CASES = [
  { letter: 'Z', ctrlKey: true, shiftKey: true, action: 'chart.redo' },
  { letter: 'S', altKey: true, shiftKey: true, action: 'chart.screenshot' },
  { letter: 'F', altKey: true, shiftKey: true, action: 'overlay.toggleFootprint' },
  { letter: 'T', altKey: true, shiftKey: true, action: 'overlay.toggleTpo' },
  { letter: 'H', altKey: true, shiftKey: true, action: 'overlay.toggleHeatmap' },
];

function makeKeyEvent(overrides = {}) {
  let prevented = false;
  return {
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      this.defaultPrevented = true;
    },
    get wasPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

test('한글 2벌식 전체 자모(KeyA~KeyZ)에서 normalizeKeyEvent가 event.code 기준으로 영문 소문자로 정규화한다', () => {
  for (const { code, letter, hangul, shiftHangul } of DUBEOLSIK_MATRIX) {
    const plain = normalizeKeyEvent({ key: hangul, code });
    assert.deepEqual(plain, {
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      key: letter.toLowerCase(),
      signature: letter.toLowerCase(),
    });

    const withAlt = normalizeKeyEvent({ key: hangul, code, altKey: true });
    assert.equal(withAlt.signature, `Alt+${letter.toLowerCase()}`);

    const withCtrl = normalizeKeyEvent({ key: hangul, code, ctrlKey: true });
    assert.equal(withCtrl.signature, `Ctrl+${letter.toLowerCase()}`);

    const withShift = normalizeKeyEvent({ key: shiftHangul, code, shiftKey: true });
    assert.equal(withShift.signature, `Shift+${letter.toLowerCase()}`);
  }
});

test('한글 2벌식 상태에서 Alt+T/H/V/C/R/A/L/P/I/F/M/B/X/D/E 단축키가 모두 정상 동작한다', () => {
  const calls = [];
  const actions = Object.fromEntries(
    ALT_SHORTCUT_CASES.map(({ action }) => [action, () => calls.push(action)]),
  );
  const manager = createShortcutManager({ actions });

  for (const { letter, action } of ALT_SHORTCUT_CASES) {
    const entry = BY_LETTER.get(letter);
    assert.ok(entry, `매트릭스 누락: ${letter}`);

    const event = makeKeyEvent({
      key: entry.hangul,
      code: entry.code,
      altKey: true,
    });
    const handled = manager.handleKeyDown(event);
    assert.equal(handled, true, `Alt+${letter} (${entry.hangul}) 처리 실패`);
    assert.equal(event.wasPrevented, true, `Alt+${letter} preventDefault 미호출`);
  }

  assert.deepEqual(
    calls,
    ALT_SHORTCUT_CASES.map((c) => c.action),
  );
});

test('한글 2벌식 상태에서 Ctrl+K/Z/Y/S/B/J 단축키가 모두 정상 동작한다', () => {
  const calls = [];
  const actions = Object.fromEntries(
    CTRL_SHORTCUT_CASES.map(({ action }) => [action, () => calls.push(action)]),
  );
  const manager = createShortcutManager({ actions });

  for (const { letter, action } of CTRL_SHORTCUT_CASES) {
    const entry = BY_LETTER.get(letter);
    assert.ok(entry, `매트릭스 누락: ${letter}`);

    const event = makeKeyEvent({
      key: entry.hangul,
      code: entry.code,
      ctrlKey: true,
    });
    const handled = manager.handleKeyDown(event);
    assert.equal(handled, true, `Ctrl+${letter} (${entry.hangul}) 처리 실패`);
    assert.equal(event.wasPrevented, true, `Ctrl+${letter} preventDefault 미호출`);
  }

  assert.deepEqual(
    calls,
    CTRL_SHORTCUT_CASES.map((c) => c.action),
  );
});

test('한글 2벌식 상태에서 Ctrl+Shift+Z, Alt+Shift+S/F/T/H 조합 단축키도 정상 동작한다', () => {
  const calls = [];
  const actions = {};
  for (const { action } of SHIFT_MOD_SHORTCUT_CASES) {
    actions[action] = () => calls.push(action);
  }
  const manager = createShortcutManager({ actions });

  for (const item of SHIFT_MOD_SHORTCUT_CASES) {
    const entry = BY_LETTER.get(item.letter);
    const event = makeKeyEvent({
      key: entry.shiftHangul,
      code: entry.code,
      ctrlKey: Boolean(item.ctrlKey),
      altKey: Boolean(item.altKey),
      shiftKey: Boolean(item.shiftKey),
    });
    const handled = manager.handleKeyDown(event);
    assert.equal(handled, true, `Shift 조합 ${item.letter} (${entry.shiftHangul}) 처리 실패`);
    assert.equal(event.wasPrevented, true);
  }

  assert.deepEqual(
    calls,
    SHIFT_MOD_SHORTCUT_CASES.map((c) => c.action),
  );
});

test('한글 자판에서 Process/Unidentified 키가 전달되어도 event.code로 단축키가 매칭된다', () => {
  let triggered = 0;
  const manager = createShortcutManager({
    actions: {
      'tool.trendLine': () => {
        triggered += 1;
      },
      'symbol.search': () => {
        triggered += 1;
      },
    },
  });

  assert.equal(
    manager.handleKeyDown(makeKeyEvent({ key: 'Process', code: 'KeyT', altKey: true })),
    true,
  );
  assert.equal(
    manager.handleKeyDown(makeKeyEvent({ key: 'Unidentified', code: 'KeyK', ctrlKey: true })),
    true,
  );
  assert.equal(triggered, 2);
});

test('한글 2벌식 자판 전체 매트릭스에서 영문자 종목검색 트리거가 예약 키(D/W/M/S)를 제외하고 정상 추출된다', () => {
  for (const { code, letter, hangul, shiftHangul } of DUBEOLSIK_MATRIX) {
    const plainResult = extractSymbolSearchChar({ key: hangul, code });
    const shiftResult = extractSymbolSearchChar({
      key: shiftHangul,
      code,
      shiftKey: true,
    });
    const processResult = extractSymbolSearchChar({ key: 'Process', code });

    if (DEFAULT_RESERVED_CHARS.has(letter)) {
      assert.equal(plainResult, null, `예약 키 ${letter}(${hangul})는 null이어야 함`);
      assert.equal(shiftResult, null, `예약 키 Shift+${letter}(${shiftHangul})는 null이어야 함`);
      assert.equal(processResult, null, `예약 키 Process+${code}는 null이어야 함`);
    } else {
      assert.equal(plainResult, letter, `${hangul}(${code}) -> ${letter}`);
      assert.equal(shiftResult, letter, `Shift+${shiftHangul}(${code}) -> ${letter}`);
      assert.equal(processResult, letter, `Process(${code}) -> ${letter}`);
    }
  }
});

test('IME 조합 중(isComposing=true 또는 keyCode=229)에는 단축키와 종목검색 트리거가 모두 차단된다', () => {
  let actionCount = 0;
  const manager = createShortcutManager({
    actions: {
      'tool.trendLine': () => {
        actionCount += 1;
      },
      'symbol.search': () => {
        actionCount += 1;
      },
    },
  });

  for (const entry of DUBEOLSIK_MATRIX) {
    assert.equal(
      manager.handleKeyDown(
        makeKeyEvent({ key: entry.hangul, code: entry.code, altKey: true, isComposing: true }),
      ),
      false,
    );
    assert.equal(
      manager.handleKeyDown(
        makeKeyEvent({ key: entry.hangul, code: entry.code, ctrlKey: true, keyCode: 229 }),
      ),
      false,
    );
    assert.equal(
      extractSymbolSearchChar({ key: entry.hangul, code: entry.code, isComposing: true }),
      null,
    );
    assert.equal(
      extractSymbolSearchChar({ key: entry.hangul, code: entry.code, keyCode: 229 }),
      null,
    );
  }

  assert.equal(actionCount, 0);
});
