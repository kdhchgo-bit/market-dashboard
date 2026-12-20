/**
 * WebGL2 context bring-up.
 *
 * Creates the one context the whole renderer shares, probes the capability
 * limits the tile-ring residency math depends on, and requires the extensions
 * the mip/FBO passes will need. `EXT_color_buffer_float` is a hard requirement
 * — it makes RG32F color-renderable so the SUM downsample passes can render
 * into float FBOs. The array texture + texelFetch sampling works without it, so
 * `requireColorBufferFloat` can be relaxed to a warning in environments (e.g.
 * some CI GL backends) that lack it; production keeps it hard.
 */

const GL_ERROR_NAMES = {
  0x0500: 'INVALID_ENUM',
  0x0501: 'INVALID_VALUE',
  0x0502: 'INVALID_OPERATION',
  0x0505: 'OUT_OF_MEMORY',
  0x0506: 'INVALID_FRAMEBUFFER_OPERATION',
  0x0507: 'CONTEXT_LOST_WEBGL',
};

const FORCE_GL_CHECK = false;

/**
 * Throw if the GL error queue is non-empty, tagging the failure with `label`.
 * Allocation checks always run. Hot-path checks are opt-in: getError is a
 * synchronous GPU round trip and can wait behind the entire drawing queue.
 */
export const checkGLHotPath = FORCE_GL_CHECK ||
  (typeof location !== 'undefined' && new URLSearchParams(location.search).get('glcheck') === '1');

export function checkGLError(gl, label, hotPath = false) {
  if (hotPath && !checkGLHotPath) return;
  const errors = [];
  // Bounded loop: never spin forever if the context is lost.
  for (let i = 0; i < 16; i++) {
    const e = gl.getError();
    if (e === gl.NO_ERROR) break;
    errors.push(GL_ERROR_NAMES[e] ?? `0x${e.toString(16)}`);
  }
  if (errors.length > 0) {
    throw new Error(`flowmap/gl: GL error(s) at ${label}: ${errors.join(', ')}`);
  }
}

export function initGL(canvas, opts = {}) {
  const requireColorBufferFloat = opts.requireColorBufferFloat ?? true;

  const gl = canvas.getContext('webgl2', {
    antialias: false,
    premultipliedAlpha: false,
    // Depth/stencil are useless for a 2D heatmap; skip the allocation.
    depth: false,
    stencil: false,
    preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false,
  });
  if (!gl) {
    throw new Error('flowmap/gl: WebGL2 is not available in this browser/context');
  }

  const colorBufferFloat = gl.getExtension('EXT_color_buffer_float') !== null;
  if (!colorBufferFloat) {
    const msg =
      'flowmap/gl: EXT_color_buffer_float is required (RG32F must be ' +
      'color-renderable for the SUM mip FBO passes)';
    if (requireColorBufferFloat) {
      throw new Error(msg);
    }
    console.warn(`${msg} — continuing (array-texture path only; mips unavailable)`);
  }

  const caps = {
    maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
    maxArrayTextureLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    colorBufferFloat,
  };

  checkGLError(gl, 'initGL');
  return { gl, caps };
}
