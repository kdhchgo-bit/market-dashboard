import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RESERVED_CHARS,
  extractSymbolSearchChar,
} from '../src/shortcuts-symbol-trigger.js';

test('단일 영문자 입력 시 대문자 1글자를 반환한다', () => {
  assert.equal(extractSymbolSearchChar({ key: 'a' }), 'A');
  assert.equal(extractSymbolSearchChar({ key: 'Z', shiftKey: true }), 'Z');
  assert.equal(extractSymbolSearchChar({ key: 'b', code: 'KeyB' }), 'B');
});

test('event.key가 비영문/미지정이어도 KeyA~KeyZ 코드면 대문자로 매핑한다', () => {
  assert.equal(extractSymbolSearchChar({ code: 'KeyN' }), 'N');
  assert.equal(extractSymbolSearchChar({ key: 'ㅁ', code: 'KeyA' }), 'A');
  assert.equal(extractSymbolSearchChar({ key: 'Unidentified', code: 'KeyQ' }), 'Q');
});

test('수식키, IME 조합, defaultPrevented 시 null을 반환한다', () => {
  assert.equal(extractSymbolSearchChar({ key: 'a', ctrlKey: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a', metaKey: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a', altKey: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a', isComposing: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a', keyCode: 229 }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a', defaultPrevented: true }), null);
});

test('입력창 포커스, 모달 열림, 빠른 주기 팝업 열림 상태면 null을 반환한다', () => {
  assert.equal(extractSymbolSearchChar({ key: 'a' }, { isTextInput: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a' }, { isModalOpen: true }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a' }, { isQuickIntervalOpen: true }), null);
});

test('기본 예약 주기 문자(D, W, M, S)는 제외하고 null을 반환한다', () => {
  assert.deepEqual([...DEFAULT_RESERVED_CHARS].sort(), ['D', 'M', 'S', 'W']);
  for (const ch of ['d', 'D', 'w', 'W', 'm', 'M', 's', 'S']) {
    assert.equal(extractSymbolSearchChar({ key: ch }), null);
  }
  assert.equal(extractSymbolSearchChar({ code: 'KeyD' }), null);
  assert.equal(extractSymbolSearchChar({ key: 'a' }), 'A');
});

test('reservedChars 옵션으로 예약 문자를 커스터마이징할 수 있다', () => {
  assert.equal(
    extractSymbolSearchChar({ key: 'h' }, { reservedChars: ['D', 'W', 'M', 'S', 'h'] }),
    null,
  );
  assert.equal(
    extractSymbolSearchChar({ key: 'd' }, { reservedChars: new Set(['X']) }),
    'D',
  );
  assert.equal(
    extractSymbolSearchChar({ key: 'x' }, { reservedChars: 'xyz' }),
    null,
  );
  assert.equal(
    extractSymbolSearchChar({ key: 'd' }, { reservedChars: [] }),
    'D',
  );
});

test('영문자가 아닌 키나 잘못된 이벤트 입력은 null을 반환한다', () => {
  assert.equal(extractSymbolSearchChar(null), null);
  assert.equal(extractSymbolSearchChar(undefined), null);
  assert.equal(extractSymbolSearchChar({ key: '1', code: 'Digit1' }), null);
  assert.equal(extractSymbolSearchChar({ key: 'Enter', code: 'Enter' }), null);
  assert.equal(extractSymbolSearchChar({ key: 'Escape', code: 'Escape' }), null);
  assert.equal(extractSymbolSearchChar({ key: ' ', code: 'Space' }), null);
  assert.equal(extractSymbolSearchChar({ key: 'F1', code: 'F1' }), null);
  assert.equal(extractSymbolSearchChar({ key: '/', code: 'Slash' }), null);
});
