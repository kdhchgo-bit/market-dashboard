/**
 * Commercial Bookmap-grade Canvas2D overlay renderer:
 * - Dotted time/price grid (tick-size aligned)
 * - Best Bid (green) & Best Ask (red) step lines + spread badge
 * - 3D-shaded radial-gradient trade bubbles with whale halo, split-side arc & legible volume labels
 * - Bottom volume histogram cleanly above the time axis (with trade fallback when CVD lacks vol)
 * - Dedicated right pane: Price Axis | COB Ladder (with major wall emphasis) | SVP Profile
 * - Dedicated bottom CVD subpanel (with zero-line) + circular CVD gauge (zero time-axis overlap)
 * - Crosshair + rich Korean hover tooltip (시각, 가격, 매수/매도 잔량, 벽 표시, 체결, CVD)
 * - Built-in canvas recenter pill when panned/zoomed without DOM controls
 */

import {
  computeNiceTicks,
  decimalsForStep,
  extractCobLevels,
  buildSessionVolumeProfile,
  inspectAtPoint,
  formatPrice,
  formatVolume,
} from './rasterizer.js';
import { sampleStops, PALETTE_STOPS } from './colormap.js';

const FONT_MONO = '"JetBrains Mono", "SFMono-Regular", Consolas, ui-monospace, monospace';
const FONT_UI = '"Pretendard", "Inter", -apple-system, BlinkMacSystemFont, sans-serif';

const THEME = Object.freeze({
  gridLine: 'rgba(148, 178, 206, 0.14)',
  divider: 'rgba(148, 178, 206, 0.28)',
  paneBg: '#0b141b',
  headerBg: '#091016',
  textPrimary: '#e2ecf5',
  textMuted: '#8ca0b5',
  bidLine: '#22d37a',
  askLine: '#f24e5a',
  buyBubbleCore: '#34e89e',
  buyBubbleMid: '#10b981',
  buyBubbleEdge: '#065f46',
  sellBubbleCore: '#ff7b82',
  sellBubbleMid: '#ef4444',
  sellBubbleEdge: '#7f1d1d',
  cobBidBar: 'rgba(20, 184, 130, 0.42)',
  cobAskBar: 'rgba(239, 68, 68, 0.42)',
  cobBidWallBar: 'rgba(34, 211, 130, 0.72)',
  cobAskWallBar: 'rgba(251, 113, 80, 0.72)',
  cobWallAccent: '#facc15',
  cobBidText: '#7bf2c2',
  cobAskText: '#fca5a5',
  cvdLine: '#38e8b0',
  cvdNegLine: '#fb7185',
  cvdFillPos: 'rgba(56, 232, 176, 0.12)',
  cvdFillNeg: 'rgba(251, 113, 133, 0.12)',
  livePriceBg: '#1b2b38',
  livePriceBorder: '#38bdf8',
  crosshair: 'rgba(226, 236, 245, 0.45)',
  tooltipBg: 'rgba(9, 16, 23, 0.95)',
  tooltipBorder: 'rgba(56, 189, 248, 0.46)',
});

const KST_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const KST_HM_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function computeLayout(width, height, options = {}) {
  const showLadder = options.showLadder !== false;
  const showSvp = options.showSvp !== false;
  const showSubpanel = options.showSubpanel !== false && options.showCvd !== false;

  const priceColW = 78;
  const cobColW = showLadder ? 66 : 0;
  const svpColW = showSvp ? 66 : 0;
  const rightPaneW = priceColW + cobColW + svpColW;

  const headerH = 22;
  const timeAxisH = 22;
  const desiredSubpanelH = showSubpanel ? Math.max(76, Math.min(130, Math.round(height * 0.19))) : 0;
  const maxSubpanelH = showSubpanel ? Math.max(0, height - headerH - timeAxisH - 80) : 0;
  const subpanelH = showSubpanel ? Math.min(desiredSubpanelH, maxSubpanelH) : 0;
  const plotW = Math.max(60, width - rightPaneW);
  const plotH = Math.max(80, height - headerH - timeAxisH - subpanelH);
  const subpanelY = headerH + plotH + timeAxisH;

  return {
    width,
    height,
    headerH,
    timeAxisH,
    subpanelH,
    priceColW,
    cobColW,
    svpColW,
    rightPaneW,
    plotRect: { x: 0, y: headerH, width: plotW, height: plotH },
    timeAxisRect: { x: 0, y: headerH + plotH, width: plotW, height: timeAxisH },
    subpanelRect: { x: 0, y: subpanelY, width: plotW, height: subpanelH },
    rightPaneRect: { x: plotW, y: 0, width: rightPaneW, height: Math.min(height, subpanelY) },
    gaugeRect: { x: plotW, y: subpanelY, width: rightPaneW, height: subpanelH },
  };
}

export function getRecenterButtonRect(layout) {
  const { plotRect } = layout;
  const w = 122;
  const h = 24;
  return {
    x: Math.max(plotRect.x + 8, plotRect.x + plotRect.width - w - 10),
    y: Math.max(plotRect.y + 8, plotRect.y + plotRect.height - h - 10),
    width: w,
    height: h,
  };
}

function formatClock(ms, spanMs, alwaysSeconds = false) {
  if (!Number.isFinite(ms)) return '';
  try {
    return (alwaysSeconds || spanMs < 6 * 60_000)
      ? KST_TIME_FMT.format(new Date(ms))
      : KST_HM_FMT.format(new Date(ms));
  } catch {
    return '';
  }
}

