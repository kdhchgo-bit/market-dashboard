import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_SETTINGS,
  TPO_SETTINGS_KEY,
  normalizeTpoSettings,
  loadTpoSettings,
  saveTpoSettings,
  createTpoSettingsController,
} from '../src/tpo-settings.js';

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeDom({ withRemove = true } = {}) {
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      if (withRemove) {
        this.remove = () => {
          this.parentNode?.removeChild(this);
        };
      }
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }

    get className() {
      return this.attributes.get('class') ?? '';
    }

    set className(val) {
      this.attributes.set('class', String(val || ''));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'hidden') this.hidden = true;
      if (name === 'value') this.value = str;
      if (name === 'id') this.id = str;
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(newNode, referenceNode) {
      if (!referenceNode) return this.appendChild(newNode);
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
      const idx = this.children.indexOf(referenceNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    addEventListener(type, handler) {
      if (!this.listeners.has(type)) {
        this.listeners.set(type, new Set());
      }
      this.listeners.get(type).add(handler);
    }

    removeEventListener(type, handler) {
      this.listeners.get(type)?.delete(handler);
    }

    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      const set = this.listeners.get(evt.type);
      if (!set) return true;
      for (const handler of [...set]) {
        handler.call(this, evt);
      }
      return true;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const results = [];
      const attrMatch = selector.match(/^([a-z0-9-]+)?\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
      const visit = (node) => {
        for (const child of node.children) {
          if (attrMatch) {
            const [, tag, attr, val] = attrMatch;
            const tagOk = !tag || child.tagName === tag.toUpperCase();
            const attrOk = val !== undefined
              ? child.getAttribute(attr) === val
              : child.hasAttribute(attr);
            if (tagOk && attrOk) results.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  const doc = {
    head: null,
    body: null,
    elementsById: new Map(),
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.elementsById.get(id) ?? null;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

test('normalizeTpoSettings: 음수·0·NaN·비정상 rowSize 및 지원 외 session/sessionMode/blockMinutes 정규화', () => {
  for (const badRowSize of [-10, -0.001, 0, NaN, Infinity, -Infinity, '-5', 'abc', null, undefined]) {
    const res = normalizeTpoSettings({ rowSize: badRowSize });
    assert.equal(res.rowSize, DEFAULT_TPO_SETTINGS.rowSize, `rowSize=${String(badRowSize)}`);
  }

  assert.equal(normalizeTpoSettings({ rowSize: 0.25 }).rowSize, 0.25);
  assert.equal(normalizeTpoSettings({ rowSize: '12.5' }).rowSize, 12.5);

  for (const badSession of ['15m', '2d', '1y', '', '   ', null, 123]) {
    assert.equal(normalizeTpoSettings({ session: badSession }).session, DEFAULT_TPO_SETTINGS.session);
  }
  assert.equal(normalizeTpoSettings({ session: ' 1D ' }).session, '1d');
  assert.equal(normalizeTpoSettings({ sessionLength: '8H' }).session, '8h');

  for (const badMode of ['est', 'gmt', '', null, 9]) {
    assert.equal(normalizeTpoSettings({ sessionMode: badMode }).sessionMode, DEFAULT_TPO_SETTINGS.sessionMode);
  }
  assert.equal(normalizeTpoSettings({ sessionMode: ' KST ' }).sessionMode, 'kst');

  for (const badBlock of [10, 45, 120, -30, 0, '2h', 'abc', null]) {
    assert.equal(normalizeTpoSettings({ blockMinutes: badBlock }).blockMinutes, DEFAULT_TPO_SETTINGS.blockMinutes);
  }
  assert.equal(normalizeTpoSettings({ blockMinutes: '1h' }).blockMinutes, 60);
  assert.equal(normalizeTpoSettings({ blockMinutes: '60m' }).blockMinutes, 60);
  assert.equal(normalizeTpoSettings({ blockLength: '15m' }).blockMinutes, 15);
  assert.equal(normalizeTpoSettings({ blockMinutes: '5' }).blockMinutes, 5);

  assert.equal(normalizeTpoSettings({ rowSizeMode: 'fixed' }).rowSizeMode, 'auto');
  assert.equal(normalizeTpoSettings({ rowSizeMode: ' MANUAL ' }).rowSizeMode, 'manual');

  const nonBool = normalizeTpoSettings({
    showInitialBalance: 'false',
    fillValueArea: 0,
    showNakedPoc: 1,
    showSummaryTable: null,
  });
  assert.equal(nonBool.showInitialBalance, DEFAULT_TPO_SETTINGS.showInitialBalance);
  assert.equal(nonBool.fillValueArea, DEFAULT_TPO_SETTINGS.fillValueArea);
  assert.equal(nonBool.showNakedPoc, DEFAULT_TPO_SETTINGS.showNakedPoc);
  assert.equal(nonBool.showSummaryTable, DEFAULT_TPO_SETTINGS.showSummaryTable);

  for (const nonObj of [null, undefined, [], '1d', 42]) {
    assert.deepEqual(normalizeTpoSettings(nonObj), DEFAULT_TPO_SETTINGS);
  }
});

test('loadTpoSettings / saveTpoSettings: 작업공간 저장·복원 및 손상·예외 storage 방어', () => {
  const storage = createFakeStorage();

  assert.deepEqual(loadTpoSettings(null), DEFAULT_TPO_SETTINGS);
  assert.deepEqual(loadTpoSettings({}), DEFAULT_TPO_SETTINGS);

  const saved = saveTpoSettings({
    session: '1d',
    sessionMode: 'KST',
    blockMinutes: '15m',
    rowSizeMode: 'manual',
    rowSize: 25,
    showInitialBalance: false,
    fillValueArea: false,
    showNakedPoc: true,
    showSummaryTable: false,
  }, storage);

  assert.deepEqual(saved, {
    session: '1d',
    sessionMode: 'kst',
    blockMinutes: 15,
    rowSizeMode: 'manual',
    rowSize: 25,
    showInitialBalance: false,
    fillValueArea: false,
    showNakedPoc: true,
    showSummaryTable: false,
  });

  const restored = loadTpoSettings(storage);
  assert.deepEqual(restored, saved);

  // 손상된 JSON 또는 부분 잘못된 값이 저장된 경우 복원 시 안전하게 폴백/정규화
  storage.setItem(TPO_SETTINGS_KEY, '{broken-json');
  assert.deepEqual(loadTpoSettings(storage), DEFAULT_TPO_SETTINGS);

  storage.setItem(TPO_SETTINGS_KEY, JSON.stringify({
    session: 'invalid',
    sessionMode: 'kst',
    blockMinutes: 999,
    rowSize: -50,
  }));
  assert.deepEqual(loadTpoSettings(storage), {
    ...DEFAULT_TPO_SETTINGS,
    sessionMode: 'kst',
  });

  // getItem / setItem 예외 발생 시 크래시 없이 기본값/정규화 값 반환
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadTpoSettings(throwingStorage), DEFAULT_TPO_SETTINGS);
  const normalized = saveTpoSettings({ session: '1w', rowSize: -1 }, throwingStorage);
  assert.equal(normalized.session, '1w');
  assert.equal(normalized.rowSize, DEFAULT_TPO_SETTINGS.rowSize);
});

test('#tpo-session-mode 양방향 동기화: 초기 흡수, UI->레거시, 레거시->UI, setSettings(emit)', () => {
  const doc = createFakeDom();
  const anchor = doc.createElement('div');
  doc.body.appendChild(anchor);

  const legacySelect = doc.createElement('select');
  legacySelect.setAttribute('id', 'tpo-session-mode');
  legacySelect.value = 'kst';
  doc.elementsById.set('tpo-session-mode', legacySelect);

  let legacyChangeEvents = 0;
  legacySelect.addEventListener('change', () => {
    legacyChangeEvents += 1;
  });

  const changes = [];
  const storage = createFakeStorage();
  const ctrl = createTpoSettingsController({
    anchorEl: anchor,
    storage,
    onChange: (next) => changes.push(next),
  });

  // 초기 흡수: hidden + data-tpo-absorbed + kst 반영
  assert.equal(legacySelect.hidden, true);
  assert.equal(legacySelect.getAttribute('data-tpo-absorbed'), 'true');
  assert.equal(ctrl.getSettings().sessionMode, 'kst');

  const uiModeSelect = ctrl.element.querySelector('[data-setting="sessionMode"]');
  assert.equal(uiModeSelect.value, 'kst');

  // 1) UI select 변경 -> legacySelect 값 동기화 + change 이벤트 1회 발생 + storage/onChange 반영
  uiModeSelect.value = 'utc';
  uiModeSelect.dispatchEvent('change');

  assert.equal(ctrl.getSettings().sessionMode, 'utc');
  assert.equal(legacySelect.value, 'utc');
  assert.equal(legacyChangeEvents, 1);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].sessionMode, 'utc');
  assert.equal(loadTpoSettings(storage).sessionMode, 'utc');

  // 2) legacySelect 외부 변경 -> UI select 동기화 + storage/onChange 반영 (무한 루프 없음)
  legacySelect.value = 'kst';
  legacySelect.dispatchEvent('change');

  assert.equal(ctrl.getSettings().sessionMode, 'kst');
  assert.equal(uiModeSelect.value, 'kst');
  assert.equal(legacyChangeEvents, 2); // dispatchEvent 1회만 추가
  assert.equal(changes.length, 2);
  assert.equal(changes[1].sessionMode, 'kst');
  assert.equal(loadTpoSettings(storage).sessionMode, 'kst');

  // 3) legacySelect에 잘못된 값 들어온 뒤 change -> utc 정규화
  legacySelect.value = 'invalid-tz';
  legacySelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().sessionMode, 'utc');
  assert.equal(uiModeSelect.value, 'utc');
  assert.equal(changes.length, 3);

  // 4) setSettings({ emit: false }) -> legacySelect.value는 동기화되나 change 이벤트/onChange 미발생
  ctrl.setSettings({ sessionMode: 'kst' }, { emit: false });
  assert.equal(legacySelect.value, 'kst');
  assert.equal(legacyChangeEvents, 3);
  assert.equal(changes.length, 3);

  // 5) setSettings({ emit: true })로 sessionMode 변경 시 legacySelect change 이벤트 + onChange 발생
  ctrl.setSettings({ sessionMode: 'utc' }, { emit: true });
  assert.equal(legacySelect.value, 'utc');
  assert.equal(legacyChangeEvents, 4);
  assert.equal(changes.length, 4);

  ctrl.destroy();
});

test('destroy() 정리: ref-count <style> 공유·감소·완전 제거, 중복 destroy 방어 및 이후 no-op', () => {
  const doc = createFakeDom({ withRemove: false });
  const anchor1 = doc.createElement('div');
  const anchor2 = doc.createElement('div');
  doc.body.appendChild(anchor1);
  doc.body.appendChild(anchor2);

  const legacySelect = doc.createElement('select');
  legacySelect.value = 'utc';

  const changes = [];
  const storage = createFakeStorage();

  const ctrl1 = createTpoSettingsController({
    anchorEl: anchor1,
    sessionModeSelect: legacySelect,
    storage,
    onChange: (next) => changes.push(next),
  });
  let styleEl = doc.head.querySelector('style[data-tpo-settings-style]');
  assert.ok(styleEl);
  assert.equal(styleEl.getAttribute('data-tpo-settings-style'), '1');

  const ctrl2 = createTpoSettingsController({
    anchorEl: anchor2,
    storage,
  });
  assert.equal(doc.head.children.length, 1);
  assert.equal(styleEl.getAttribute('data-tpo-settings-style'), '2');

  // ctrl1 destroy -> DOM에서 root1 제거, style ref-count 2 -> 1 유지
  ctrl1.destroy();
  assert.equal(anchor1.children.length, 0);
  assert.equal(doc.head.children.length, 1);
  assert.equal(styleEl.getAttribute('data-tpo-settings-style'), '1');

  // ctrl1 중복 destroy -> ref-count 추가 감소 없음
  ctrl1.destroy();
  assert.equal(doc.head.children.length, 1);
  assert.equal(styleEl.getAttribute('data-tpo-settings-style'), '1');

  // destroy 이후 이벤트/메서드 호출은 no-op
  const sessionSelect = ctrl1.element.querySelector('[data-setting="session"]');
  sessionSelect.value = '1w';
  sessionSelect.dispatchEvent('change');
  legacySelect.value = 'kst';
  legacySelect.dispatchEvent('change');
  ctrl1.show();
  assert.equal(ctrl1.isVisible(), false);
  ctrl1.setSettings({ session: '1d' }, { emit: true });
  assert.equal(changes.length, 0);

  // ctrl2 destroy -> DOM에서 root2 제거, style ref-count 0 -> <style> 제거
  ctrl2.destroy();
  assert.equal(anchor2.children.length, 0);
  assert.equal(doc.head.children.length, 0);
});
