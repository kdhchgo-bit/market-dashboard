// Dimmed OHLC placeholder candles + honest Korean status overlay for footprint bars
// whose historical tick backfill has not yet arrived (or is unavailable).
// Never fabricates trade, volume, or bid/ask data.

import { formatUserError } from './error-format.js';

function formatDurationKo(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalSec = Math.max(1, Math.ceil(n / 1000));
  if (totalSec < 60) return `${totalSec}초`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}분 ${sec}초` : `${min}분`;
}

export function resolveMissingBarStatusLabel(backfill, visibleMissingCount = 0) {
  const bf = backfill && typeof backfill === 'object' ? backfill : {};
  const state = typeof bf.state === 'string' ? bf.state : 'idle';
  const phase = typeof bf.phase === 'string' ? bf.phase : '';
  const reason = typeof bf.reason === 'string' ? bf.reason.trim() : '';
  const retryAfterMs = Number.isFinite(bf.retryAfterMs) && bf.retryAfterMs > 0 ? bf.retryAfterMs : 0;
  const etaMs = Number.isFinite(bf.etaMs) && bf.etaMs > 0
    ? bf.etaMs
    : (Number.isFinite(bf.remainingMs) && bf.remainingMs > 0 ? bf.remainingMs : 0);
  const reasonSecMatch = reason.match(/(\d+)\s*(?:초|s\b)/i);
  const parsedWaitMs = reasonSecMatch ? Number(reasonSecMatch[1]) * 1000 : 0;
  const isWaiting = Boolean(
    bf.rateLimited
    || state === 'waiting'
    || state === 'rate-limited'
    || phase === 'rate_limit'
    || /대기|속도|제한|한도|429|rate/i.test(reason),
  );
  const isRunning = state === 'running' || state === 'loading';
  const progressPct = Number.isFinite(bf.progress)
    ? Math.max(0, Math.min(100, Math.round(bf.progress * 100)))
    : null;
  const barsWithData = Number.isFinite(bf.barsWithData) ? bf.barsWithData : null;
  const expectedBars = Number.isFinite(bf.expectedBars) && bf.expectedBars > 0 ? bf.expectedBars : null;

  if (bf.sampleOnly) {
    return {
      kind: 'no-data',
      shortLabel: '데이터 없음',
      detailLabel: '표본 외 데이터 없음',
      accent: '#94a3b8',
    };
  }

  if (isWaiting) {
    const waitStr = formatDurationKo(retryAfterMs || parsedWaitMs || etaMs);
    const shortLabel = waitStr ? `대기 ${waitStr}` : '대기 중';
    const parts = [shortLabel];
    if (progressPct !== null) parts.push(`${progressPct}%`);
    if (barsWithData !== null && expectedBars !== null) parts.push(`${barsWithData}/${expectedBars}봉`);
    return {
      kind: 'waiting',
      shortLabel,
      detailLabel: `불러오는 중 · ${parts.join(' · ')}`,
      accent: '#f59e0b',
    };
  }

  if (isRunning) {
    const etaStr = formatDurationKo(etaMs);
    const parts = ['불러오는 중'];
    if (progressPct !== null) parts.push(`${progressPct}%`);
    if (etaStr) parts.push(`약 ${etaStr}`);
    if (barsWithData !== null && expectedBars !== null) parts.push(`${barsWithData}/${expectedBars}봉`);
    return {
      kind: 'loading',
      shortLabel: '불러오는 중',
      detailLabel: parts.join(' · '),
      accent: '#38bdf8',
    };
  }

  if (state === 'error') {
    const cleanReason = reason ? formatUserError(reason, '체결 데이터 없음') : '';
    return {
      kind: 'no-data',
      shortLabel: '데이터 없음',
      detailLabel: cleanReason ? `데이터 없음 · ${cleanReason}` : '체결 데이터 없음',
      accent: '#f87171',
    };
  }

  const suffix = visibleMissingCount > 0 ? ` (미수신 ${visibleMissingCount}봉)` : '';
  return {
    kind: 'no-data',
    shortLabel: '데이터 없음',
    detailLabel: `체결 데이터 없음${suffix}`,
    accent: '#94a3b8',
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function createFootprintMissingOverlay() {
  let host = null;
  let missingCandles = [];
  let backfill = null;
  let footerHeight = 0;

  return {
    attached(nextHost) {
      host = nextHost;
    },
    detached() {
      host = null;
    },
    zOrder() {
      return 'normal';
    },
    autoscaleInfo() {
      return null;
    },
    setState({ missingCandles: nextCandles, backfill: nextBackfill, footerHeight: nextFooter } = {}) {
      if (Array.isArray(nextCandles)) missingCandles = nextCandles;
      if (nextBackfill !== undefined) backfill = nextBackfill;
      if (Number.isFinite(nextFooter)) footerHeight = Math.max(0, nextFooter);
      host?.requestUpdate?.();
    },
    getState() {
      return { missingCandles, backfill, footerHeight };
    },
    _collectVisibleMissing(rc) {
      const visible = rc.timeScale?.visibleRange?.();
      if (!visible || !Number.isFinite(visible.from) || !Number.isFinite(visible.to)) return null;
      const barSpacing = Number.isFinite(rc.timeScale?.barSpacing) ? rc.timeScale.barSpacing : 12;
      const bodyW = Math.max(2, Math.min(18, barSpacing * 0.28));
      const visibleMissing = [];
      for (let i = 0; i < missingCandles.length; i++) {
        const c = missingCandles[i];
        if (!c || !Number.isFinite(c.time)) continue;
        const idx = rc.dataLayer?.timeToIndex?.(c.time);
        if (idx === undefined || idx < visible.from - 1 || idx > visible.to + 1) continue;
        const x = rc.timeScale?.indexToX?.(idx);
        if (!Number.isFinite(x) || x + bodyW < 0 || x - bodyW > rc.plotWidth) continue;
        visibleMissing.push({ candle: c, x });
      }
      return { visibleMissing, bodyW };
    },
    hasVisibleMissing(rc) {
      if (!rc || !Array.isArray(missingCandles) || missingCandles.length === 0) return false;
      const collected = this._collectVisibleMissing(rc);
      return Boolean(collected && collected.visibleMissing.length > 0);
    },
    drawStatusPill(ctx, rc, drawOpts = null) {
      if (!ctx || !rc || !(rc.plotWidth > 0) || !(rc.plotHeight > 0)) return false;
      if (!Array.isArray(missingCandles) || missingCandles.length === 0) return false;
      const dpr = rc.dpr ?? 1;
      const effectiveFooter = Number.isFinite(drawOpts?.footerHeight)
        ? Math.max(footerHeight, Math.max(0, drawOpts.footerHeight))
        : footerHeight;
      const plotBottom = Math.max(0, rc.plotHeight - Math.min(rc.plotHeight, effectiveFooter));
      if (plotBottom < 38) return false;
      const collected = this._collectVisibleMissing(rc);
      if (!collected || collected.visibleMissing.length === 0) return false;
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < collected.visibleMissing.length; i++) {
        const { x } = collected.visibleMissing[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      const status = resolveMissingBarStatusLabel(backfill, collected.visibleMissing.length);
      const fontPx = 11;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, rc.plotWidth * dpr, plotBottom * dpr);
      ctx.clip();
      ctx.font = `500 ${fontPx * dpr}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      const textWidthCss = (ctx.measureText?.(status.detailLabel)?.width ?? (status.detailLabel.length * 7 * dpr)) / dpr;
      const padX = 10;
      const dotR = 3.5;
      const dotGap = 7;
      const pillW = Math.min(rc.plotWidth - 24, textWidthCss + padX * 2 + dotR * 2 + dotGap);
      const pillH = 24;
      const centerX = Number.isFinite(minX) && Number.isFinite(maxX)
        ? (minX + maxX) / 2
        : rc.plotWidth / 2;
      const pillX = Math.max(12, Math.min(rc.plotWidth - pillW - 12, centerX - pillW / 2));
      const pillY = 12;

      drawRoundedRect(ctx, pillX * dpr, pillY * dpr, pillW * dpr, pillH * dpr, 6 * dpr);
      ctx.fillStyle = 'rgba(19, 23, 34, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 68, 86, 0.9)';
      ctx.lineWidth = 1 * dpr;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc((pillX + padX + dotR) * dpr, (pillY + pillH / 2) * dpr, dotR * dpr, 0, Math.PI * 2);
      ctx.fillStyle = status.accent;
      ctx.fill();

      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        status.detailLabel,
        (pillX + padX + dotR * 2 + dotGap) * dpr,
        (pillY + pillH / 2) * dpr,
        Math.max(20, (pillW - padX * 2 - dotR * 2 - dotGap) * dpr),
      );
      ctx.restore();
      return true;
    },
    draw(ctx, rc, drawOpts = null) {
      if (!ctx || !rc || !(rc.plotWidth > 0) || !(rc.plotHeight > 0)) return;
      if (!Array.isArray(missingCandles) || missingCandles.length === 0) return;
      const dpr = rc.dpr ?? 1;
      const effectiveFooter = Number.isFinite(drawOpts?.footerHeight)
        ? Math.max(footerHeight, Math.max(0, drawOpts.footerHeight))
        : footerHeight;
      const plotBottom = Math.max(0, rc.plotHeight - Math.min(rc.plotHeight, effectiveFooter));
      if (plotBottom <= 8) return;

      const visible = rc.timeScale?.visibleRange?.();
      if (!visible || !Number.isFinite(visible.from) || !Number.isFinite(visible.to)) return;
      const barSpacing = Number.isFinite(rc.timeScale?.barSpacing) ? rc.timeScale.barSpacing : 12;
      const bodyW = Math.max(2, Math.min(18, barSpacing * 0.28));
      const upColor = rc.theme?.upColor ?? '#26a69a';
      const downColor = rc.theme?.downColor ?? '#ef5350';

      const visibleMissing = [];
      for (let i = 0; i < missingCandles.length; i++) {
        const c = missingCandles[i];
        if (!c || !Number.isFinite(c.time)) continue;
        const idx = rc.dataLayer?.timeToIndex?.(c.time);
        if (idx === undefined || idx < visible.from - 1 || idx > visible.to + 1) continue;
        const x = rc.timeScale?.indexToX?.(idx);
        if (!Number.isFinite(x) || x + bodyW < 0 || x - bodyW > rc.plotWidth) continue;
        visibleMissing.push({ candle: c, x });
      }
      if (visibleMissing.length === 0) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, rc.plotWidth * dpr, plotBottom * dpr);
      ctx.clip();

      // 1. Draw dimmed OHLC placeholder candles for unfilled bars (no fabricated trade data).
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < visibleMissing.length; i++) {
        const { candle, x } = visibleMissing[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        const o = Number(candle.open);
        const h = Number(candle.high);
        const l = Number(candle.low);
        const cl = Number(candle.close);
        if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(cl)) continue;

        const yO = rc.priceScale?.priceToY?.(o);
        const yH = rc.priceScale?.priceToY?.(h);
        const yL = rc.priceScale?.priceToY?.(l);
        const yC = rc.priceScale?.priceToY?.(cl);
        if (!Number.isFinite(yO) || !Number.isFinite(yH) || !Number.isFinite(yL) || !Number.isFinite(yC)) continue;

        const isUp = cl >= o;
        const color = isUp ? upColor : downColor;
        const topY = Math.min(yO, yC);
        const bodyH = Math.max(1.5, Math.abs(yC - yO));

        // Subtle dimmed wick
        ctx.save();
        ctx.globalAlpha = 0.34;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, 1.2 * dpr);
        ctx.beginPath();
        ctx.moveTo(Math.round(x * dpr) + 0.5, yH * dpr);
        ctx.lineTo(Math.round(x * dpr) + 0.5, yL * dpr);
        ctx.stroke();

        // Dimmed hollow/translucent candle body
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = color;
        ctx.fillRect((x - bodyW / 2) * dpr, topY * dpr, bodyW * dpr, bodyH * dpr);

        ctx.globalAlpha = 0.42;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, 1 * dpr);
        ctx.setLineDash([2 * dpr, 2 * dpr]);
        ctx.strokeRect((x - bodyW / 2) * dpr, topY * dpr, bodyW * dpr, bodyH * dpr);
        ctx.restore();
      }

      if (drawOpts?.skipPill) {
        ctx.restore();
        return;
      }

      // 2. Draw crisp Korean status pill ("불러오는 중" / "대기 N초" / "데이터 없음") over the unfilled region.
      const status = resolveMissingBarStatusLabel(backfill, visibleMissing.length);
      const fontPx = 11;
      ctx.font = `500 ${fontPx * dpr}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      const textWidthCss = (ctx.measureText?.(status.detailLabel)?.width ?? (status.detailLabel.length * 7 * dpr)) / dpr;
      const padX = 10;
      const dotR = 3.5;
      const dotGap = 7;
      const pillW = Math.min(rc.plotWidth - 24, textWidthCss + padX * 2 + dotR * 2 + dotGap);
      const pillH = 24;
      const centerX = Number.isFinite(minX) && Number.isFinite(maxX)
        ? (minX + maxX) / 2
        : rc.plotWidth / 2;
      const pillX = Math.max(12, Math.min(rc.plotWidth - pillW - 12, centerX - pillW / 2));
      const pillY = 12;

      ctx.save();
      drawRoundedRect(ctx, pillX * dpr, pillY * dpr, pillW * dpr, pillH * dpr, 6 * dpr);
      ctx.fillStyle = 'rgba(19, 23, 34, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 68, 86, 0.9)';
      ctx.lineWidth = 1 * dpr;
      ctx.stroke();

      // Status dot
      ctx.beginPath();
      ctx.arc((pillX + padX + dotR) * dpr, (pillY + pillH / 2) * dpr, dotR * dpr, 0, Math.PI * 2);
      ctx.fillStyle = status.accent;
      ctx.fill();

      // Status label
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        status.detailLabel,
        (pillX + padX + dotR * 2 + dotGap) * dpr,
        (pillY + pillH / 2) * dpr,
        Math.max(20, (pillW - padX * 2 - dotR * 2 - dotGap) * dpr),
      );
      ctx.restore();

      ctx.restore();
    },
  };
}
