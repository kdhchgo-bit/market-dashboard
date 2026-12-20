# OakScriptJS Vendored Origin

- **Source Repository**: https://github.com/deepentropy/oakscriptJS
- **Commit**: `921d2a12ae112096c10b73f4bf6025f826cd1027`
- **License**: MIT (see `LICENSE` in this directory)

## Porting Notes (MarketDesk R6F)

1. **TS -> ESM Conversion**: All `.ts` files under `oakscriptJS/src/` (66 files) were transformed to `.mjs` using Node.js `module.stripTypeScriptTypes(src, { mode: 'transform' })`.
2. **Specifier Rewrite**: Relative `.js` import/export specifiers (`./foo.js`, `../bar.js`) were rewritten to `.mjs` so Node ESM and browser `/vendor/oakscript/*.mjs` routes resolve directly without a build step.
3. **Exclusions**:
   - `src/check/` was excluded (CLI/check tooling not needed at runtime).
   - In `runtime/index.mjs`, the `LightweightChartsAdapter` re-export was omitted so `lightweight-charts` is never imported at runtime.