export class OverlayRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  resize(cssW, cssH, dpr = 1) {
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render(state) {
    const ctx = this.ctx;
    if (!ctx) return;

    const {
      dpr = 1,
      layout,
      snapshots,
      trades,
      cvdSeries,
      tStart,
      tEnd,
      priceBottom,
      priceTop,
      options,
      crosshair,
      backendKind,
      symbolLabel,
      follow = true,
      autoPrice = true,
      fallbackReason = null,
      wallThreshold = NaN,
      hasDomControls = false,
    } = state;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layout.width, layout.height);

    const { plotRect, timeAxisRect, subpanelRect, gaugeRect } = layout;
    const tSpan = Math.max(1, tEnd - tStart);
    const pSpan = Math.max(1e-9, priceTop - priceBottom);

    const timeToX = t => plotRect.x + ((t - tStart) / tSpan) * plotRect.width;
    const priceToY = p => plotRect.y + (1 - (p - priceBottom) / pSpan) * plotRect.height;

    const instrumentTick = Number(options.tickSize) > 0
      ? Number(options.tickSize)
      : (Number(options.bucket) > 0 ? Number(options.bucket) : 0);

    const hasData = snapshots.length > 0;
    const targetTicks = Math.max(6, Math.min(28, Math.floor(plotRect.height / 26)));
    const { step: tickStep, ticks: priceTicks } = hasData
      ? computeNiceTicks(priceBottom, priceTop, targetTicks, instrumentTick)
      : { step: 0, ticks: [] };

    // 1. Top thin status/header bar (TradingView-clean)
    this._drawTopHeader(ctx, layout, {
      symbolLabel,
      backendKind,
      snapshots,
      options,
      follow,
      autoPrice,
      fallbackReason,
    });

    // 2. Dotted price & time gridlines inside plot (skip bogus 0..100 / 09:00 axes when empty)
    this._drawGrid(ctx, plotRect, timeAxisRect, { priceTicks, priceToY, tStart, tEnd, timeToX, hasData });
    if (!hasData) {
      this._drawEmptyState(ctx, plotRect, options);
    }

    // 3. Volume histogram at bottom of plot (Bookmap style, with trade fallback)
    if (options.showVolume !== false && (cvdSeries.length > 0 || trades.length > 0)) {
      this._drawPlotVolumeBars(ctx, plotRect, cvdSeries, trades, timeToX, tStart, tEnd);
    }

    // 4. BBO step lines (Best Bid green, Best Ask red)
    if (options.showBbo !== false && snapshots.length > 0) {
      this._drawBboLines(ctx, plotRect, snapshots, timeToX, priceToY);
    }

    // 5. 3D-shaded Trade Bubbles
    if (options.showBubbles !== false && trades.length > 0) {
      this._drawTradeBubbles(ctx, plotRect, trades, timeToX, priceToY, options);
    }

    // 6. Live edge vertical guide + current price & spread callout
    const latest = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    if (latest) {
      this._drawLiveCallout(ctx, plotRect, latest, timeToX, priceToY, tickStep, instrumentTick);
    }

    // 7. Canvas recenter button when panned/zoomed and DOM controls are not mounted
    if ((!follow || !autoPrice) && !hasDomControls) {
      this._drawRecenterPill(ctx, layout);
    }

    // 8. Right Pane: Price Axis + COB Ladder (with wall highlight) + SVP Profile
    this._drawRightPane(ctx, layout, {
      latest,
      trades,
      priceTicks,
      tickStep,
      instrumentTick,
      priceBottom,
      priceTop,
      priceToY,
      options,
    });

    // 9. Bottom CVD Subpanel + Circular CVD Gauge
    if (layout.subpanelH > 0) {
      this._drawCvdSubpanel(ctx, subpanelRect, gaugeRect, cvdSeries, timeToX, tStart, tEnd, options);
    }

    // 10. Crosshair & Rich Korean Tooltip (시각, 가격, 잔량, 벽, 체결, CVD)
    if (hasData && crosshair && crosshair.insidePlot) {
      this._drawCrosshair(ctx, layout, crosshair, {
        snapshots,
        trades,
        cvdSeries,
        tStart,
        tEnd,
        priceBottom,
        priceTop,
        tickStep,
        instrumentTick,
        wallThreshold,
        options,
      });
    }

