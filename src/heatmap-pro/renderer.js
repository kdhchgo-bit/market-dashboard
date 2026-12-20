/**
 * HeatmapProRenderer: standalone commercial-grade Bookmap-style liquidity heatmap engine.
 * Combines a GPU WebGL2 heatmap layer (with automatic Canvas2D fallback on context loss)
 * and a crisp HiDPI 2D overlay layer (BBO lines, 3D trade bubbles, COB/SVP ladder, CVD subpanel,
 * crosshair tooltip, axis-drag & wheel zoom, auto-follow/recenter, and TradingView-style Korean settings UI).
 */

import { buildHeatmapLut } from './colormap.js';
import { ViewportNormalizer } from './normalizer.js';
import {
  normalizeSnapshot,
  rasterizeHeatmapGrid,
  inspectAtPoint,
  estimateSnapshotBytes,
  computeWidePriceBounds,
} from './rasterizer.js';
import {
  createHeatmapBackend,
  Canvas2DHeatmapBackend,
} from './webgl-backend.js';
import { OverlayRenderer, computeLayout, getRecenterButtonRect } from './overlay.js';
import {
  HeatmapControls,
  STORAGE_KEY,
  loadHeatmapSettings,
  saveHeatmapSettings,
} from './controls.js';

export const DEFAULT_OPTIONS = Object.freeze({
  palette: 'bookmap',
  mode: 'size',         // 'size' (Bookmap thermal) | 'sides' (bid/ask dual hue)
  gamma: 1.08,
  gain: 1.0,
  lowCutoffPct: 0,
  highCutoffPct: 100,
  logScale: true,
  smoothBands: false,
  opacity: 1.0,
  bucket: 1,
  tickSize: 0,          // 0 = infer from bucket
  initialPriceSpanRatio: 0.008, // >= 0.8% vertical range on initial open (avoids ±25 USDT cramped corridor)
  minInitialTimeWindowMs: 180_000, // >= 3 min time floor for early-collection crisp narrow columns
  maxSnapshots: 4000,
  maxTrades: 8000,
  maxCvdPoints: 8000,
  maxRetentionMs: 90 * 60_000, // 90 min sliding window cap for 1h+ continuous collection
  maxMemoryBytes: 32 * 1024 * 1024, // 32 MB memory cap for snapshots + trades + cvd
  rightPadRatio: 0.06,
  showBbo: true,
  showBubbles: true,
  bubbleScale: 1.0,
  bubbleMinVol: 0,
  showLadder: true,
  showSvp: true,
  showSubpanel: true,
  showVolume: true,
  showCvd: true,
  showControls: true,
  persistSettings: true,
  storageKey: STORAGE_KEY,
  preferWebGL2: true,
  symbolLabel: 'BTCUSDT PERP',
});

function readDevicePixelRatio() {
  if (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0) {
    return Math.min(3, Math.max(1, window.devicePixelRatio));
  }
  return 1;
}

export class HeatmapProRenderer {
  constructor(container, options = {}) {
    if (!container) {
      throw new Error('HeatmapProRenderer requires a container element');
    }
    this.container = container;
    this._isRealDom = Boolean(container && container.nodeType === 1);

    const storageKey = options.storageKey || DEFAULT_OPTIONS.storageKey;
    const persisted = (this._isRealDom && options.persistSettings !== false)
      ? loadHeatmapSettings(storageKey)
      : {};
    this.options = { ...DEFAULT_OPTIONS, ...persisted, ...options, storageKey };
    this._initialOptions = { ...DEFAULT_OPTIONS, ...options, storageKey };

    // Create dual stacked canvases (bottom: WebGL2/2D heatmap, top: crisp 2D overlay)
    const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) {
      throw new Error('Document unavailable for canvas creation');
    }
    this._doc = doc;

    if (container.style) {
      if (!container.style.position || container.style.position === 'static') {
        container.style.position = 'relative';
      }
      container.style.overflow = 'hidden';
    }

    this.heatCanvas = this._createStyledCanvas(doc);
    this.overlayCanvas = this._createStyledCanvas(doc);
    if (this.overlayCanvas.style) {
      this.overlayCanvas.style.cursor = 'crosshair';
    }

    container.appendChild(this.heatCanvas);
    container.appendChild(this.overlayCanvas);

    this._fallbackCount = 0;
    this._fallbackReason = null;
    this._snapshotVersion = 0;
    this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    this._lastHeatmapKey = '';
    this._lastStats = { minVal: 0, maxVal: 1, wallThreshold: NaN };
    this._heatmapRenderCount = 0;
    this._overlayRenderCount = 0;

    this.backend = createHeatmapBackend(this.heatCanvas, {
      preferWebGL2: this.options.preferWebGL2,
      onContextLost: () => this._handleWebGLContextLost('webglcontextlost'),
    });
    this.overlay = new OverlayRenderer(this.overlayCanvas);
    this.normalizer = new ViewportNormalizer({ logScale: this.options.logScale });
    this.lut = buildHeatmapLut(this.options.palette, {
      gamma: this.options.gamma,
      lowCutoffPct: this.options.lowCutoffPct,
      highCutoffPct: this.options.highCutoffPct,
    });
    this.backend.setLut(this.lut);

