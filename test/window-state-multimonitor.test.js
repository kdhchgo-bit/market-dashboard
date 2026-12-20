import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clampBoundsToDisplays, createWindowStateStore } from '../electron/window-state.mjs';

const FOUR_MONITOR_LAYOUT = [
  // Primary 1080p @ 100% DPI
  { id: 10, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  // Left monitor @ 125% DPI (negative X)
  { id: 20, scaleFactor: 1.25, workArea: { x: -1536, y: 0, width: 1536, height: 824 } },
  // Right 4K monitor @ 150% DPI (positive X)
  { id: 30, scaleFactor: 1.5, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } },
  // Top vertically stacked monitor @ 200% DPI (negative Y)
  { id: 40, scaleFactor: 2, workArea: { x: 0, y: -1080, width: 1920, height: 1040 } },
];

test('4-monitor heterogeneous DPI layout snaps partial off-screen bounds inside nearest display workArea', () => {
  // Partial off-screen on left negative-X monitor (id: 20)
  const leftPartial = clampBoundsToDisplays(
    { x: -1700, y: 120, width: 1000, height: 800, displayId: 20 },
    FOUR_MONITOR_LAYOUT,
  );
  assert.deepEqual(leftPartial, {
    x: -1536,
    y: 24,
    width: 1000,
    height: 800,
    displayId: 20,
  });

  // Partial off-screen on top vertically stacked monitor (id: 40)
  const topPartial = clampBoundsToDisplays(
    { x: 1400, y: -1200, width: 900, height: 700, displayId: 40 },
    FOUR_MONITOR_LAYOUT,
  );
  assert.deepEqual(topPartial, {
    x: 1020,
    y: -1080,
    width: 900,
    height: 700,
    displayId: 40,
  });

  // Window spanning primary (id: 10) and right high-DPI monitor (id: 30), majority on right monitor
  const straddleRight = clampBoundsToDisplays(
    { x: 1700, y: 900, width: 1200, height: 800, displayId: 10 },
    FOUR_MONITOR_LAYOUT,
  );
  assert.deepEqual(straddleRight, {
    x: 1920,
    y: 600,
    width: 1200,
    height: 800,
    displayId: 30,
  });

  // Overlap under 80px minimum threshold on right monitor falls back to primary center
  const insufficientOverlap = clampBoundsToDisplays(
    { x: 4410, y: 200, width: 800, height: 600, displayId: 30 },
    FOUR_MONITOR_LAYOUT,
  );
  assert.deepEqual(insufficientOverlap, {
    x: Math.round((1920 - 800) / 2),
    y: Math.round((1040 - 600) / 2),
    width: 800,
    height: 600,
    displayId: 10,
  });
});

test('preserves maximized: true across reload while keeping normal bounds clamped within display workArea', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-winstate-max-'));
  try {
    const filePath = join(dir, 'window-state.json');
    let connectedDisplays = FOUR_MONITOR_LAYOUT;

    const initialStore = createWindowStateStore({
      filePath,
      getDisplays: () => connectedDisplays,
    });

    // Save maximized window whose normal bounds extend past right/bottom edges of monitor 30
    initialStore.save('main', {
      x: 3800,
      y: 1100,
      width: 1400,
      height: 900,
      maximized: true,
      displayId: 30,
    });
    await initialStore.flush();

    // Reload from disk on same 4-monitor layout
    const reloadedStore = createWindowStateStore({
      filePath,
      getDisplays: () => connectedDisplays,
    });
    const reloaded = await reloadedStore.load('main');
    assert.deepEqual(reloaded, {
      x: 1920 + 2560 - 1400,
      y: 1400 - 900,
      width: 1400,
      height: 900,
      maximized: true,
      displayId: 30,
    });

    // Reload when right monitor shrinks / disconnects -> maximized stays true, bounds clamp to primary
    connectedDisplays = [FOUR_MONITOR_LAYOUT[0]];
    const reloadedPrimaryOnly = await reloadedStore.load('main');
    assert.deepEqual(reloadedPrimaryOnly, {
      x: Math.round((1920 - 1400) / 2),
      y: Math.round((1040 - 900) / 2),
      width: 1400,
      height: 900,
      maximized: true,
      displayId: 10,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recovers cleanly to centered defaults from corrupt window-state.json without throwing or leaving .tmp files', async () => {
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const expectedDefaults = {
    x: Math.round((1920 - 1360) / 2),
    y: Math.round((1040 - 860) / 2),
    width: 1360,
    height: 860,
  };

  const corruptPayloads = [
    { name: 'truncated-json', content: '{"main":{"x":120,"y":' },
    { name: 'json-array', content: '[{"x":100,"y":100,"width":800,"height":600}]' },
    { name: 'json-null', content: 'null' },
    {
      name: 'invalid-numbers-entry',
      content: JSON.stringify({
        main: {
          x: 'not-a-number',
          y: null,
          width: -400,
          height: 0,
          maximized: 'true',
          displayId: null,
        },
      }),
    },
  ];

  for (const { name, content } of corruptPayloads) {
    const dir = mkdtempSync(join(tmpdir(), `market-desk-winstate-corrupt-${name}-`));
    try {
      const filePath = join(dir, 'window-state.json');
      writeFileSync(filePath, content, 'utf8');

      const store = createWindowStateStore({
        filePath,
        getDisplays: () => [primary],
      });

      const loaded = await store.load('main');
      assert.deepEqual(loaded, expectedDefaults, `Failed default recovery for ${name}`);
      assert.deepEqual(readdirSync(dir), ['window-state.json']);

      // Subsequent save + flush overwrites corrupt file atomically with no .tmp residue
      store.save('main', { ...loaded, maximized: false, displayId: 1 });
      await store.flush();

      const filesAfterFlush = readdirSync(dir);
      assert.deepEqual(filesAfterFlush, ['window-state.json']);
      assert.equal(filesAfterFlush.some(file => file.endsWith('.tmp')), false);

      const persisted = JSON.parse(readFileSync(filePath, 'utf8'));
      assert.deepEqual(persisted.main, {
        ...expectedDefaults,
        maximized: false,
        displayId: 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
