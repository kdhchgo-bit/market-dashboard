import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clampBoundsToDisplays, createWindowStateStore } from '../electron/window-state.mjs';

test('preserves coordinates on left secondary monitor (x: -1920, y: 0) and recenters on primary when disconnected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-winstate-left-'));
  try {
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const leftSecondary = { id: 2, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } };

    // Direct clamp verification on left secondary monitor
    const onLeftEdge = clampBoundsToDisplays(
      { x: -1920, y: 0, width: 1200, height: 800, displayId: 2 },
      [primary, leftSecondary],
    );
    assert.deepEqual(onLeftEdge, {
      x: -1920,
      y: 0,
      width: 1200,
      height: 800,
      displayId: 2,
    });

    const onLeftOffset = clampBoundsToDisplays(
      { x: -1700, y: 120, width: 1000, height: 700, displayId: 2 },
      [primary, leftSecondary],
    );
    assert.deepEqual(onLeftOffset, {
      x: -1700,
      y: 120,
      width: 1000,
      height: 700,
      displayId: 2,
    });

    // Store persistence + monitor disconnect fallback to primary center
    let connectedDisplays = [primary, leftSecondary];
    const filePath = join(dir, 'window-state.json');
    const store = createWindowStateStore({
      filePath,
      getDisplays: () => connectedDisplays,
    });

    store.save('main', {
      x: -1920,
      y: 0,
      width: 1000,
      height: 700,
      maximized: false,
      displayId: 2,
    });
    await store.flush();

    const loadedConnected = await store.load('main');
    assert.deepEqual(loadedConnected, {
      x: -1920,
      y: 0,
      width: 1000,
      height: 700,
      maximized: false,
      displayId: 2,
    });

    // Disconnect left secondary monitor -> must recenter on primary workArea
    connectedDisplays = [primary];
    const loadedDisconnected = await store.load('main');
    assert.deepEqual(loadedDisconnected, {
      x: Math.round((1920 - 1000) / 2),
      y: Math.round((1040 - 700) / 2),
      width: 1000,
      height: 700,
      maximized: false,
      displayId: 1,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clamps to minimum 320x240 when displays array is empty', async () => {
  const belowMinWithCoords = clampBoundsToDisplays(
    { x: 150, y: 90, width: 120, height: 80, maximized: false, displayId: 1 },
    [],
  );
  assert.deepEqual(belowMinWithCoords, {
    x: 150,
    y: 90,
    width: 320,
    height: 240,
    maximized: false,
    displayId: 1,
  });

  const missingDimensions = clampBoundsToDisplays({}, []);
  assert.deepEqual(missingDimensions, {
    width: 320,
    height: 240,
  });

  const invalidDimensions = clampBoundsToDisplays({ width: -50, height: Number.NaN }, []);
  assert.deepEqual(invalidDimensions, {
    width: 320,
    height: 240,
  });

  const store = createWindowStateStore({ getDisplays: () => [] });
  const loaded = await store.load('mini', { width: 200, height: 100 });
  assert.deepEqual(loaded, {
    width: 320,
    height: 240,
  });
});

test('clamps oversized bounds (width: 3000, height: 2000) to display workArea dimensions', () => {
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };

  const clampedPositioned = clampBoundsToDisplays(
    { x: 100, y: 50, width: 3000, height: 2000, displayId: 1 },
    [primary],
  );
  assert.deepEqual(clampedPositioned, {
    x: 0,
    y: 0,
    width: 1920,
    height: 1040,
    displayId: 1,
  });

  const offsetDisplay = { id: 3, workArea: { x: 120, y: 40, width: 1600, height: 900 } };
  const clampedCentered = clampBoundsToDisplays(
    { width: 3000, height: 2000 },
    [offsetDisplay],
  );
  assert.deepEqual(clampedCentered, {
    x: 120,
    y: 40,
    width: 1600,
    height: 900,
  });
});

test('debounces consecutive save() calls, atomically persists only the last value on flush(), and leaves no .tmp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-winstate-flush-'));
  try {
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const filePath = join(dir, 'window-state.json');
    const store = createWindowStateStore({
      filePath,
      getDisplays: () => [primary],
    });

    store.save('main', { x: 10, y: 20, width: 800, height: 600, maximized: false, displayId: 1 });
    store.save('main', { x: 80, y: 90, width: 960, height: 680, maximized: false, displayId: 1 });
    store.save('main', { x: 240, y: 160, width: 1280, height: 760, maximized: true, displayId: 1 });

    // Debounce should prevent immediate disk write before flush()
    assert.equal(existsSync(filePath), false);

    await store.flush();

    assert.equal(existsSync(filePath), true);
    const filesAfterFirstFlush = readdirSync(dir);
    assert.deepEqual(filesAfterFirstFlush, ['window-state.json']);
    assert.equal(filesAfterFirstFlush.some(name => name.endsWith('.tmp')), false);

    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    assert.deepEqual(parsed.main, {
      x: 240,
      y: 160,
      width: 1280,
      height: 760,
      maximized: true,
      displayId: 1,
    });

    // Consecutive updates after initial persistence should also overwrite atomically without .tmp residue
    store.save('main', { x: 300, y: 200, width: 1300, height: 800, maximized: false, displayId: 1 });
    store.save('main', { x: 360, y: 220, width: 1400, height: 820, maximized: false, displayId: 1 });
    await store.flush();

    const filesAfterSecondFlush = readdirSync(dir);
    assert.deepEqual(filesAfterSecondFlush, ['window-state.json']);
    assert.equal(filesAfterSecondFlush.some(name => name.endsWith('.tmp')), false);

    const reloadedStore = createWindowStateStore({
      filePath,
      getDisplays: () => [primary],
    });
    const reloaded = await reloadedStore.load('main');
    assert.deepEqual(reloaded, {
      x: 360,
      y: 220,
      width: 1400,
      height: 820,
      maximized: false,
      displayId: 1,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