    this.snapshots = [];
    this.trades = [];
    this.cvdSeries = [];
    this._snapshotBytes = 0;
    this._gridBuf = null;

    // Viewport camera state
    this.follow = true;
    this.timeWindowMs = null;   // null = fit all available snapshots (with crisp-column floor)
    this.tEndOverride = null;
    this.priceBottom = NaN;
    this.priceTop = NaN;
    this.autoPrice = true;

    this.crosshair = { x: 0, y: 0, insidePlot: false };
    this._drag = null;
    this._destroyed = false;
    this._rafId = 0;
    this._resizeRafId = 0;
    this._resizeObserver = null;
    this._dprMediaQuery = null;
    this._windowListeners = [];
    this._lastMetrics = {
      backend: this.backend.kind,
      gridW: 0,
      gridH: 0,
      minVal: 0,
      maxVal: 0,
      wallThreshold: 0,
      nonZeroCells: 0,
      snapshotCount: 0,
      tradeCount: 0,
      cvdCount: 0,
      estimatedBytes: 0,
      fallbackCount: 0,
      dpr: 1,
    };

    this._cssW = Math.max(320, container.clientWidth || 1200);
    this._cssH = Math.max(240, container.clientHeight || 680);
    this._dpr = readDevicePixelRatio();

    // Mount TradingView-style Korean settings UI only on real DOM elements
    this.controls = (this._isRealDom && this.options.showControls !== false)
      ? new HeatmapControls(this, { storageKey: this.options.storageKey })
      : null;

