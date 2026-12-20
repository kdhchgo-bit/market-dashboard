export { PALETTE_STOPS, PALETTE_IDS, buildHeatmapLut, sampleStops, buildLegendGradient } from './colormap.js';
export { ViewportNormalizer, normalizeLiquidity } from './normalizer.js';
export {
  niceStep,
  decimalsForStep,
  formatPrice,
  formatVolume,
  computeNiceTicks,
  normalizeSnapshot,
  rasterizeHeatmapGrid,
  extractCobLevels,
  buildSessionVolumeProfile,
} from './rasterizer.js';
export { WebGL2HeatmapBackend, Canvas2DHeatmapBackend, createHeatmapBackend } from './webgl-backend.js';
export { OverlayRenderer, computeLayout } from './overlay.js';
export { HeatmapProRenderer, DEFAULT_OPTIONS } from './renderer.js';
export {
  mountHeatmapPro,
  normalizeMarketDeskPayload,
  coerceFloat32Array,
  normalizeTimestampMs,
  normalizeTradeSide,
  aggregateTradesToBubbles,
  deriveCvdFromBubbles,
} from './adapter.js';
