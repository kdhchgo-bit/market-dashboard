import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createMarketEngine } from '../market-service.mjs';
import { createSecretsStore } from '../electron/secrets-store.mjs';
import { createWindowStateStore } from '../electron/window-state.mjs';
import { createRotatingLogger, redactSecrets as redactElectronSecrets } from '../electron/tray-log.mjs';
import { redactSecrets as redactServerSecrets, startDeskService } from '../server/server.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER_CONFIG_PATH = path.join(ROOT, 'electron', 'electron-builder.json');

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

test('U11-1: electron-builder.json preserves web-only exclusions (server, ws-port.js, ws) safely with zero runtime ws imports', () => {
  const config = JSON.parse(fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
  const files = config.files ?? [];

  // Both index.html and detached.html load /src/ws-port.js (which safely no-ops under app: protocol).
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const detachedHtml = fs.readFileSync(path.join(ROOT, 'detached.html'), 'utf8');
  assert.match(indexHtml, /src="\/src\/ws-port\.js"/, 'index.html references /src/ws-port.js');
  assert.match(detachedHtml, /src="\/src\/ws-port\.js"/, 'detached.html references /src/ws-port.js');
  assert.ok(files.includes('src/**/*'), 'src/**/* must be included');
  assert.ok(files.includes('!src/ws-port.js'), 'web-only src/ws-port.js remains excluded per web-service contract');

  // Verify src/ws-port.js guards app: protocol cleanly.
  const wsPortSrc = fs.readFileSync(path.join(ROOT, 'src', 'ws-port.js'), 'utf8');
  assert.match(wsPortSrc, /protocol\s*===\s*['"]app:['"]/, 'src/ws-port.js must guard app: protocol');

  // Verify node_modules/ws exclusion is safe: no packaged runtime file imports 'ws'.
  assert.ok(files.includes('!node_modules/ws/**/*'), 'ws remains excluded from desktop app.asar');
  const runtimeDirs = ['electron', 'feeds', 'shared', 'src', 'vendor'];
  const runtimeFiles = [path.join(ROOT, 'market-service.mjs')];
  for (const rel of runtimeDirs) {
    walkFiles(path.join(ROOT, rel), (f) => /\.(m?js|cjs)$/.test(f), runtimeFiles);
  }
  const wsImportRe = /(?:from\s+['"]ws['"]|require\(\s*['"]ws['"]\s*\)|import\(\s*['"]ws['"]\s*\))/;
  for (const file of runtimeFiles) {
    const rel = path.relative(ROOT, file);
    if (rel.startsWith(`electron${path.sep}proto`)) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(wsImportRe.test(text), false, `packaged runtime file must not import ws: ${rel}`);
  }
});

test('U11-2: electron-builder.json excludes secrets, local DBs, logs, and internal dev folders', () => {
  const config = JSON.parse(fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
  const files = new Set(config.files ?? []);

  const requiredDefenseExclusions = [
    '!**/.env',
    '!**/.env.*',
    '!**/*.enc',
    '!**/*.sqlite',
    '!**/*.sqlite-wal',
    '!**/*.sqlite-shm',
    '!**/*.log',
    '!**/*.log.*',
    '!_gemini/**/*',
    '!.fast/**/*',
  ];
  for (const pattern of requiredDefenseExclusions) {
    assert.ok(files.has(pattern), `electron-builder.json files must exclude ${pattern}`);
  }
});

test('U11-3: extraResources and THIRD_PARTY_LICENSES.txt cover all packaged vendor and transitive licenses', () => {
  const config = JSON.parse(fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
  const extraFroms = new Set((config.extraResources ?? []).map((r) => r.from));

  const requiredLicenseResources = [
    'THIRD_PARTY_LICENSES.txt',
    'node_modules/openalgo-charts/LICENSE',
    'node_modules/openalgo-charts/NOTICE',
    'node_modules/pinets/LICENSE',
    'vendor/open-dom-heatmap/LICENSE',
    'node_modules/fflate/LICENSE',
    'vendor/flowmap-gl/LICENSE',
    'vendor/flowmap-gl/NOTICE',
    'vendor/oakscript/LICENSE',
    'vendor/lwc-indicators/LICENSE',
    'node_modules/acorn/LICENSE',
    'node_modules/acorn-walk/LICENSE',
    'node_modules/astring/LICENSE',
  ];
  for (const rel of requiredLicenseResources) {
    assert.ok(extraFroms.has(rel), `extraResources must include ${rel}`);
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `license/notice file must exist: ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `license/notice file must be non-empty: ${rel}`);
  }

  const noticeText = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
  for (const component of [
    'openalgo-charts',
    'pinets',
    'open-dom-heatmap',
    'fflate',
    'Electron',
    'ws',
    'FlowMap-Trade-Terminal',
    'OakScriptJS',
    'lightweight-charts-indicators',
    'acorn',
    'acorn-walk',
    'astring',
  ]) {
    assert.ok(noticeText.includes(component), `THIRD_PARTY_LICENSES.txt must document ${component}`);
  }
});

test('U11-4: first-run works cleanly with completely non-existent nested data and userData directories', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'u11-firstrun-test-'));
  const freshUserData = path.join(tmp, 'new-install', 'userData');
  const freshDataDir = path.join(tmp, 'new-install', 'engineData');
  const freshWebDir = path.join(tmp, 'new-install', 'webData');

  try {
    // 1. Secrets & settings store on empty userDataDir
    const secretsStore = createSecretsStore({ userDataDir: freshUserData, safeStorage: null });
    const status = await secretsStore.getSecretStatus();
    assert.equal(status.kiwoom, false);
    assert.equal(status.alpaca, false);
    assert.equal(status.databento, false);
    const settings = await secretsStore.loadSettings();
    assert.equal(settings.alpacaFeed, 'iex');

    // 2. Window state store load + save + flush on empty userDataDir
    const winStore = createWindowStateStore({ filePath: path.join(freshUserData, 'window-state.json') });
    const bounds = await winStore.load('main', { width: 1360, height: 860 });
    assert.equal(bounds.width, 1360);
    winStore.save('main', { x: 20, y: 30, width: 1200, height: 800, maximized: false });
    await winStore.flush();
    assert.ok(fs.existsSync(path.join(freshUserData, 'window-state.json')));

    // 3. Rotating logger creates logDir automatically
    const logger = createRotatingLogger({ logDir: path.join(freshUserData, 'logs') });
    logger.log('info', 'boot', 'first-run smoke');
    assert.ok(fs.existsSync(logger.getLogFilePath()));

    // 4. Summary journal & tick recorder on empty nested dataDir
    const journal = createSummaryJournal({ dataDirectory: freshDataDir });
    const entries = await journal.readJournal({ limit: 10 });
    assert.ok(Array.isArray(entries));
    const recorder = createTickRecorder({ dataDirectory: freshDataDir });
    assert.ok(recorder.getStatus());
    recorder.close();

    // 5. Market engine on empty nested dataDir
    const engine = createMarketEngine({ dataDirectory: freshDataDir, env: {} });
    try {
      const access = await engine.call('access.get', {});
      assert.deepEqual(access, { kr: false, us: false, usDepth: false });
      const alerts = await engine.call('alerts.get', {});
      assert.ok(Array.isArray(alerts.rules));
    } finally {
      await engine.close();
    }

    // 6. Web service on empty nested dataDir
    const svc = await startDeskService({
      port: 0,
      dataDirectory: freshWebDir,
      noPrefill: true,
      noDepthRecord: true,
      open: false,
    });
    try {
      assert.ok(svc.port > 0);
      assert.ok(fs.existsSync(path.join(freshWebDir, 'service-token.json')));
    } finally {
      await svc.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('U11-5: secret redaction covers camelCase keys, query tokens, and electron/main.mjs fatal error & openDataDir guards', () => {
  const sample = [
    'kiwoomAppKey="KW_APP_12345"',
    'kiwoomSecretKey=KW_SEC_67890',
    'alpacaKeyId: "PK_ALP_111"',
    'alpacaSecretKey=SK_ALP_222',
    'databentoApiKey="db-secret-333"',
    'ws://127.0.0.1:43120/ws?t=svcTok_999&foo=1',
    'Authorization: Bearer tok_bearer_777',
    'Authorization: Basic dXNlcjpwYXNz',
  ].join(' | ');

  for (const [label, fn] of [
    ['electron/tray-log.mjs', redactElectronSecrets],
    ['server/server.mjs', redactServerSecrets],
  ]) {
    const out = fn(sample);
    for (const leaked of [
      'KW_APP_12345',
      'KW_SEC_67890',
      'PK_ALP_111',
      'SK_ALP_222',
      'db-secret-333',
      'svcTok_999',
      'tok_bearer_777',
      'dXNlcjpwYXNz',
    ]) {
      assert.equal(out.includes(leaked), false, `${label} redactSecrets leaked ${leaked}`);
    }
    assert.ok(out.includes('foo=1'), `${label} redactSecrets must preserve non-secret query params`);
  }

  // Verify electron/main.mjs uses redactSecrets on fatal startup errors and creates userDataDir before openPath.
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.mjs'), 'utf8');
  assert.match(mainSrc, /console\.error\(redactSecrets\(/, 'electron/main.mjs must redact fatal console.error output');
  assert.equal(/console\.error\(\s*error\s*\)/.test(mainSrc), false, 'electron/main.mjs must not log raw unredacted error');
  assert.match(mainSrc, /'app\.openDataDir'[\s\S]*?mkdir\(dir,\s*\{\s*recursive:\s*true\s*\}\)/, 'app.openDataDir must ensure dir exists');
});