    this._bindInteractions();
    this._bindResizeAndDpr();
    this.resize(this._cssW, this._cssH);
  }

  _createStyledCanvas(doc) {
    const c = doc.createElement('canvas');
    if (c.style) {
      c.style.position = 'absolute';
      c.style.inset = '0';
      c.style.width = '100%';
      c.style.height = '100%';
      c.style.display = 'block';
    }
    return c;
  }

  get backendKind() {
    return this.backend.kind;
  }

  /**
   * Seamless fallback from WebGL2 to Canvas2D on context loss.
   * Creates a fresh <canvas> because browsers disallow getting a 2D context
   * from a canvas that previously owned a WebGL2 context.
   */
  _handleWebGLContextLost(reason = 'webglcontextlost') {
    if (this._destroyed || this.backend.kind === '2d') return false;
    this._fallbackCount += 1;
    this._fallbackReason = reason;

    try {
      this.backend.destroy();
    } catch {
      // ignore teardown errors on lost context
    }

    const freshCanvas = this._createStyledCanvas(this._doc);
    const parent = this.heatCanvas.parentNode || this.container;
    if (parent) {
      if (typeof parent.insertBefore === 'function' && this.overlayCanvas.parentNode === parent) {
        parent.insertBefore(freshCanvas, this.overlayCanvas);
      } else {
        parent.appendChild(freshCanvas);
      }
      if (this.heatCanvas.parentNode) {
        this.heatCanvas.parentNode.removeChild(this.heatCanvas);
      }
    }
    this.heatCanvas = freshCanvas;

    this.backend = new Canvas2DHeatmapBackend(this.heatCanvas);
    this.backend.setLut(this.lut);
    this.backend.resize(Math.round(this._cssW * this._dpr), Math.round(this._cssH * this._dpr));
    this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    this.render();
    return true;
  }

  /**
   * Explicit helper to test or force WebGL -> Canvas2D fallback at runtime.
   */
  simulateContextLoss(reason = 'simulated-context-loss') {
    return this._handleWebGLContextLost(reason);
  }

  _enforceMemoryCaps() {
    const maxSnaps = Math.max(10, Math.floor(this.options.maxSnapshots || 4000));
    const maxTrades = Math.max(10, Math.floor(this.options.maxTrades || 8000));
    const maxCvd = Math.max(10, Math.floor(this.options.maxCvdPoints || 8000));
    const maxAgeMs = Number(this.options.maxRetentionMs) > 0 ? Number(this.options.maxRetentionMs) : 0;
    const maxBytes = Number(this.options.maxMemoryBytes) > 0 ? Number(this.options.maxMemoryBytes) : 0;

    // 1. Cap snapshot count
    let dropSnaps = 0;
    if (this.snapshots.length > maxSnaps) {
      dropSnaps = this.snapshots.length - maxSnaps;
    }

    // 2. Cap snapshot retention age (1h+ continuous collection window)
    if (maxAgeMs > 0 && this.snapshots.length > 1) {
      const latestT = this.snapshots[this.snapshots.length - 1].t;
      const cutoffT = latestT - maxAgeMs;
      while (dropSnaps < this.snapshots.length - 1 && this.snapshots[dropSnaps].t < cutoffT) {
        dropSnaps += 1;
      }
    }

    // 3. Cap snapshot byte budget
    if (maxBytes > 0 && this._snapshotBytes > maxBytes) {
      let bytes = this._snapshotBytes;
      for (let i = 0; i < dropSnaps; i++) {
        bytes -= estimateSnapshotBytes(this.snapshots[i]);
      }
      while (bytes > maxBytes && dropSnaps < this.snapshots.length - 1) {
        bytes -= estimateSnapshotBytes(this.snapshots[dropSnaps]);
        dropSnaps += 1;
      }
    }

    if (dropSnaps > 0) {
      for (let i = 0; i < dropSnaps; i++) {
        this._snapshotBytes -= estimateSnapshotBytes(this.snapshots[i]);
      }
      if (this._snapshotBytes < 0) this._snapshotBytes = 0;
      this.snapshots.splice(0, dropSnaps);
    }

    // 4. Cap trades by count & age
    if (this.trades.length > maxTrades) {
      this.trades.splice(0, this.trades.length - maxTrades);
    }
    if (maxAgeMs > 0 && this.trades.length > 1) {
      const latestT = this.trades[this.trades.length - 1].t;
      const cutoffT = latestT - maxAgeMs;
      let dropT = 0;
      while (dropT < this.trades.length - 1 && this.trades[dropT].t < cutoffT) {
        dropT += 1;
      }
      if (dropT > 0) this.trades.splice(0, dropT);
    }

    // 5. Cap CVD points by count & age
    if (this.cvdSeries.length > maxCvd) {
      this.cvdSeries.splice(0, this.cvdSeries.length - maxCvd);
    }
    if (maxAgeMs > 0 && this.cvdSeries.length > 1) {
      const latestT = this.cvdSeries[this.cvdSeries.length - 1].t;
      const cutoffT = latestT - maxAgeMs;
      let dropC = 0;
      while (dropC < this.cvdSeries.length - 1 && this.cvdSeries[dropC].t < cutoffT) {
        dropC += 1;
      }
      if (dropC > 0) this.cvdSeries.splice(0, dropC);
    }
  }

  setSnapshots(rawSnapshots, { bucket } = {}) {
    if (this._destroyed) return;
    if (Number(bucket) > 0) this.options.bucket = Number(bucket);
    this.snapshots = [];
    this._snapshotBytes = 0;
    if (Array.isArray(rawSnapshots)) {
      for (let i = 0; i < rawSnapshots.length; i++) {
        const norm = normalizeSnapshot(rawSnapshots[i], this.options.bucket);
        if (norm) {
          this.snapshots.push(norm);
          this._snapshotBytes += estimateSnapshotBytes(norm);
        }
      }
      this._enforceMemoryCaps();
    }
    this._snapshotVersion += 1;
    this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    this.normalizer.reset();
    this.render();
  }

  pushSnapshot(rawSnapshot) {
    if (this._destroyed) return;
    const norm = normalizeSnapshot(rawSnapshot, this.options.bucket);
    if (!norm) return;
    this.snapshots.push(norm);
    this._snapshotBytes += estimateSnapshotBytes(norm);
    this._enforceMemoryCaps();
    this._snapshotVersion += 1;
    this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    this.scheduleRender();
  }

  setTrades(trades) {
    if (this._destroyed) return;
    this.trades = Array.isArray(trades) ? trades.slice(-this.options.maxTrades) : [];
    if (this.cvdSeries.length === 0 && this.trades.length > 0) {
      this.cvdSeries = this._deriveCvdFromTrades(this.trades);
    }
    this._enforceMemoryCaps();
    this._dirtyOverlay = true;
    this.scheduleRender();
  }

  pushTrades(incoming) {
    if (this._destroyed || !Array.isArray(incoming) || incoming.length === 0) return;
    for (let i = 0; i < incoming.length; i++) {
      const tr = incoming[i];
      if (!tr) continue;
      this.trades.push(tr);
      this._appendTradeToCvd(tr);
    }
    this._enforceMemoryCaps();
    this._dirtyOverlay = true;
    this.scheduleRender();
  }

  _appendTradeToCvd(tr) {
    if (!tr || !Number.isFinite(Number(tr.t))) return;
    const sec = Math.floor(Number(tr.t) / 1000) * 1000;
    const buy = Number.isFinite(Number(tr.buyVol))
      ? Math.max(0, Number(tr.buyVol))
      : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
    const sell = Number.isFinite(Number(tr.sellVol))
      ? Math.max(0, Number(tr.sellVol))
      : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
    if (buy + sell <= 0) return;

    const delta = buy - sell;
    const last = this.cvdSeries.length > 0 ? this.cvdSeries[this.cvdSeries.length - 1] : null;
    if (last && last.t === sec) {
      last.buyVol += buy;
      last.sellVol += sell;
      last.delta += delta;
      last.cvd += delta;
    } else {
      const prevCvd = last && Number.isFinite(last.cvd) ? last.cvd : 0;
      this.cvdSeries.push({ t: sec, buyVol: buy, sellVol: sell, delta, cvd: prevCvd + delta });
    }
  }

  setCvdSeries(series) {
    if (this._destroyed) return;
    this.cvdSeries = Array.isArray(series) ? series.slice(-this.options.maxCvdPoints) : [];
    this._enforceMemoryCaps();
    this._dirtyOverlay = true;
    this.scheduleRender();
  }

  setOptions(partial = {}) {
    if (this._destroyed) return;
    const prev = this.options;
    this.options = { ...prev, ...partial };
    const lutChanged = (
      this.options.palette !== prev.palette
      || this.options.gamma !== prev.gamma
      || this.options.lowCutoffPct !== prev.lowCutoffPct
      || this.options.highCutoffPct !== prev.highCutoffPct
    );
    if (lutChanged) {
      this.lut = buildHeatmapLut(this.options.palette, {
        gamma: this.options.gamma,
        lowCutoffPct: this.options.lowCutoffPct,
        highCutoffPct: this.options.highCutoffPct,
      });
      this.backend.setLut(this.lut);
    }
    this.normalizer.logScale = this.options.logScale !== false;
    const heatmapChanged = (
      lutChanged
      || this.options.mode !== prev.mode
      || this.options.gain !== prev.gain
      || this.options.logScale !== prev.logScale
      || this.options.smoothBands !== prev.smoothBands
      || this.options.opacity !== prev.opacity
      || this.options.bucket !== prev.bucket
      || this.options.showLadder !== prev.showLadder
      || this.options.showSvp !== prev.showSvp
      || this.options.showSubpanel !== prev.showSubpanel
      || this.options.rightPadRatio !== prev.rightPadRatio
    );
    if (heatmapChanged) this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  saveSettings(customStorage = null) {
    return saveHeatmapSettings(this.options, this.options.storageKey, customStorage);
  }

  resetSettings() {
    this.setOptions({ ...this._initialOptions });
  }

  setFollow(enabled) {
    this.follow = Boolean(enabled);
    if (this.follow) {
      this.tEndOverride = null;
    } else {
      const bounds = this._computeBounds();
      this.tEndOverride = bounds.tEnd;
      if (!this.timeWindowMs) this.timeWindowMs = Math.max(5000, bounds.tEnd - bounds.tStart);
    }
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  setAutoPrice(enabled) {
    this.autoPrice = Boolean(enabled);
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  resetPriceScale() {
    this.autoPrice = true;
    this.priceBottom = NaN;
    this.priceTop = NaN;
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  resetTimeScale() {
    this.follow = true;
    this.timeWindowMs = null;
    this.tEndOverride = null;
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  fitView() {
    this.follow = true;
    this.autoPrice = true;
    this.timeWindowMs = null;
    this.tEndOverride = null;
    this.priceBottom = NaN;
    this.priceTop = NaN;
    if (this.controls) this.controls.syncFromRenderer();
    this.render();
  }

  getViewState() {
    const bounds = this._computeBounds();
    return {
      follow: this.follow,
      autoPrice: this.autoPrice,
      timeWindowMs: this.timeWindowMs,
      tStart: bounds.tStart,
      tEnd: bounds.tEnd,
      priceBottom: bounds.priceBottom,
      priceTop: bounds.priceTop,
      dpr: this._dpr,
      width: this._cssW,
      height: this._cssH,
    };
  }

  inspectPoint(cssX, cssY) {
    const layout = computeLayout(this._cssW, this._cssH, this.options);
    const { plotRect } = layout;
    const bounds = this._computeBounds();
    const p = bounds.priceTop - ((cssY - plotRect.y) / Math.max(1, plotRect.height)) * (bounds.priceTop - bounds.priceBottom);
    const t = bounds.tStart + ((cssX - plotRect.x) / Math.max(1, plotRect.width)) * (bounds.tEnd - bounds.tStart);
    const timeTolMs = Math.max(2000, ((bounds.tEnd - bounds.tStart) / Math.max(1, plotRect.width)) * 12);
    const priceTol = Math.max(
      this.options.tickSize > 0 ? this.options.tickSize : (this.options.bucket || 1),
      ((bounds.priceTop - bounds.priceBottom) / Math.max(1, plotRect.height)) * 6,
    );
    return inspectAtPoint(this.snapshots, this.trades, this.cvdSeries, {
      t,
      price: p,
      defaultBucket: this.options.bucket || 1,
      timeToleranceMs: timeTolMs,
      priceTolerance: priceTol,
    });
  }

  resize(width, height) {
    if (this._destroyed) return;
    const w = Math.max(320, Math.floor(width || this.container.clientWidth || 1200));
    const h = Math.max(240, Math.floor(height || this.container.clientHeight || 680));
    this._cssW = w;
    this._cssH = h;
    this._dpr = readDevicePixelRatio();
    this.backend.resize(Math.round(w * this._dpr), Math.round(h * this._dpr));
    this.overlay.resize(w, h, this._dpr);
    this._dirtyHeatmap = true;
    this._dirtyOverlay = true;
    this.render();
  }

  scheduleRender() {
    if (this._destroyed || this._rafId) return;
    if (typeof requestAnimationFrame === 'function') {
      this._rafId = requestAnimationFrame(() => {
        this._rafId = 0;
        this.render();
      });
    } else {
      this.render();
    }
  }

  getMetrics() {
    return { ...this._lastMetrics };
  }

  _deriveCvdFromTrades(trades) {
    const secMap = new Map();
    for (let i = 0; i < trades.length; i++) {
      const tr = trades[i];
      if (!tr || !Number.isFinite(Number(tr.t))) continue;
      const sec = Math.floor(Number(tr.t) / 1000) * 1000;
      const buy = Number.isFinite(Number(tr.buyVol)) ? Math.max(0, Number(tr.buyVol)) : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      const sell = Number.isFinite(Number(tr.sellVol)) ? Math.max(0, Number(tr.sellVol)) : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      let entry = secMap.get(sec);
      if (!entry) {
        entry = { t: sec, buyVol: 0, sellVol: 0 };
        secMap.set(sec, entry);
      }
      entry.buyVol += buy;
      entry.sellVol += sell;
    }
    const keys = [...secMap.keys()].sort((a, b) => a - b);
    const out = [];
    let cvd = 0;
    for (const k of keys) {
      const e = secMap.get(k);
      const delta = e.buyVol - e.sellVol;
      cvd += delta;
      out.push({ t: k, buyVol: e.buyVol, sellVol: e.sellVol, delta, cvd });
    }
    return out;
  }

  _computeBounds() {
    if (this.snapshots.length === 0) {
      return { tStart: 0, tEnd: 60_000, priceBottom: 0, priceTop: 100 };
    }
    const firstT = this.snapshots[0].t;
    const lastT = this.snapshots[this.snapshots.length - 1].t;
    const rawSpan = Math.max(5000, lastT - firstT);

    // Prevent giant blocky columns during early live collection (<40 snapshots)
    // while filling 100% width naturally once history accumulates.
    let autoSpan = rawSpan;
    const minWindow = Number(this.options.minInitialTimeWindowMs) > 0
      ? Number(this.options.minInitialTimeWindowMs)
      : 0;
    if (minWindow > 0 && this.snapshots.length >= 2 && this.snapshots.length < 40) {
      const avgDt = rawSpan / (this.snapshots.length - 1);
      const targetMinSpan = Math.min(minWindow, avgDt * 45);
      autoSpan = Math.max(rawSpan, targetMinSpan);
    }

    const span = this.timeWindowMs ? Math.max(5000, this.timeWindowMs) : autoSpan;
    const padMs = span * (this.options.rightPadRatio ?? 0.06);
    const tEnd = this.follow || !Number.isFinite(this.tEndOverride) ? lastT + padMs : this.tEndOverride;
    const tStart = tEnd - span - padMs;

    if (this.autoPrice || !Number.isFinite(this.priceBottom) || !Number.isFinite(this.priceTop)) {
      const wide = computeWidePriceBounds(this.snapshots, {
        tStart,
        tEnd,
        bucket: this.options.bucket || 1,
        initialPriceSpanRatio: this.options.initialPriceSpanRatio ?? 0.008,
      });
      this.priceBottom = wide.priceBottom;
      this.priceTop = wide.priceTop;
    }

    return { tStart, tEnd, priceBottom: this.priceBottom, priceTop: this.priceTop };
  }

  render() {
    if (this._destroyed) return;
    if (this.backend.kind === 'webgl2' && typeof this.backend.isContextLost === 'function' && this.backend.isContextLost()) {
      this._handleWebGLContextLost('detected-context-lost');
      return;
    }

    const layout = computeLayout(this._cssW, this._cssH, this.options);
    if (this.controls) this.controls.syncLayout(layout);

    const { tStart, tEnd, priceBottom, priceTop } = this._computeBounds();
    const { plotRect } = layout;

    // Rasterize grid at crisp resolution with reusable Float32Array (zero per-frame GC churn).
    // Cap Canvas2D grid at 720x480 to keep software draw cost bounded while WebGL2 supports up to 1200x720.
    const maxGridW = this.backend.kind === 'webgl2' ? 1200 : 720;
    const maxGridH = this.backend.kind === 'webgl2' ? 720 : 480;
    const gridW = Math.max(64, Math.min(maxGridW, Math.floor(plotRect.width)));
    const gridH = Math.max(64, Math.min(maxGridH, Math.floor(plotRect.height)));
    const needed = gridW * gridH * 2;
    if (!this._gridBuf || this._gridBuf.length !== needed) {
      this._gridBuf = new Float32Array(needed);
      this._dirtyHeatmap = true;
    }

    const heatmapKey = `${this._snapshotVersion}|${gridW}|${gridH}|${tStart}|${tEnd}|${priceBottom}|${priceTop}|${this.options.palette}|${this.options.mode}|${this.options.gamma}|${this.options.gain}|${this.options.logScale}|${this.options.smoothBands}|${this.options.opacity}|${this.options.lowCutoffPct}|${this.options.highCutoffPct}|${plotRect.x}|${plotRect.y}|${plotRect.width}|${plotRect.height}|${this._dpr}`;
    let stats = this._lastStats;
    if (this._dirtyHeatmap || heatmapKey !== this._lastHeatmapKey) {
      const grid = rasterizeHeatmapGrid(this.snapshots, {
        gridW,
        gridH,
        tStart,
        tEnd,
        priceBottom,
        priceTop,
        defaultBucket: this.options.bucket,
      }, this._gridBuf);

      stats = this.normalizer.updateFromGrid(grid, this.options.gain);
      this._lastStats = stats;
      this.backend.uploadGrid(grid, gridW, gridH);
      const drawn = this.backend.draw({
        minVal: stats.minVal,
        maxVal: stats.maxVal,
        wallThreshold: stats.wallThreshold,
        logScale: this.options.logScale !== false,
        mode: this.options.mode || 'size',
        opacity: this.options.opacity ?? 1.0,
        smoothBands: this.options.smoothBands === true,
        viewport: {
          x: plotRect.x * this._dpr,
          y: plotRect.y * this._dpr,
          width: plotRect.width * this._dpr,
          height: plotRect.height * this._dpr,
        },
      });
      if (drawn === false && this.backend.kind === 'webgl2') {
        this._handleWebGLContextLost('draw-context-lost');
        return;
      }
      this._lastHeatmapKey = heatmapKey;
      this._dirtyHeatmap = false;
      this._heatmapRenderCount += 1;
    }

    this._dirtyOverlay = false;
    this._overlayRenderCount += 1;
    this.overlay.render({
      dpr: this._dpr,
      layout,
      snapshots: this.snapshots,
      trades: this.trades,
      cvdSeries: this.cvdSeries,
      tStart,
      tEnd,
      priceBottom,
      priceTop,
      options: this.options,
      crosshair: this.crosshair,
      backendKind: this.backend.kind,
      symbolLabel: this.options.symbolLabel,
      follow: this.follow,
      autoPrice: this.autoPrice,
      fallbackReason: this._fallbackReason,
      wallThreshold: stats.wallThreshold,
      hasDomControls: Boolean(this.controls),
    });

    const tradeBytes = this.trades.length * 64;
    const cvdBytes = this.cvdSeries.length * 48;
    const gridBytes = this._gridBuf ? this._gridBuf.byteLength : 0;

    this._lastMetrics = {
      backend: this.backend.kind,
      gridW,
      gridH,
      minVal: stats.minVal,
      maxVal: stats.maxVal,
      wallThreshold: stats.wallThreshold,
      nonZeroCells: stats.count,
      snapshotCount: this.snapshots.length,
      tradeCount: this.trades.length,
      cvdCount: this.cvdSeries.length,
      estimatedBytes: this._snapshotBytes + tradeBytes + cvdBytes + gridBytes,
      fallbackCount: this._fallbackCount,
      dpr: this._dpr,
    };
  }

  _hitZone(mx, my, layout) {
    if ((!this.follow || !this.autoPrice) && !this.controls) {
      const rr = getRecenterButtonRect(layout);
      if (mx >= rr.x && mx <= rr.x + rr.width && my >= rr.y && my <= rr.y + rr.height) {
        return 'recenter';
      }
    }
    const { plotRect, timeAxisRect, rightPaneRect, priceColW } = layout;
    if (
      mx >= rightPaneRect.x && mx <= rightPaneRect.x + priceColW
      && my >= plotRect.y && my <= plotRect.y + plotRect.height
    ) {
      return 'price-axis';
    }
    if (
      mx >= timeAxisRect.x && mx <= timeAxisRect.x + timeAxisRect.width
      && my >= timeAxisRect.y && my <= timeAxisRect.y + timeAxisRect.height
    ) {
      return 'time-axis';
    }
    if (
      mx >= plotRect.x && mx <= plotRect.x + plotRect.width
      && my >= plotRect.y && my <= plotRect.y + plotRect.height
    ) {
      return 'plot';
    }
    return 'other';
  }

  _zoomTimeAround(factor, anchorRatio = 0.5) {
    const bounds = this._computeBounds();
    const curSpan = Math.max(5000, bounds.tEnd - bounds.tStart);
    const nextSpan = Math.max(5000, Math.min(24 * 3600_000, curSpan * factor));
    const clampedRatio = Math.max(0, Math.min(1, anchorRatio));
    const anchorT = bounds.tStart + clampedRatio * curSpan;
    this.timeWindowMs = nextSpan;
    if (!this.follow) {
      this.tEndOverride = anchorT + (1 - clampedRatio) * nextSpan;
    }
    if (this.controls) this.controls.syncFromRenderer();
  }

  _zoomPriceAround(factor, anchorRatio = 0.5) {
    const bounds = this._computeBounds();
    const curSpan = Math.max(1e-9, bounds.priceTop - bounds.priceBottom);
    const minSpan = Math.max(1e-6, (this.options.tickSize || this.options.bucket || 1) * 4);
    const nextSpan = Math.max(minSpan, curSpan * factor);
    const clampedRatio = Math.max(0, Math.min(1, anchorRatio));
    const anchor = bounds.priceTop - clampedRatio * curSpan;
    this.autoPrice = false;
    this.priceTop = anchor + clampedRatio * nextSpan;
    this.priceBottom = anchor - (1 - clampedRatio) * nextSpan;
    if (this.controls) this.controls.syncFromRenderer();
  }

  _bindInteractions() {
    const el = this.overlayCanvas;
    if (!el || typeof el.addEventListener !== 'function') return;

    const getLocalPos = e => {
      const rect = typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect()
        : { left: 0, top: 0 };
      return { mx: e.clientX - rect.left, my: e.clientY - rect.top };
    };

    this._onWheel = e => {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const layout = computeLayout(this._cssW, this._cssH, this.options);
      const { plotRect } = layout;
      const { mx, my } = getLocalPos(e);
      const zone = this._hitZone(mx, my, layout);
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX || 0) ? e.deltaY : (e.deltaX || 0);
      const factor = delta > 0 ? 1.15 : 1 / 1.15;

      if (zone === 'time-axis' || e.shiftKey || e.ctrlKey || e.metaKey) {
        const px = Math.max(0, Math.min(1, (mx - plotRect.x) / Math.max(1, plotRect.width)));
        this._zoomTimeAround(factor, px);
      } else {
        const py = Math.max(0, Math.min(1, (my - plotRect.y) / Math.max(1, plotRect.height)));
        this._zoomPriceAround(factor, py);
      }
      this._dirtyHeatmap = true;
      this._dirtyOverlay = true;
      this.scheduleRender();
    };

    this._onMouseDown = e => {
      const layout = computeLayout(this._cssW, this._cssH, this.options);
      const { mx, my } = getLocalPos(e);
      const zone = this._hitZone(mx, my, layout);
      if (zone === 'recenter') {
        this.fitView();
        return;
      }
      if (zone === 'other') return;
      const bounds = this._computeBounds();
      this._drag = {
        mode: zone, // 'plot' | 'price-axis' | 'time-axis'
        x: e.clientX,
        y: e.clientY,
        tStart: bounds.tStart,
        tEnd: bounds.tEnd,
        priceBottom: bounds.priceBottom,
        priceTop: bounds.priceTop,
      };
      if (el.style) {
        el.style.cursor = zone === 'price-axis' ? 'ns-resize' : zone === 'time-axis' ? 'ew-resize' : 'grabbing';
      }
    };

    this._onMouseMove = e => {
      const { mx, my } = getLocalPos(e);
      const layout = computeLayout(this._cssW, this._cssH, this.options);
      const { plotRect } = layout;

      if (this._drag) {
        const dx = e.clientX - this._drag.x;
        const dy = e.clientY - this._drag.y;

        if (this._drag.mode === 'price-axis') {
          // Dragging down zooms out (wider price span), dragging up zooms in
          const scale = Math.exp(dy * 0.006);
          const center = (this._drag.priceTop + this._drag.priceBottom) / 2;
          const half = Math.max(
            (this.options.tickSize || this.options.bucket || 1) * 2,
            ((this._drag.priceTop - this._drag.priceBottom) / 2) * scale,
          );
          this.autoPrice = false;
          this.priceTop = center + half;
          this.priceBottom = center - half;
          if (this.controls) this.controls.syncFromRenderer();
          this.render();
          return;
        }

        if (this._drag.mode === 'time-axis') {
          // Dragging left zooms out (wider time window), dragging right zooms in
          const scale = Math.exp(-dx * 0.006);
          const baseSpan = Math.max(5000, this._drag.tEnd - this._drag.tStart);
          const nextSpan = Math.max(5000, Math.min(24 * 3600_000, baseSpan * scale));
          this.timeWindowMs = nextSpan;
          if (!this.follow) {
            this.tEndOverride = this._drag.tEnd;
          }
          if (this.controls) this.controls.syncFromRenderer();
          this.render();
          return;
        }

        // Plot pan
        const dt = -(dx / Math.max(1, plotRect.width)) * (this._drag.tEnd - this._drag.tStart);
        const dp = (dy / Math.max(1, plotRect.height)) * (this._drag.priceTop - this._drag.priceBottom);
        this.follow = false;
        this.autoPrice = false;
        this.timeWindowMs = this._drag.tEnd - this._drag.tStart;
        this.tEndOverride = this._drag.tEnd + dt;
        this.priceBottom = this._drag.priceBottom + dp;
        this.priceTop = this._drag.priceTop + dp;
        if (this.controls) this.controls.syncFromRenderer();
        this.render();
        return;
      }

      const zone = this._hitZone(mx, my, layout);
      if (el.style) {
        el.style.cursor = zone === 'recenter'
          ? 'pointer'
          : zone === 'price-axis'
            ? 'ns-resize'
            : zone === 'time-axis'
              ? 'ew-resize'
              : 'crosshair';
      }

      const inside = zone === 'plot';
      this.crosshair = { x: mx, y: my, insidePlot: inside };
      this.scheduleRender();
    };

    this._onMouseUp = () => {
      if (!this._drag) return;
      this._drag = null;
      if (el.style) el.style.cursor = 'crosshair';
    };

    this._onMouseLeave = () => {
      if (!this._drag) {
        this.crosshair.insidePlot = false;
        this.scheduleRender();
      }
    };

    this._onDblClick = e => {
      const layout = computeLayout(this._cssW, this._cssH, this.options);
      const { mx, my } = getLocalPos(e);
      const zone = this._hitZone(mx, my, layout);
      if (zone === 'price-axis') {
        this.resetPriceScale();
      } else if (zone === 'time-axis') {
        this.resetTimeScale();
      } else {
        this.fitView();
      }
    };

    el.addEventListener('wheel', this._onWheel, { passive: false });
    el.addEventListener('mousedown', this._onMouseDown);
    el.addEventListener('mousemove', this._onMouseMove);
    el.addEventListener('mouseup', this._onMouseUp);
    el.addEventListener('mouseleave', this._onMouseLeave);
    el.addEventListener('dblclick', this._onDblClick);

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const winUp = () => this._onMouseUp();
      window.addEventListener('mouseup', winUp);
      this._windowListeners.push([window, 'mouseup', winUp]);
    }
  }

  _bindResizeAndDpr() {
    const scheduleResize = () => {
      if (this._destroyed || this._resizeRafId) return;
      const run = () => {
        this._resizeRafId = 0;
        if (this._destroyed) return;
        const w = this.container.clientWidth || this._cssW;
        const h = this.container.clientHeight || this._cssH;
        const dpr = readDevicePixelRatio();
        if (w !== this._cssW || h !== this._cssH || dpr !== this._dpr) {
          this.resize(w, h);
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        this._resizeRafId = requestAnimationFrame(run);
      } else {
        run();
      }
    };

    if (typeof ResizeObserver === 'function' && this._isRealDom) {
      try {
        this._resizeObserver = new ResizeObserver(scheduleResize);
        this._resizeObserver.observe(this.container);
      } catch {
        this._resizeObserver = null;
      }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', scheduleResize);
      this._windowListeners.push([window, 'resize', scheduleResize]);

      if (typeof window.matchMedia === 'function') {
        try {
          const mq = window.matchMedia(`(resolution: ${readDevicePixelRatio()}dppx)`);
          const onDprChange = () => scheduleResize();
          if (typeof mq.addEventListener === 'function') {
            mq.addEventListener('change', onDprChange);
            this._dprMediaQuery = { mq, onDprChange };
          }
        } catch {
          // ignore
        }
      }
    }
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._resizeRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._resizeRafId);
      this._resizeRafId = 0;
    }
    if (this._resizeObserver) {
      try {
        this._resizeObserver.disconnect();
      } catch {
        // ignore
      }
      this._resizeObserver = null;
    }
    if (this._dprMediaQuery) {
      try {
        this._dprMediaQuery.mq.removeEventListener('change', this._dprMediaQuery.onDprChange);
      } catch {
        // ignore
      }
      this._dprMediaQuery = null;
    }
    for (const [target, type, fn] of this._windowListeners) {
      try {
        target.removeEventListener(type, fn);
      } catch {
        // ignore
      }
    }
    this._windowListeners = [];

    const el = this.overlayCanvas;
    if (el && typeof el.removeEventListener === 'function') {
      el.removeEventListener('wheel', this._onWheel);
      el.removeEventListener('mousedown', this._onMouseDown);
      el.removeEventListener('mousemove', this._onMouseMove);
      el.removeEventListener('mouseup', this._onMouseUp);
      el.removeEventListener('mouseleave', this._onMouseLeave);
      el.removeEventListener('dblclick', this._onDblClick);
    }
    if (this.controls) {
      this.controls.destroy();
      this.controls = null;
    }
    this.backend.destroy();
    if (this.heatCanvas.parentNode) this.heatCanvas.parentNode.removeChild(this.heatCanvas);
    if (this.overlayCanvas.parentNode) this.overlayCanvas.parentNode.removeChild(this.overlayCanvas);

    // Release retained buffers so GC reclaims memory immediately
    this.snapshots = [];
    this.trades = [];
    this.cvdSeries = [];
    this._snapshotBytes = 0;
    this._gridBuf = null;
    this._drag = null;
  }
}
