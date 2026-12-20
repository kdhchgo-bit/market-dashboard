import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const MIN_WIDTH = 320;
const MIN_HEIGHT = 240;
const MIN_OVERLAP = 80;
const DEBOUNCE_MS = 250;

function isFiniteNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidWorkArea(workArea) {
  return Boolean(
    workArea
    && isFiniteNum(workArea.x)
    && isFiniteNum(workArea.y)
    && isFiniteNum(workArea.width)
    && isFiniteNum(workArea.height)
    && workArea.width > 0
    && workArea.height > 0,
  );
}

function withOptionalMeta(target, src, targetDisplay) {
  if (src.maximized !== undefined) target.maximized = Boolean(src.maximized);
  if (src.displayId !== undefined) {
    target.displayId = targetDisplay && targetDisplay.id !== undefined ? targetDisplay.id : src.displayId;
  }
  return target;
}

/**
 * Clamp window bounds so the window stays within a connected display's workArea
 * with at least 80x80px visible intersection, or center it on the primary display.
 */
export function clampBoundsToDisplays(bounds, displays) {
  const src = bounds && typeof bounds === 'object' ? bounds : {};
  const width = Math.max(MIN_WIDTH, isFiniteNum(src.width) ? Math.round(src.width) : MIN_WIDTH);
  const height = Math.max(MIN_HEIGHT, isFiniteNum(src.height) ? Math.round(src.height) : MIN_HEIGHT);
  const hasX = isFiniteNum(src.x);
  const hasY = isFiniteNum(src.y);
  const rawX = hasX ? Math.round(src.x) : undefined;
  const rawY = hasY ? Math.round(src.y) : undefined;

  const validDisplays = Array.isArray(displays)
    ? displays.filter(display => display && isValidWorkArea(display.workArea))
    : [];

  if (validDisplays.length === 0) {
    const fallback = { width, height };
    if (hasX) fallback.x = rawX;
    if (hasY) fallback.y = rawY;
    return withOptionalMeta(fallback, src, null);
  }

  let bestDisplay = null;
  if (hasX && hasY) {
    let bestArea = -1;
    for (const display of validDisplays) {
      const wa = display.workArea;
      const overlapW = Math.min(rawX + width, wa.x + wa.width) - Math.max(rawX, wa.x);
      const overlapH = Math.min(rawY + height, wa.y + wa.height) - Math.max(rawY, wa.y);
      if (overlapW >= MIN_OVERLAP && overlapH >= MIN_OVERLAP) {
        const area = overlapW * overlapH;
        if (area > bestArea || (area === bestArea && display.id === src.displayId)) {
          bestArea = area;
          bestDisplay = display;
        }
      }
    }
  }

  if (!bestDisplay) {
    const primary = validDisplays[0];
    const wa = primary.workArea;
    const clampedWidth = Math.min(width, Math.round(wa.width));
    const clampedHeight = Math.min(height, Math.round(wa.height));
    const centered = {
      x: Math.round(wa.x + (wa.width - clampedWidth) / 2),
      y: Math.round(wa.y + (wa.height - clampedHeight) / 2),
      width: clampedWidth,
      height: clampedHeight,
    };
    return withOptionalMeta(centered, src, primary);
  }

  const wa = bestDisplay.workArea;
  const waX = Math.round(wa.x);
  const waY = Math.round(wa.y);
  const waW = Math.round(wa.width);
  const waH = Math.round(wa.height);
  const clampedWidth = Math.min(width, waW);
  const clampedHeight = Math.min(height, waH);
  const clampedX = Math.min(Math.max(rawX, waX), waX + waW - clampedWidth);
  const clampedY = Math.min(Math.max(rawY, waY), waY + waH - clampedHeight);

  return withOptionalMeta(
    { x: clampedX, y: clampedY, width: clampedWidth, height: clampedHeight },
    src,
    bestDisplay,
  );
}

function mergeStoredWithDefaults(stored, defaults) {
  const merged = {
    width: 1360,
    height: 860,
    ...(defaults && typeof defaults === 'object' ? defaults : {}),
  };
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return merged;
  if (isFiniteNum(stored.x)) merged.x = stored.x;
  if (isFiniteNum(stored.y)) merged.y = stored.y;
  if (isFiniteNum(stored.width) && stored.width > 0) merged.width = stored.width;
  if (isFiniteNum(stored.height) && stored.height > 0) merged.height = stored.height;
  if (typeof stored.maximized === 'boolean') merged.maximized = stored.maximized;
  if (stored.displayId !== undefined && stored.displayId !== null) merged.displayId = stored.displayId;
  return merged;
}

/**
 * Create a debounced, atomically persisted window-state store backed by JSON.
 */
export function createWindowStateStore({ filePath, getDisplays } = {}) {
  let cache = null;
  let loadPromise = null;
  let timer = null;
  let writeSeq = 0;
  let writeChain = Promise.resolve();
  const pending = new Map();

  async function ensureLoaded() {
    if (cache !== null) return cache;
    if (!loadPromise) {
      loadPromise = (async () => {
        if (!filePath) {
          cache = {};
          return cache;
        }
        try {
          const raw = await readFile(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
          cache = {};
        }
        return cache;
      })().finally(() => {
        loadPromise = null;
      });
    }
    return loadPromise;
  }

  async function atomicWriteJson(targetPath, data) {
    await mkdir(dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.${++writeSeq}.tmp`;
    try {
      await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      await rename(tmpPath, targetPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function load(key, defaults = { width: 1360, height: 860 }) {
    const data = await ensureLoaded();
    const stored = pending.has(key) ? pending.get(key) : data[key];
    const merged = mergeStoredWithDefaults(stored, defaults);
    const displays = typeof getDisplays === 'function' ? (getDisplays() ?? []) : [];
    return clampBoundsToDisplays(merged, displays);
  }

  function save(key, state) {
    if (!key || typeof key !== 'string') return;
    const entry = {
      ...(isFiniteNum(state?.x) ? { x: Math.round(state.x) } : {}),
      ...(isFiniteNum(state?.y) ? { y: Math.round(state.y) } : {}),
      ...(isFiniteNum(state?.width) ? { width: Math.round(state.width) } : {}),
      ...(isFiniteNum(state?.height) ? { height: Math.round(state.height) } : {}),
      maximized: Boolean(state?.maximized),
      displayId: state?.displayId,
    };
    pending.set(key, entry);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush().catch(() => {});
    }, DEBOUNCE_MS);
    timer.unref?.();
  }

  async function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const run = async () => {
      const batch = Array.from(pending.entries());
      if (batch.length === 0) return;
      const base = await ensureLoaded();
      const next = { ...base };
      for (const [k, v] of batch) next[k] = v;
      if (filePath) {
        await atomicWriteJson(filePath, next);
      }
      cache = next;
      for (const [k, v] of batch) {
        if (pending.get(k) === v) pending.delete(k);
      }
    };
    writeChain = writeChain.then(run, run);
    return writeChain;
  }

  return { load, save, flush };
}