    ctx.restore();
  }

  _drawTopHeader(ctx, layout, { symbolLabel, backendKind, snapshots, options, follow, autoPrice, fallbackReason }) {
    ctx.fillStyle = THEME.headerBg;
    ctx.fillRect(0, 0, layout.width, layout.headerH);
    ctx.strokeStyle = THEME.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, layout.headerH - 0.5);
    ctx.lineTo(layout.width, layout.headerH - 0.5);
    ctx.stroke();

    // Symbol pill badge
    const label = symbolLabel || 'BTCUSDT PERP';
    ctx.font = `600 11px ${FONT_UI}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(label, 10, layout.headerH / 2);
    const labelW = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 7;

    const badgeText = backendKind === 'webgl2'
      ? 'WebGL2 GPU'
      : fallbackReason ? 'Canvas2D 폴백' : 'Canvas2D';
    const trackText = follow && autoPrice ? '자동 추적' : '수동 보기';
    const metaText = `${badgeText} · ${snapshots.length}스냅샷 · 팔레트: ${options.palette || 'bookmap'} · ${trackText}`;
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle = fallbackReason ? '#fbbf24' : THEME.textMuted;
    ctx.fillText(metaText, Math.max(124, Math.ceil(10 + labelW + 14)), layout.headerH / 2);

    // Right pane column headers
    const rx = layout.rightPaneRect.x;
    ctx.fillStyle = THEME.textMuted;
    ctx.font = `600 10.5px ${FONT_UI}`;
    ctx.textAlign = 'right';
    ctx.fillText('가격', rx + layout.priceColW - 8, layout.headerH / 2);
    if (layout.cobColW > 0) {
      ctx.fillText('COB', rx + layout.priceColW + layout.cobColW - 8, layout.headerH / 2);
    }
    if (layout.svpColW > 0) {
      ctx.fillText('SVP', rx + layout.priceColW + layout.cobColW + layout.svpColW - 8, layout.headerH / 2);
    }
  }

  _drawEmptyState(ctx, plotRect, options = {}) {
    if (!plotRect || plotRect.width < 40 || plotRect.height < 24) return;
    const cx = plotRect.x + plotRect.width / 2;
    const cy = plotRect.y + plotRect.height / 2;
    const reason = typeof options?.emptyReason === 'string' ? options.emptyReason.trim() : '';
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 12px ${FONT_UI}`;
    ctx.fillStyle = THEME.textMuted;
    ctx.fillText('호가 스냅샷 수집 대기 중', cx, reason ? cy - 9 : cy);
    if (reason) {
      ctx.font = `500 11px ${FONT_UI}`;
      ctx.fillStyle = THEME.textDim;
      ctx.fillText(reason, cx, cy + 10);
    }
    ctx.restore();
  }

  _drawGrid(ctx, plotRect, timeAxisRect, { priceTicks, priceToY, tStart, tEnd, timeToX, hasData = true }) {
    if (!hasData) {
      ctx.fillStyle = THEME.headerBg;
      ctx.fillRect(timeAxisRect.x, timeAxisRect.y, timeAxisRect.width, timeAxisRect.height);
      ctx.strokeStyle = THEME.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(timeAxisRect.x, timeAxisRect.y + 0.5);
      ctx.lineTo(timeAxisRect.x + timeAxisRect.width, timeAxisRect.y + 0.5);
      ctx.stroke();
      return;
    }
    ctx.save();
    ctx.strokeStyle = THEME.gridLine;
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 3]);

    for (let i = 0; i < priceTicks.length; i++) {
      const y = Math.round(priceToY(priceTicks[i])) + 0.5;
      if (y < plotRect.y + 4 || y > plotRect.y + plotRect.height - 4) continue;
      ctx.beginPath();
      ctx.moveTo(plotRect.x, y);
      ctx.lineTo(plotRect.x + plotRect.width, y);
      ctx.stroke();
    }

    // Time gridlines & dedicated time axis strip
    const tSpan = tEnd - tStart;
    const count = Math.max(4, Math.min(10, Math.floor(plotRect.width / 120)));
    const rawStep = tSpan / count;
    const timeSteps = [1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000];
    let stepMs = timeSteps[timeSteps.length - 1];
    for (const s of timeSteps) {
      if (s >= rawStep) {
        stepMs = s;
        break;
      }
    }

    const firstT = Math.ceil(tStart / stepMs) * stepMs;
    const timeTicks = [];
    for (let t = firstT; t <= tEnd; t += stepMs) {
      const x = timeToX(t);
      if (x > plotRect.x + 28 && x < plotRect.x + plotRect.width - 28) {
        timeTicks.push({ t, x });
        const gx = Math.round(x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, plotRect.y);
        ctx.lineTo(gx, plotRect.y + plotRect.height);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Dedicated time axis strip (never overlaps CVD!)
    ctx.fillStyle = THEME.headerBg;
    ctx.fillRect(timeAxisRect.x, timeAxisRect.y, timeAxisRect.width, timeAxisRect.height);
    ctx.strokeStyle = THEME.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(timeAxisRect.x, timeAxisRect.y + 0.5);
    ctx.lineTo(timeAxisRect.x + timeAxisRect.width, timeAxisRect.y + 0.5);
    ctx.stroke();

    ctx.fillStyle = THEME.textMuted;
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const tk of timeTicks) {
      ctx.fillText(formatClock(tk.t, tSpan), tk.x, timeAxisRect.y + timeAxisRect.height / 2);
    }
  }

  _drawPlotVolumeBars(ctx, plotRect, cvdSeries, trades, timeToX, tStart, tEnd) {
    let maxVol = 0;
    const visible = [];
    for (let i = 0; i < cvdSeries.length; i++) {
      const pt = cvdSeries[i];
      if (!pt || pt.t < tStart || pt.t > tEnd) continue;
      const buy = Number(pt.buyVol) > 0 ? Number(pt.buyVol) : 0;
      const sell = Number(pt.sellVol) > 0 ? Number(pt.sellVol) : 0;
      let total = buy + sell;
      if (!(total > 0) && Number.isFinite(pt.delta) && pt.delta !== 0) {
        total = Math.abs(pt.delta);
        visible.push({
          t: pt.t,
          buyVol: pt.delta > 0 ? total : 0,
          sellVol: pt.delta < 0 ? total : 0,
          total,
        });
      } else if (total > 0) {
        visible.push({ t: pt.t, buyVol: buy, sellVol: sell, total });
      }
      if (total > maxVol) maxVol = total;
    }

    // Fallback: derive time-bucketed volume bars directly from trades if CVD lacks volume
    if (visible.length === 0 && Array.isArray(trades) && trades.length > 0) {
      const bucketMs = Math.max(1000, Math.round((tEnd - tStart) / Math.max(24, Math.min(120, Math.floor(plotRect.width / 8)))));
      const map = new Map();
      for (let i = 0; i < trades.length; i++) {
        const tr = trades[i];
        if (!tr || !Number.isFinite(tr.t) || tr.t < tStart || tr.t > tEnd) continue;
        const buy = Number.isFinite(Number(tr.buyVol)) ? Math.max(0, Number(tr.buyVol)) : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
        const sell = Number.isFinite(Number(tr.sellVol)) ? Math.max(0, Number(tr.sellVol)) : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
        if (buy + sell <= 0) continue;
        const bt = Math.floor(tr.t / bucketMs) * bucketMs;
        let e = map.get(bt);
        if (!e) {
          e = { t: bt, buyVol: 0, sellVol: 0, total: 0 };
          map.set(bt, e);
        }
        e.buyVol += buy;
        e.sellVol += sell;
        e.total += buy + sell;
      }
      for (const e of map.values()) {
        visible.push(e);
        if (e.total > maxVol) maxVol = e.total;
      }
    }

    if (visible.length === 0 || !(maxVol > 0)) return;

    const maxBarH = Math.min(48, plotRect.height * 0.14);
    const barW = Math.max(2, Math.min(8, (plotRect.width / Math.max(20, visible.length)) * 0.72));
    const baseY = plotRect.y + plotRect.height;

    ctx.save();
    for (let i = 0; i < visible.length; i++) {
      const pt = visible[i];
      const x = timeToX(pt.t);
      const h = (pt.total / maxVol) * maxBarH;
      if (h < 1) continue;
      ctx.fillStyle = pt.buyVol >= pt.sellVol ? 'rgba(34, 211, 122, 0.72)' : 'rgba(242, 78, 90, 0.72)';
      ctx.fillRect(x - barW / 2, baseY - h, barW, h);
    }
    ctx.restore();
  }

  _drawBboLines(ctx, plotRect, snapshots, timeToX, priceToY) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotRect.x, plotRect.y, plotRect.width, plotRect.height);
    ctx.clip();

    const drawStepPath = (getter, color) => {
      ctx.beginPath();
      let started = false;
      let prevY = NaN;
      for (let i = 0; i < snapshots.length; i++) {
        const s = snapshots[i];
        const p = getter(s);
        if (!Number.isFinite(p)) continue;
        const x = timeToX(s.t);
        const y = priceToY(p);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, prevY);
          ctx.lineTo(x, y);
        }
        prevY = y;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    drawStepPath(s => s.bestBid, THEME.bidLine);
    drawStepPath(s => s.bestAsk, THEME.askLine);
    ctx.restore();
  }

  _drawTradeBubbles(ctx, plotRect, trades, timeToX, priceToY, options) {
    const minVol = Number.isFinite(Number(options.bubbleMinVol)) ? Math.max(0, Number(options.bubbleMinVol)) : 0;
    const scale = Number.isFinite(Number(options.bubbleScale)) && Number(options.bubbleScale) > 0 ? Number(options.bubbleScale) : 1.0;

    // Collect visible trades & compute reference p92 volume
    const visible = [];
    const vols = [];
    for (let i = 0; i < trades.length; i++) {
      const tr = trades[i];
      if (!tr) continue;
      const buy = Number.isFinite(Number(tr.buyVol)) ? Math.max(0, Number(tr.buyVol)) : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      const sell = Number.isFinite(Number(tr.sellVol)) ? Math.max(0, Number(tr.sellVol)) : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      const total = buy + sell;
      if (!(total > minVol)) continue;
      const x = timeToX(tr.t);
      const y = priceToY(tr.price);
      if (x < plotRect.x - 24 || x > plotRect.x + plotRect.width + 24) continue;
      if (y < plotRect.y - 24 || y > plotRect.y + plotRect.height + 24) continue;
      visible.push({ x, y, buy, sell, total });
      vols.push(total);
    }
    if (visible.length === 0) return;

    vols.sort((a, b) => a - b);
    const refVol = vols[Math.min(vols.length - 1, Math.floor(vols.length * 0.92))] || vols[vols.length - 1] || 1;
    const whaleVol = vols[Math.min(vols.length - 1, Math.floor(vols.length * 0.97))] || refVol;

    // Draw smaller bubbles first, larger bubbles on top
    visible.sort((a, b) => a.total - b.total);

    ctx.save();
    ctx.beginPath();
    ctx.rect(plotRect.x, plotRect.y, plotRect.width, plotRect.height);
    ctx.clip();

    for (let i = 0; i < visible.length; i++) {
      const b = visible[i];
      const ratio = Math.sqrt(b.total / Math.max(1e-9, refVol));
      const r = Math.max(3.2, Math.min(22, (3.2 + ratio * 11.5) * scale));
      const isBuy = b.buy >= b.sell;

      // Whale halo glow
      if (b.total >= whaleVol && r >= 10) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, r + 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isBuy ? 'rgba(52, 232, 158, 0.22)' : 'rgba(255, 100, 110, 0.22)';
        ctx.fill();
      }

      // 3D radial sphere gradient (Bookmap look)
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      if (typeof ctx.createRadialGradient === 'function') {
        const grad = ctx.createRadialGradient(b.x - r * 0.3, b.y - r * 0.3, r * 0.1, b.x, b.y, r);
        if (isBuy) {
          grad.addColorStop(0, THEME.buyBubbleCore);
          grad.addColorStop(0.65, THEME.buyBubbleMid);
          grad.addColorStop(1, THEME.buyBubbleEdge);
        } else {
          grad.addColorStop(0, THEME.sellBubbleCore);
          grad.addColorStop(0.65, THEME.sellBubbleMid);
          grad.addColorStop(1, THEME.sellBubbleEdge);
        }
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = isBuy ? THEME.buyBubbleMid : THEME.sellBubbleMid;
      }
      ctx.globalAlpha = 0.88;
      ctx.fill();

      // Subtle split-side arc when both buy & sell executions coexist in the same bubble
      const minority = Math.min(b.buy, b.sell);
      if (minority > 0 && minority / b.total >= 0.2 && r >= 6) {
        const sweep = (minority / b.total) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r - 1, -Math.PI / 2, -Math.PI / 2 + sweep);
        ctx.strokeStyle = isBuy ? '#fca5a5' : '#86efac';
        ctx.lineWidth = Math.max(1.5, r * 0.18);
        ctx.globalAlpha = 0.85;
        ctx.stroke();
      }

      ctx.globalAlpha = 0.96;
      ctx.lineWidth = 1;
      ctx.strokeStyle = isBuy ? '#86efac' : '#fca5a5';
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.stroke();

      // Volume text inside large bubbles with crisp dark halo for legibility over bright walls
      if (r >= 11.5) {
        const volStr = formatVolume(b.total);
        ctx.globalAlpha = 1;
        ctx.font = `700 ${Math.min(10.5, Math.round(r * 0.65))}px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (typeof ctx.strokeText === 'function') {
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = 'rgba(6, 12, 18, 0.82)';
          ctx.strokeText(volStr, b.x, b.y);
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillText(volStr, b.x, b.y);
      }
    }

    ctx.restore();
  }

  _drawLiveCallout(ctx, plotRect, latest, timeToX, priceToY, tickStep, instrumentTick) {
    const x = Math.min(plotRect.x + plotRect.width - 2, timeToX(latest.t));
    const y = priceToY(latest.mid);
    if (!Number.isFinite(y) || y < plotRect.y || y > plotRect.y + plotRect.height) return;

    // Live vertical timeline
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 236, 245, 0.38)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, plotRect.y);
    ctx.lineTo(Math.round(x) + 0.5, plotRect.y + plotRect.height);
    ctx.stroke();

    // Spread & mid badge (tick-size aligned)
    const spread = Number.isFinite(latest.bestAsk) && Number.isFinite(latest.bestBid)
      ? Math.max(0, latest.bestAsk - latest.bestBid)
      : 0;
    const spreadDec = decimalsForStep(instrumentTick > 0 ? instrumentTick : tickStep);
    const label = `${formatPrice(latest.mid, tickStep, instrumentTick)} (${spread.toFixed(Math.max(spreadDec, spread < 1 ? 2 : 1))})`;
    ctx.font = `600 10.5px ${FONT_MONO}`;
    const textW = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 6.5;
    const boxW = textW + 12;
    const boxH = 18;
    const bx = Math.max(plotRect.x + 6, Math.min(plotRect.x + plotRect.width - boxW - 4, x + 6));
    const by = Math.max(plotRect.y + 4, Math.min(plotRect.y + plotRect.height - boxH - 4, y - boxH / 2));

    ctx.fillStyle = THEME.livePriceBg;
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = THEME.livePriceBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 6, by + boxH / 2);
    ctx.restore();
  }

  _drawRecenterPill(ctx, layout) {
    const r = getRecenterButtonRect(layout);
    ctx.save();
    ctx.fillStyle = 'rgba(12, 23, 33, 0.94)';
    ctx.fillRect(r.x, r.y, r.width, r.height);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.width - 1, r.height - 1);
    ctx.font = `600 11px ${FONT_UI}`;
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('현재가 추적 복귀', r.x + r.width / 2, r.y + r.height / 2);
    ctx.restore();
  }

  _drawRightPane(ctx, layout, { latest, trades, priceTicks, tickStep, instrumentTick, priceBottom, priceTop, priceToY, options }) {
    const { rightPaneRect, plotRect, priceColW, cobColW, svpColW } = layout;
    const rx = rightPaneRect.x;
    const topY = plotRect.y;
    const paneH = plotRect.height + layout.timeAxisH;

    // Pane background
    ctx.fillStyle = THEME.paneBg;
    ctx.fillRect(rx, topY, rightPaneRect.width, paneH);

    // Column dividers
    ctx.strokeStyle = THEME.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rx + 0.5, 0);
    ctx.lineTo(rx + 0.5, layout.height);
    if (cobColW > 0) {
      ctx.moveTo(rx + priceColW + 0.5, 0);
      ctx.lineTo(rx + priceColW + 0.5, topY + paneH);
    }
    if (svpColW > 0) {
      ctx.moveTo(rx + priceColW + cobColW + 0.5, 0);
      ctx.lineTo(rx + priceColW + cobColW + 0.5, topY + paneH);
    }
    ctx.stroke();

    // Price ticks
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle = THEME.textPrimary;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < priceTicks.length; i++) {
      const p = priceTicks[i];
      const y = priceToY(p);
      if (y < topY + 6 || y > topY + plotRect.height - 6) continue;
      ctx.fillText(formatPrice(p, tickStep, instrumentTick), rx + priceColW - 6, y);
    }

    // Current mid highlight pill on Price Axis
    if (latest && Number.isFinite(latest.mid)) {
      const y = priceToY(latest.mid);
      if (y >= topY + 8 && y <= topY + plotRect.height - 8) {
        ctx.fillStyle = '#0ea5e9';
        ctx.fillRect(rx + 2, y - 9, priceColW - 4, 18);
        ctx.fillStyle = '#04121b';
        ctx.font = `700 10.5px ${FONT_MONO}`;
        ctx.fillText(formatPrice(latest.mid, tickStep, instrumentTick), rx + priceColW - 6, y);
      }
    }

    const rowStep = Math.max(
      instrumentTick > 0 ? instrumentTick : tickStep / 2,
      (priceTop - priceBottom) / Math.max(12, Math.floor(plotRect.height / 15)),
    );

    // COB Ladder bars + numbers (independent of SVP, with major resting wall emphasis)
    if (cobColW > 0 && latest && options.showLadder !== false) {
      const cob = extractCobLevels(latest, { priceBottom, priceTop, step: rowStep });
      const cobX = rx + priceColW;
      const barH = Math.max(3, Math.min(13, (plotRect.height / Math.max(12, cob.bids.length + cob.asks.length)) * 0.85));
      const drawCobList = (levels, isAsk) => {
        let lastLabelY = -Infinity;
        for (let i = 0; i < levels.length; i++) {
          const [p, q] = levels[i];
          const y = priceToY(p);
          if (y < topY + 4 || y > topY + plotRect.height - 4) continue;
          const isWall = cob.wallQty > 0 && q >= cob.wallQty;
          const w = cob.maxQty > 0 ? Math.max(2, (q / cob.maxQty) * (cobColW - 6)) : 0;
          ctx.fillStyle = isWall
            ? (isAsk ? THEME.cobAskWallBar : THEME.cobBidWallBar)
            : (isAsk ? THEME.cobAskBar : THEME.cobBidBar);
          ctx.fillRect(cobX + 2, y - barH / 2, w, barH);
          if (isWall) {
            ctx.fillStyle = THEME.cobWallAccent;
            ctx.fillRect(cobX + 2, y - barH / 2, 2, barH);
          }
          if (Math.abs(y - lastLabelY) >= 13 || isWall) {
            ctx.fillStyle = isWall ? '#fef08a' : (isAsk ? THEME.cobAskText : THEME.cobBidText);
            ctx.font = `${isWall ? '700' : '500'} 10px ${FONT_MONO}`;
            ctx.textAlign = 'right';
            ctx.fillText(formatVolume(q), cobX + cobColW - 5, y);
            lastLabelY = y;
          }
        }
      };
      drawCobList(cob.asks, true);
      drawCobList(cob.bids, false);
    }

    // SVP (Session Volume Profile) bars + numbers (independent of COB)
    if (svpColW > 0 && trades.length > 0 && options.showSvp !== false) {
      const svp = buildSessionVolumeProfile(trades, { priceBottom, priceTop, step: rowStep });
      const svpX = rx + priceColW + cobColW;
      const barH = Math.max(3, Math.min(13, (plotRect.height / Math.max(12, svp.bins.length)) * 0.85));
      let lastLabelY = -Infinity;
      for (let i = 0; i < svp.bins.length; i++) {
        const b = svp.bins[i];
        const y = priceToY(b.price);
        if (y < topY + 4 || y > topY + plotRect.height - 4) continue;
        const ratio = svp.maxVol > 0 ? b.totalVol / svp.maxVol : 0;
        const w = Math.max(2, ratio * (svpColW - 6));
        const [r, g, bl] = sampleStops(0.25 + ratio * 0.72, PALETTE_STOPS.bookmap);
        ctx.fillStyle = `rgba(${r}, ${g}, ${bl}, 0.68)`;
        ctx.fillRect(svpX + 2, y - barH / 2, w, barH);
        if (Math.abs(y - lastLabelY) >= 13) {
          ctx.fillStyle = b.price === svp.pocPrice ? '#fef08a' : THEME.textPrimary;
          ctx.font = `${b.price === svp.pocPrice ? '700' : '500'} 10px ${FONT_MONO}`;
          ctx.textAlign = 'right';
          ctx.fillText(formatVolume(b.totalVol), svpX + svpColW - 5, y);
          lastLabelY = y;
        }
      }
    }
  }

  _drawCvdSubpanel(ctx, subpanelRect, gaugeRect, cvdSeries, timeToX, tStart, tEnd, options) {
    // Panel background & top border
    ctx.fillStyle = THEME.paneBg;
    ctx.fillRect(subpanelRect.x, subpanelRect.y, subpanelRect.width + gaugeRect.width, subpanelRect.height);
    ctx.strokeStyle = THEME.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, subpanelRect.y + 0.5);
    ctx.lineTo(subpanelRect.width + gaugeRect.width, subpanelRect.y + 0.5);
    ctx.stroke();

    const visible = [];
    let minCvd = Infinity;
    let maxCvd = -Infinity;
    for (let i = 0; i < cvdSeries.length; i++) {
      const pt = cvdSeries[i];
      if (!pt || pt.t < tStart || pt.t > tEnd || !Number.isFinite(pt.cvd)) continue;
      visible.push(pt);
      if (pt.cvd < minCvd) minCvd = pt.cvd;
      if (pt.cvd > maxCvd) maxCvd = pt.cvd;
    }

    const padY = 10;
    const innerH = Math.max(16, subpanelRect.height - padY * 2);
    if (visible.length === 0) {
      ctx.fillStyle = THEME.textMuted;
      ctx.font = `500 11px ${FONT_UI}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('CVD 데이터 대기 중', subpanelRect.x + 12, subpanelRect.y + subpanelRect.height / 2);
      this._drawCircularCvdGauge(ctx, gaugeRect, NaN, 0, 1);
      return;
    }

    if (maxCvd === minCvd) {
      maxCvd += 1;
      minCvd -= 1;
    }
    const cvdToY = v => subpanelRect.y + padY + (1 - (v - minCvd) / (maxCvd - minCvd)) * innerH;

    // Horizontal reference gridlines in CVD subpanel
    ctx.save();
    ctx.strokeStyle = THEME.gridLine;
    ctx.lineWidth = 1;
    const midVal = (minCvd + maxCvd) / 2;
    const refVals = [maxCvd, midVal, minCvd];
    for (const rv of refVals) {
      const y = Math.round(cvdToY(rv)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(subpanelRect.x, y);
      ctx.lineTo(subpanelRect.x + subpanelRect.width, y);
      ctx.stroke();
      ctx.fillStyle = THEME.textMuted;
      ctx.font = `500 9.5px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(formatVolume(rv), subpanelRect.x + 6, y - 1);
    }

    // Subtle zero baseline if CVD crosses zero
    if (minCvd < 0 && maxCvd > 0) {
      const zy = Math.round(cvdToY(0)) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 178, 206, 0.34)';
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(subpanelRect.x, zy);
      ctx.lineTo(subpanelRect.x + subpanelRect.width, zy);
      ctx.stroke();
      ctx.restore();
    }

    // CVD step-line + subtle area fill
    if (options.showCvd !== false) {
      const lastCvd = visible[visible.length - 1].cvd;
      const isPos = lastCvd >= visible[0].cvd;
      const strokeCol = isPos ? THEME.cvdLine : THEME.cvdNegLine;
      const fillCol = isPos ? THEME.cvdFillPos : THEME.cvdFillNeg;

      ctx.beginPath();
      let prevY = cvdToY(visible[0].cvd);
      ctx.moveTo(timeToX(visible[0].t), prevY);
      for (let i = 1; i < visible.length; i++) {
        const x = timeToX(visible[i].t);
        const y = cvdToY(visible[i].cvd);
        ctx.lineTo(x, prevY);
        ctx.lineTo(x, y);
        prevY = y;
      }
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Fill under curve
      ctx.lineTo(timeToX(visible[visible.length - 1].t), subpanelRect.y + subpanelRect.height - 2);
      ctx.lineTo(timeToX(visible[0].t), subpanelRect.y + subpanelRect.height - 2);
      ctx.closePath();
      ctx.fillStyle = fillCol;
      ctx.fill();

      // Circular CVD Gauge in right bottom corner (Bookmap signature!)
      this._drawCircularCvdGauge(ctx, gaugeRect, lastCvd, minCvd, maxCvd);
    }
    ctx.restore();
  }

  _drawCircularCvdGauge(ctx, gaugeRect, lastCvd, minCvd, maxCvd) {
    const radius = Math.max(18, Math.min(34, Math.min(gaugeRect.width, gaugeRect.height) * 0.38));
    const cx = gaugeRect.x + gaugeRect.width / 2;
    const cy = gaugeRect.y + gaugeRect.height / 2;
    const ringW = Math.max(3, radius * 0.14);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#091118';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, radius - ringW / 2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(148, 178, 206, 0.22)';
    ctx.lineWidth = ringW;
    ctx.stroke();

    if (Number.isFinite(lastCvd)) {
      const absMax = Math.max(Math.abs(minCvd), Math.abs(maxCvd), 1e-6);
      const ratio = Math.min(1, Math.max(0.15, Math.abs(lastCvd) / absMax));
      ctx.beginPath();
      ctx.arc(cx, cy, radius - ringW / 2, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
      ctx.strokeStyle = lastCvd >= 0 ? THEME.cvdLine : THEME.cvdNegLine;
      ctx.lineWidth = ringW;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 9.5px ${FONT_UI}`;
    ctx.fillStyle = THEME.textMuted;
    ctx.fillText('CVD', cx, cy - radius * 0.24);

    ctx.font = `700 11px ${FONT_MONO}`;
    ctx.fillStyle = Number.isFinite(lastCvd) ? THEME.textPrimary : THEME.textMuted;
    ctx.fillText(Number.isFinite(lastCvd) ? formatVolume(lastCvd) : '--', cx, cy + radius * 0.22);
    ctx.restore();
  }

  _drawCrosshair(ctx, layout, crosshair, {
    snapshots,
    trades,
    cvdSeries,
    tStart,
    tEnd,
    priceBottom,
    priceTop,
    tickStep,
    instrumentTick,
    wallThreshold,
    options,
  }) {
    const { plotRect, timeAxisRect, rightPaneRect } = layout;
    const { x, y } = crosshair;
    ctx.save();
    ctx.strokeStyle = THEME.crosshair;
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);

    ctx.beginPath();
    ctx.moveTo(plotRect.x, Math.round(y) + 0.5);
    ctx.lineTo(plotRect.x + plotRect.width, Math.round(y) + 0.5);
    ctx.moveTo(Math.round(x) + 0.5, plotRect.y);
    ctx.lineTo(Math.round(x) + 0.5, plotRect.y + plotRect.height);
    ctx.stroke();
    ctx.restore();

    const p = priceTop - ((y - plotRect.y) / plotRect.height) * (priceTop - priceBottom);
    const t = tStart + ((x - plotRect.x) / plotRect.width) * (tEnd - tStart);

    // Price label pill
    const pStr = formatPrice(p, tickStep, instrumentTick);
    ctx.fillStyle = '#334155';
    ctx.fillRect(rightPaneRect.x + 2, y - 9, layout.priceColW - 4, 18);
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 10.5px ${FONT_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(pStr, rightPaneRect.x + layout.priceColW - 6, y);

    // Time label pill
    const tStr = formatClock(t, tEnd - tStart, true);
    ctx.fillStyle = '#334155';
    const pillW = 68;
    const pillX = Math.max(timeAxisRect.x + 2, Math.min(timeAxisRect.x + timeAxisRect.width - pillW - 2, x - pillW / 2));
    ctx.fillRect(pillX, timeAxisRect.y + 2, pillW, timeAxisRect.height - 4);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(tStr, pillX + pillW / 2, timeAxisRect.y + timeAxisRect.height / 2);

    // Inspect orderbook depth, trades, and CVD at crosshair (t, p)
    const timeTolMs = Math.max(2000, ((tEnd - tStart) / Math.max(1, plotRect.width)) * 12);
    const priceTol = Math.max(
      instrumentTick > 0 ? instrumentTick : (options.bucket || 1),
      ((priceTop - priceBottom) / Math.max(1, plotRect.height)) * 6,
    );
    const info = inspectAtPoint(snapshots, trades, cvdSeries, {
      t,
      price: p,
      defaultBucket: options.bucket || 1,
      timeToleranceMs: timeTolMs,
      priceTolerance: priceTol,
    });

    this._drawCrosshairTooltip(ctx, plotRect, x, y, { tStr, pStr, info, wallThreshold });
  }

  _drawCrosshairTooltip(ctx, plotRect, x, y, { tStr, pStr, info, wallThreshold = NaN }) {
    const isWall = Number.isFinite(wallThreshold) && wallThreshold > 0 && info.totalResting >= wallThreshold;
    const rows = [
      { label: '시각', value: tStr, color: '#e2ecf5' },
      { label: '가격', value: pStr, color: '#7dd3fc' },
    ];

    if (info.bidQty > 0 || info.askQty > 0) {
      const wallTag = isWall ? ' [벽]' : '';
      if (info.bidQty > 0) {
        rows.push({ label: '매수 잔량', value: `${formatVolume(info.bidQty)}${wallTag}`, color: isWall ? '#fef08a' : '#7bf2c2' });
      }
      if (info.askQty > 0) {
        rows.push({ label: '매도 잔량', value: `${formatVolume(info.askQty)}${wallTag}`, color: isWall ? '#fef08a' : '#fca5a5' });
      }
    } else {
      rows.push({ label: '호가 잔량', value: '0', color: '#8ca0b5' });
    }

    if (info.tradeTotalVol > 0) {
      const sign = info.tradeDelta >= 0 ? '+' : '';
      rows.push({
        label: '체결',
        value: `매수 ${formatVolume(info.tradeBuyVol)} / 매도 ${formatVolume(info.tradeSellVol)}`,
        color: info.tradeDelta >= 0 ? '#34e89e' : '#ff7b82',
      });
      rows.push({
        label: '체결 델타',
        value: `${sign}${formatVolume(info.tradeDelta)} (${info.tradeCount}건)`,
        color: info.tradeDelta >= 0 ? '#34e89e' : '#ff7b82',
      });
    } else {
      rows.push({ label: '체결', value: '없음', color: '#8ca0b5' });
    }

    if (Number.isFinite(info.cvd)) {
      rows.push({
        label: 'CVD',
        value: formatVolume(info.cvd),
        color: info.cvd >= 0 ? '#38e8b0' : '#fb7185',
      });
    }

    const lineH = 16;
    const padX = 10;
    const padY = 7;
    const boxW = 216;
    const boxH = padY * 2 + rows.length * lineH;

    // Auto-flip tooltip so it stays cleanly inside plotRect
    let bx = x + 14;
    if (bx + boxW > plotRect.x + plotRect.width - 8) {
      bx = x - boxW - 14;
    }
    bx = Math.max(plotRect.x + 6, bx);

    let by = y - boxH / 2;
    if (by < plotRect.y + 6) by = plotRect.y + 6;
    if (by + boxH > plotRect.y + plotRect.height - 6) {
      by = plotRect.y + plotRect.height - boxH - 6;
    }

    ctx.save();
    ctx.fillStyle = THEME.tooltipBg;
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = isWall ? 'rgba(250, 204, 21, 0.72)' : THEME.tooltipBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

    ctx.textBaseline = 'middle';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ry = by + padY + i * lineH + lineH / 2;
      ctx.font = `500 10.5px ${FONT_UI}`;
      ctx.fillStyle = THEME.textMuted;
      ctx.textAlign = 'left';
      ctx.fillText(r.label, bx + padX, ry);

      ctx.font = `600 10.5px ${FONT_MONO}`;
      ctx.fillStyle = r.color;
      ctx.textAlign = 'right';
      ctx.fillText(r.value, bx + boxW - padX, ry);
    }
    ctx.restore();
  }
}
