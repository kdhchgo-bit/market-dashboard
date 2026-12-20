// Draws estimated (tick rule) footprint columns with faded fill and dashed outlines so they stay distinct
// from real trade data. No on-chart captions; the explanation lives in the footprint settings dialog.

export function formatEstimateVolume(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  if (abs >= 100) return n.toFixed(0);
  if (abs >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

export function createFootprintEstimateOverlay() {
  let host = null;
  let bars = [];
  let footerHeight = 0;

  return {
    attached(nextHost) {
      host = nextHost;
    },
    detached() {
      host = null;
    },
    setState({ bars: nextBars, footerHeight: nextFooter } = {}) {
      if (Array.isArray(nextBars)) bars = nextBars;
      if (Number.isFinite(nextFooter)) footerHeight = Math.max(0, nextFooter);
      host?.requestUpdate?.();
    },
    getState() {
      return { bars, footerHeight };
    },
    draw(ctx, rc, drawOpts = null) {
      if (!ctx || !rc || !bars.length || !(rc.plotWidth > 0) || !(rc.plotHeight > 0)) return;
      const dpr = rc.dpr ?? 1;
      const effectiveFooter = Number.isFinite(drawOpts?.footerHeight)
        ? Math.max(footerHeight, Math.max(0, drawOpts.footerHeight))
        : footerHeight;
      const plotBottom = Math.max(0, rc.plotHeight - Math.min(rc.plotHeight, effectiveFooter));
      const visible = rc.timeScale?.visibleRange?.();
      if (plotBottom <= 8 || !visible || !Number.isFinite(visible.from) || !Number.isFinite(visible.to)) return;
      const spacing = Number.isFinite(rc.timeScale?.barSpacing) ? rc.timeScale.barSpacing : 12;
      const width = Math.max(3, Math.min(150, spacing * 0.82));
      const upColor = rc.theme?.upColor ?? '#26a69a';
      const downColor = rc.theme?.downColor ?? '#ef5350';
      const y = price => rc.priceScale?.priceToY?.(price);
      const font = (px, weight = 'italic') => `${weight} ${px * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const text = (value, x, ty) => ctx.fillText(value, x * dpr, ty * dpr, Math.max(8, (width + 8) * dpr));

      const shown = [];
      for (const bar of bars) {
        const idx = rc.dataLayer?.timeToIndex?.(bar.time);
        if (idx === undefined || idx < visible.from - 1 || idx > visible.to + 1) continue;
        const x = rc.timeScale?.indexToX?.(idx);
        if (Number.isFinite(x) && x + width >= 0 && x - width <= rc.plotWidth) shown.push({ bar, x });
      }
      if (!shown.length) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, rc.plotWidth * dpr, plotBottom * dpr);
      ctx.clip();
      ctx.textBaseline = 'middle';

      for (const { bar, x } of shown) {
        const left = x - width / 2;
        let peak = 0;
        for (const c of bar.cells) peak = Math.max(peak, c.bidVol, c.askVol);
        let top = Infinity;
        let bottom = -Infinity;
        ctx.setLineDash([2 * dpr, 3 * dpr]);
        ctx.lineWidth = Math.max(1, dpr);
        for (const c of bar.cells) {
          const a = y(c.price + bar.rowSize / 2);
          const b = y(c.price - bar.rowSize / 2);
          if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
          const t = Math.min(a, b);
          const h = Math.max(1, Math.abs(b - a) - 1);
          top = Math.min(top, t);
          bottom = Math.max(bottom, t + h);
          // Even spread only: keep the frame and totals, draw no per-price figures.
          if (bar.profileUnknown) continue;
          const sellW = peak > 0 ? (width / 2) * (c.bidVol / peak) : 0;
          const buyW = peak > 0 ? (width / 2) * (c.askVol / peak) : 0;
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = downColor;
          ctx.fillRect((x - sellW) * dpr, t * dpr, sellW * dpr, h * dpr);
          ctx.fillStyle = upColor;
          ctx.fillRect(x * dpr, t * dpr, buyW * dpr, h * dpr);
          if (h >= 9 && width >= 56) {
            ctx.globalAlpha = 0.62;
            ctx.font = font(Math.min(10, h - 1));
            ctx.fillStyle = '#cbd5e1';
            ctx.textAlign = 'right';
            ctx.fillText(formatEstimateVolume(c.bidVol), (x - 3) * dpr, (t + h / 2) * dpr, (width / 2 - 3) * dpr);
            ctx.textAlign = 'left';
            ctx.fillText(formatEstimateVolume(c.askVol), (x + 3) * dpr, (t + h / 2) * dpr, (width / 2 - 3) * dpr);
          }
        }
        if (!Number.isFinite(top) || !Number.isFinite(bottom)) continue;
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = '#94a3b8';
        ctx.strokeRect(left * dpr, top * dpr, width * dpr, (bottom - top) * dpr);

        // Thin dashed candle, since the base series is hidden in footprint mode.
        const yH = y(bar.high);
        const yL = y(bar.low);
        const yO = y(bar.open);
        const yC = y(bar.close);
        if ([yH, yL, yO, yC].every(Number.isFinite)) {
          ctx.strokeStyle = bar.close >= bar.open ? upColor : downColor;
          ctx.beginPath();
          ctx.moveTo((left - 3) * dpr, yH * dpr);
          ctx.lineTo((left - 3) * dpr, yL * dpr);
          ctx.stroke();
          ctx.fillStyle = ctx.strokeStyle;
          ctx.fillRect((left - 4.5) * dpr, Math.min(yO, yC) * dpr, 3 * dpr, Math.max(1, Math.abs(yC - yO)) * dpr);
        }

        if (width >= 56) {
          ctx.textAlign = 'center';
          ctx.globalAlpha = 0.72;
          if (bottom + 14 <= plotBottom) {
            ctx.fillStyle = bar.delta >= 0 ? upColor : downColor;
            ctx.font = font(10);
            text(`≈Δ ${bar.delta >= 0 ? '+' : ''}${formatEstimateVolume(bar.delta)}`, x, bottom + 9);
          }
          if (bottom + 26 <= plotBottom) {
            ctx.fillStyle = '#cbd5e1';
            ctx.font = font(10);
            text(`≈V ${formatEstimateVolume(bar.volume)}`, x, bottom + 21);
          }
          if (bottom + 37 <= plotBottom) {
            ctx.fillStyle = '#cbd5e1';
            ctx.font = font(9);
            text(`B ${formatEstimateVolume(bar.buyVolume)} S ${formatEstimateVolume(bar.sellVolume)}`, x, bottom + 32);
          }
        }
      }

      ctx.restore();
    },
  };
}
