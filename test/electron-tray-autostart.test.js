import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrayManager, syncAutoStart } from '../electron/tray-log.mjs';

function createMockTrayHarness(overrides = {}) {
  const listeners = new Map();
  const calls = {
    toolTips: [],
    menus: [],
    builtTemplates: [],
    createdBuffers: [],
    destroys: 0,
    opens: 0,
    openDataDirs: 0,
    quits: 0,
    firstHides: 0,
  };

  class MockTray {
    constructor(image) {
      this.image = image;
    }
    setToolTip(text) {
      calls.toolTips.push(text);
    }
    setContextMenu(menu) {
      calls.menus.push(menu);
    }
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(handler);
    }
    destroy() {
      calls.destroys += 1;
    }
  }

  const nativeImage = {
    createFromBuffer(buf) {
      calls.createdBuffers.push(buf);
      return { buf };
    },
  };

  const Menu = {
    buildFromTemplate(template) {
      calls.builtTemplates.push(template);
      return { template };
    },
  };

  const manager = createTrayManager({
    Tray: MockTray,
    Menu,
    nativeImage,
    onOpen: () => {
      calls.opens += 1;
    },
    onOpenDataDir: () => {
      calls.openDataDirs += 1;
    },
    onQuit: () => {
      calls.quits += 1;
    },
    onFirstHide: () => {
      calls.firstHides += 1;
    },
    ...overrides,
  });

  function emit(event) {
    for (const handler of listeners.get(event) ?? []) {
      handler();
    }
  }

  return { manager, calls, emit };
}

test('createTrayManager: notifyHiddenOnce fires OS notification only on first hide and preserves per-session once-only semantics across reopen/hide cycles', () => {
  const notifications = [];
  class MockNotification {
    static isSupported() {
      return true;
    }
    constructor(options) {
      this.options = options;
      this.shown = 0;
      this.listeners = new Map();
    }
    on(event, handler) {
      this.listeners.set(event, handler);
    }
    show() {
      this.shown += 1;
      notifications.push(this);
    }
  }

  let desktopNotifications = true;
  const { manager, calls, emit } = createMockTrayHarness({
    tooltip: 'Market Desk Tray',
    onFirstHide: () => {
      calls.firstHides += 1;
      if (!desktopNotifications || !MockNotification.isSupported()) return;
      const note = new MockNotification({
        title: 'Market Desk',
        body: '창을 닫아도 시스템 트레이에서 백그라운드로 계속 실행됩니다.',
      });
      note.on('click', () => {
        calls.opens += 1;
      });
      note.show();
    },
  });

  assert.ok(manager.tray);
  assert.deepEqual(calls.toolTips, ['Market Desk Tray']);
  assert.equal(calls.builtTemplates.length, 1);
  assert.equal(calls.menus.length, 1);

  // First minimize/close-to-tray fires onFirstHide and shows one OS notification.
  assert.equal(manager.notifyHiddenOnce(), true);
  assert.equal(calls.firstHides, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].shown, 1);
  assert.equal(notifications[0].options.title, 'Market Desk');

  // Reopen window via tray click, double-click, and menu item, then hide repeatedly.
  emit('click');
  emit('double-click');
  const template = calls.builtTemplates[0];
  assert.deepEqual(
    template.map(item => item.label ?? item.type),
    ['Market Desk 열기', '데이터 폴더 열기', 'separator', '종료']
  );
  template[0].click();
  template[1].click();
  template[3].click();
  assert.equal(calls.opens, 3);
  assert.equal(calls.openDataDirs, 1);
  assert.equal(calls.quits, 1);

  // Subsequent hides in the same session are suppressed.
  assert.equal(manager.notifyHiddenOnce(), false);
  assert.equal(manager.notifyHiddenOnce(), false);
  assert.equal(calls.firstHides, 1);
  assert.equal(notifications.length, 1);

  // destroy() is idempotent and does not reset hiddenNotified on the existing manager instance.
  manager.destroy();
  manager.destroy();
  assert.equal(calls.destroys, 1);
  assert.equal(manager.notifyHiddenOnce(), false);
  assert.equal(calls.firstHides, 1);

  // A new createTrayManager instance represents a fresh session and starts unnotified.
  const secondSession = createMockTrayHarness();
  assert.equal(secondSession.manager.notifyHiddenOnce(), true);
  assert.equal(secondSession.calls.firstHides, 1);
  assert.equal(secondSession.manager.notifyHiddenOnce(), false);
  assert.equal(secondSession.calls.firstHides, 1);
});

