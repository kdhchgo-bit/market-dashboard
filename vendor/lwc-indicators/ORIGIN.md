# Lightweight Charts Indicators Vendored Origin

- **Source Repository**: https://github.com/deepentropy/lightweight-charts-indicators
- **Commit**: `4eb96007015af92c88e70190978129ae236ba1ef`
- **License**: MIT (see `LICENSE` in this directory)

## Porting Notes (MarketDesk R6F)

1. **Selected 45-Indicator Subset**:
   - **40 Standard (`standard/*.mjs`)**: `sma`, `ema`, `wma`, `dema`, `tema`, `hma`, `vwma`, `smma`, `alma`, `kama`, `rsi`, `macd`, `bb`, `atr`, `adx`, `dmi`, `stoch`, `stoch-rsi`, `cci`, `mfi`, `obv`, `vwap`, `ichimoku`, `supertrend`, `parabolic-sar`, `donchian`, `keltner`, `williams-r`, `roc`, `momentum`, `awesome-oscillator`, `trix`, `tsi`, `ultimate-oscillator`, `chaikin-mf`, `chaikin-oscillator`, `vortex`, `aroon`, `pivot-points-standard`, `zigzag`.
   - **5 Community (`community/*.mjs`)**: `squeeze-momentum`, `wavetrend`, `ut-bot`, `qqe-mod`, `nadaraya-watson-envelope`.
   - **8 Transitive Helpers (`*.mjs`)**: `alert-states`, `anchor-period`, `bar-time`, `chart-context`, `live-run`, `other-symbol`, `packed-series`, `types`.
   - **Loader (`loader.mjs`)**: Exports `INDICATOR_CATALOG` (45 entries with `{ id, title, shortTitle, category, overlay }`) and lazy `loadIndicator(id)`.
2. **TS -> ESM Conversion**: All 53 `.ts` source files were converted to `.mjs` via Node.js `module.stripTypeScriptTypes(src, { mode: 'transform' })`.
3. **Specifier Rewrite**:
   - Extensionless relative imports (`./foo`, `../bar`) were rewritten to `.mjs` so Node ESM and browser `/vendor/lwc-indicators/*.mjs` routes resolve directly without a build step.
   - `'oakscriptjs'` and `'oakscriptjs/script'` were rewritten to `'../oakscript/index.mjs'` / `'../oakscript/script/index.mjs'` (top-level helpers) and `'../../oakscript/index.mjs'` / `'../../oakscript/script/index.mjs'` (under `standard/` and `community/`).
