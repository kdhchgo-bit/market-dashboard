import test from 'node:test';
import assert from 'node:assert/strict';

test('vendor/flowmap-gl and src/heatmap-gl-adapter import cleanly in Node', async () => {
  const flowmapMod = await import('../vendor/flowmap-gl/index.mjs');
  assert.ok(flowmapMod && typeof flowmapMod === 'object');

  const adapterMod = await import('../src/heatmap-gl-adapter.js');
  assert.equal(typeof adapterMod.createHeatmapGlAdapter, 'function');
});

test('createHeatmapGlAdapter() falls back cleanly when WebGL2 is unavailable', async () => {
  const { createHeatmapGlAdapter } = await import('../src/heatmap-gl-adapter.js');

  const adapterNoArgs = createHeatmapGlAdapter();
  assert.equal(adapterNoArgs.isAvailable(), false);
  assert.equal(adapterNoArgs.render({}), false);

  const mockCanvas = { getContext: () => null };
  const adapterNoWebgl2 = createHeatmapGlAdapter({ canvas: mockCanvas });
  assert.equal(adapterNoWebgl2.isAvailable(), false);
  assert.equal(adapterNoWebgl2.render({ width: 640, height: 360, cells: [] }), false);
});

test('destroy() is safe and idempotent when WebGL2 is unavailable', async () => {
  const { createHeatmapGlAdapter } = await import('../src/heatmap-gl-adapter.js');
  const adapter = createHeatmapGlAdapter();

  assert.doesNotThrow(() => {
    adapter.destroy();
    adapter.destroy();
  });

  assert.equal(adapter.isAvailable(), false);
  assert.equal(adapter.render({}), false);
});