test('createTrayManager: latches hiddenNotified before onFirstHide throws and supports fallback mode without Tray/nativeImage', () => {
  let throwCount = 0;
  const throwingManager = createTrayManager({
    onFirstHide: () => {
      throwCount += 1;
      throw new Error('notification failed');
    },
  });

  assert.equal(throwingManager.tray, null);
  assert.throws(() => throwingManager.notifyHiddenOnce(), /notification failed/);
  assert.equal(throwCount, 1);
  // Per-instance once-only flag was latched before invoking onFirstHide.
  assert.equal(throwingManager.notifyHiddenOnce(), false);
  assert.equal(throwCount, 1);

  let fallbackHides = 0;
  const fallback = createTrayManager({
    Tray: null,
    nativeImage: null,
    onFirstHide: () => {
      fallbackHides += 1;
    },
  });
  assert.equal(fallback.tray, null);
  assert.equal(fallback.notifyHiddenOnce(), true);
  assert.equal(fallback.notifyHiddenOnce(), false);
  assert.equal(fallbackHides, 1);
  assert.doesNotThrow(() => fallback.destroy());
});

test('syncAutoStart: calls app.setLoginItemSettings({ openAtLogin }) for true/false and reads back getLoginItemSettings', () => {
  const setCalls = [];
  let loginState = false;
  const mockApp = {
    setLoginItemSettings(options) {
      setCalls.push(options);
      loginState = Boolean(options.openAtLogin);
    },
    getLoginItemSettings() {
      return { openAtLogin: loginState };
    },
  };

  assert.equal(syncAutoStart(mockApp, true), true);
  assert.equal(syncAutoStart(mockApp, false), false);
  assert.equal(syncAutoStart(mockApp, 1), true);
  assert.equal(syncAutoStart(mockApp, 0), false);

  assert.deepEqual(setCalls, [
    { openAtLogin: true },
    { openAtLogin: false },
    { openAtLogin: true },
    { openAtLogin: false },
  ]);

  // Supports boolean return from getLoginItemSettings() as well as OS override mismatch.
  const boolApp = {
    setLoginItemSettings(options) {
      setCalls.push(options);
    },
    getLoginItemSettings() {
      return false;
    },
  };
  assert.equal(syncAutoStart(boolApp, true), false);
});

test('syncAutoStart: skips when disabled (e.g. self-check mode) and handles missing/unsupported app APIs without throwing', () => {
  let setCalls = 0;
  let getCalls = 0;
  const mockApp = {
    setLoginItemSettings() {
      setCalls += 1;
    },
    getLoginItemSettings() {
      getCalls += 1;
      return { openAtLogin: true };
    },
  };

  // main.mjs passes { disabled: Boolean(checkDir) } during self-check mode.
  assert.equal(syncAutoStart(mockApp, true, { disabled: true }), false);
  assert.equal(syncAutoStart(mockApp, false, { disabled: true }), false);
  assert.equal(setCalls, 0);
  assert.equal(getCalls, 0);

  // Unsupported / partial app objects do not throw and fall back to Boolean(openAtLogin).
  assert.equal(syncAutoStart(undefined, true), true);
  assert.equal(syncAutoStart(null, false), false);
  assert.equal(syncAutoStart({}, true), true);
  assert.equal(syncAutoStart({ setLoginItemSettings: () => {} }, true), true);
  assert.equal(
    syncAutoStart({ setLoginItemSettings: () => {}, getLoginItemSettings: () => null }, true),
    true
  );
  assert.equal(
    syncAutoStart({ setLoginItemSettings: () => {}, getLoginItemSettings: () => ({}) }, false),
    false
  );
});

test('syncAutoStart: surfaces errors thrown by setLoginItemSettings or getLoginItemSettings (no silent try/catch in tray-log.mjs)', () => {
  const brokenSetterApp = {
    setLoginItemSettings() {
      throw new Error('login item unsupported on platform');
    },
  };
  assert.throws(
    () => syncAutoStart(brokenSetterApp, true),
    /login item unsupported on platform/
  );

  const brokenGetterApp = {
    setLoginItemSettings() {},
    getLoginItemSettings() {
      throw new Error('registry read failed');
    },
  };
  assert.throws(
    () => syncAutoStart(brokenGetterApp, true),
    /registry read failed/
  );
});
