// Data engine. Talks to exchanges directly and to windows over message ports only.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketEngine } from '../market-service.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { createEngineHost } from '../shared/engine-host.mjs';

function parseBoolFlag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'false' || v === '0' || v === 'off' || v === 'no') return false;
    if (v === 'true' || v === '1' || v === 'on' || v === 'yes') return true;
  }
  return undefined;
}

function readSettingsWatchlistRecorder(dataDirectory) {
  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) return undefined;
  const settingsPath = path.join(dataDirectory, 'settings.json');
  if (!existsSync(settingsPath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (raw.enableWatchlistDepthRecorder !== undefined) {
        return parseBoolFlag(raw.enableWatchlistDepthRecorder);
      }
      if (raw.watchlistDepthRecorder !== undefined) {
        return parseBoolFlag(raw.watchlistDepthRecorder);
      }
    }
  } catch {
    // Ignore malformed settings file and fall back to default.
  }
  return undefined;
}

/**
 * Resolves Electron engine startup options.
 * Enables watchlist depth recording (along with prefill & local orderbook) by
 * default, while allowing explicit opt-out via settings.json, CLI flags
 * (`--no-depth-record` / `--light`), or `MARKET_DESK_WATCHLIST_DEPTH_RECORDER=0`.
 */
export function resolveElectronEngineOptions({
  dataDirectory,
  bundledRanksFile,
  argv = process.argv.slice(2),
  env = process.env,
  secrets,
  onAlertNotify,
  onLog,
  ...extra
} = {}) {
  const args = Array.isArray(argv) ? argv : [];
  let enableWatchlistDepthRecorder = true;

  const settingsFlag = readSettingsWatchlistRecorder(dataDirectory);
  if (settingsFlag !== undefined) {
    enableWatchlistDepthRecorder = settingsFlag;
  }

  const envFlag = parseBoolFlag(env?.MARKET_DESK_WATCHLIST_DEPTH_RECORDER);
  if (envFlag !== undefined) {
    enableWatchlistDepthRecorder = envFlag;
  }

  if (args.includes('--no-depth-record') || args.includes('--light')) {
    enableWatchlistDepthRecorder = false;
  } else if (args.includes('--depth-record')) {
    enableWatchlistDepthRecorder = true;
  }

  return {
    dataDirectory,
    bundledRanksFile: bundledRanksFile || fileURLToPath(new URL('../data/market-cap.json', import.meta.url)),
    enableWatchlistDepthRecorder,
    enableWatchlistPrefill: enableWatchlistDepthRecorder && env?.MARKET_DESK_NO_PREFILL !== '1',
    enableLocalOrderbook: enableWatchlistDepthRecorder,
    depthRecorderStartDelayMs: enableWatchlistDepthRecorder ? 12_000 : 0,
    prefillDelayMs: 15_000,
    prefillResumeDelayMs: 12_000,
    prefillWindowMs: 60 * 300 * 1000,
    prefillWeightRatio: 0.2,
    secrets,
    onAlertNotify,
    onLog,
    ...extra,
  };
}

export function createElectronEngine(options = {}) {
  const resolved = resolveElectronEngineOptions(options);
  return createMarketEngine(resolved);
}

const isMainEntry = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

// parentPort exists under Electron utilityProcess even if argv[1] differs from this module path.
if (process.parentPort || isMainEntry) {
  const dataDirectory = process.argv[2];
  const bundledRanksFile = process.argv[3] || fileURLToPath(new URL('../data/market-cap.json', import.meta.url));

  let currentSecrets = {};
  let shuttingDown = false;

  const engine = createElectronEngine({
    dataDirectory,
    bundledRanksFile,
    argv: process.argv.slice(2),
    env: process.env,
    secrets: () => currentSecrets,
    onAlertNotify: payload => process.parentPort?.postMessage({ type: 'notify', payload }),
    onLog: entry => process.parentPort?.postMessage({ type: 'log', entry }),
  });

  const host = createEngineHost({ engine });
  const summaryJournal = createSummaryJournal({
    dataDirectory,
    engine,
    watchlist: () => engine.tickRecorder?.getWatchlist?.() ?? [],
    onDiskFull: (err, ctx) => engine.storageManager?.handleDiskFull?.(err, ctx),
  });
  engine.storageManager?.attachSummaryJournal?.(summaryJournal);
  summaryJournal.start();

  process.parentPort?.on('message', async ({ data, ports }) => {
    if (data?.type === 'secrets') {
      currentSecrets = data.secrets && typeof data.secrets === 'object' ? data.secrets : {};
      engine.updateSecrets(currentSecrets);
      return;
    }
    if (data?.type === 'shutdown') {
      if (shuttingDown) return;
      shuttingDown = true;
      try {
        summaryJournal.stop();
        await host.shutdown();
      } finally {
        process.exit(0);
      }
    }
    if (data?.type === 'client') {
      host.attachClient(ports?.[0]);
    }
  });
}
