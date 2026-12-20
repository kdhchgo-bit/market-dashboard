# FlowMap GL Vendor Origin

- **Source**: `https://github.com/nazmiefearmutcu/FlowMap-Trade-Terminal.git`
- **Commit**: `aa49c1956b4cb719a4f49ce2a77843f402215930`
- **Source Path**: `client/src/gl/`
- **License**: `Apache-2.0` (see `LICENSE` and `NOTICE`)

## Modifications

- Ported TypeScript sources to zero-dependency browser-ready ESM `.mjs` modules with all TypeScript types stripped.
- Updated relative imports to explicit `.mjs` specifiers and added `index.mjs` barrel entry point.
- `context.mjs`: Replaced `import.meta.env.MODE === 'test'` with a boolean flag (`FORCE_GL_CHECK = false`) while preserving the `?glcheck=1` URL query check.
- `lut.mjs`: Inlined `MODE_SYNTH_PROFILE = 2` (from `client/src/proto/types.ts`) and `COLORMAP_CATALOG` / `isColormap` (from `client/src/theme/colormaps.ts`) so the module has zero external imports.
- `viewWorker.mjs`: Updated worker URL from `./viewWorkerRuntime.ts` to `./viewWorkerRuntime.mjs`.
