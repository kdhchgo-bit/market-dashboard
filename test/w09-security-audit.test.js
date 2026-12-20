import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocket } from 'ws';

import { createRouteLocator } from '../shared/app-routes.mjs';
import { redactSecrets as serverRedactSecrets, startDeskService } from '../server/server.mjs';
import { redactSecrets as trayRedactSecrets, createRotatingLogger } from '../electron/tray-log.mjs';
import { createSecretsStore } from '../electron/secrets-store.mjs';
import { createMonitor } from '../feeds/alerts.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function httpGet(port, path, headers = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('W09-1: src/ws-port.js allows app.licenses matching server & preload allowlists', () => {
  const src = readFileSync(join(ROOT, 'src/ws-port.js'), 'utf8');
  const match = src.match(/const WS_APP_ACTIONS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(match, 'WS_APP_ACTIONS set should exist');
  assert.match(match[1], /'app\.licenses'/, 'WS_APP_ACTIONS should include app.licenses');
});

test('W09-2: /icon.svg has restrictive CSP & X-Frame-Options, and /THIRD_PARTY_LICENSES.txt has no duplicate charset', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-w09-http-'));
  const service = await startDeskService({ port: 0, dataDir, envPath: join(dataDir, '.env'), open: false });
  t.after(() => service.close());

  const svgRes = await httpGet(service.port, '/icon.svg');
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers['content-security-policy'] || '', /default-src\s+'none'/i);
  assert.match(svgRes.headers['content-security-policy'] || '', /frame-ancestors\s+'none'/i);
  assert.equal(svgRes.headers['x-frame-options'], 'DENY');

  const txtRes = await httpGet(service.port, '/THIRD_PARTY_LICENSES.txt');
  assert.equal(txtRes.status, 200);
  assert.equal(txtRes.headers['content-type'], 'text/plain; charset=utf-8');

  const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
  assert.match(mainSrc, /\.svg['"]?[\s\S]{0,180}default-src 'none'/, 'electron/main.mjs should set restrictive CSP on .svg');
});

test('W09-3: createRouteLocator rejects percent-encoded traversal and null-byte paths', () => {
  const locate = createRouteLocator({ root: ROOT });
  const malicious = [
    '/vendor/openalgo/%2e%2e%2fpackage.json',
    '/src/%2e%2e/package.json',
    '/src/main.js%00.css',
    '/src/main%2f..%2fserver.js',
    '/src/main%5c..%5cserver.js',
  ];
  for (const p of malicious) {
    assert.equal(locate(p), undefined, `Should reject encoded traversal path: ${p}`);
  }
  assert.ok(locate('/src/main.js'), 'Valid path /src/main.js must still resolve');
});

test('W09-4: local HTTP server rejects Sec-Fetch-Site: cross-site requests with 403', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-w09-fetchsite-'));
  let capturedLaunchUrl = '';
  const service = await startDeskService({
    port: 0,
    dataDirectory: dataDir,
    envPath: join(dataDir, '.env'),
    open: true,
    openBrowser: (u) => { capturedLaunchUrl = u; },
  });
  t.after(() => service.close());

  const blockedRoot = await httpGet(service.port, '/', { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(blockedRoot.status, 403);

  const launchCode = new URL(capturedLaunchUrl).searchParams.get('code');
  assert.ok(launchCode, 'launchCode should be captured');
  const blockedLaunch = await httpGet(service.port, `/launch?code=${encodeURIComponent(launchCode)}`, {
    'Sec-Fetch-Site': 'cross-site',
  });
  assert.equal(blockedLaunch.status, 403);

  // Same-origin and direct navigation (none) continue to work
  const okSameOrigin = await httpGet(service.port, '/', { 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(okSameOrigin.status, 200);
  const okNone = await httpGet(service.port, `/launch?code=${encodeURIComponent(launchCode)}`, {
    'Sec-Fetch-Site': 'none',
  });
  assert.equal(okNone.status, 302);
});

test('W09-5: electron/main.mjs tightens Cboe book URL regex and blocks will-redirect', () => {
  const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
  const m = mainSrc.match(/const ALLOWED_CBOE_BOOK_PATH = (\/.*\/);/);
  assert.ok(m, 'ALLOWED_CBOE_BOOK_PATH should exist');
  // Extract regex literal safely via Function only on matched regex literal
  const re = new RegExp(m[1].slice(1, -1));

  assert.equal(re.test('/us/equities/market_statistics/book/AAPL'), true);
  assert.equal(re.test('/us/equities/market_statistics/book/BRK.B/'), true);
  assert.equal(re.test('/us/equities/market_statistics/book/BF-B'), true);
  assert.equal(re.test('/us/equities/market_statistics/book/..%2f..%2fphishing'), false);
  assert.equal(re.test('/us/equities/market_statistics/book/AAPL%00'), false);
  assert.equal(re.test('/us/equities/market_statistics/book/..'), false);

  assert.match(mainSrc, /will-redirect/, 'hardenWebContents should prevent will-redirect');
});

test('W09-6a: workspace import enforces size limit, prototype-pollution stripping, and depth limit', () => {
  const wsSrc = readFileSync(join(ROOT, 'src/chart-workspace.js'), 'utf8');
  const mainSrc = readFileSync(join(ROOT, 'src/main.js'), 'utf8');

  assert.match(wsSrc, /MAX_WORKSPACE_IMPORT_BYTES|2\s*\*\s*1024\s*\*\s*1024/, 'chart-workspace.js should enforce import size limit');
  assert.match(wsSrc, /__proto__/, 'chart-workspace.js should strip dangerous prototype keys on import');
  assert.match(mainSrc, /file\.size\s*>/, 'src/main.js should check workspace file.size before reading');
});

test('W09-6b: feeds/alerts.mjs rejects malicious alerts.json (invalid exchange/symbol/study/count) and sanitizes desktop notify env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md-w09-alerts-'));
  const file = join(dir, 'alerts.json');

  // Malicious rule with prototype exchange and invalid symbol
  writeFileSync(file, JSON.stringify({
    enabled: true,
    desktop: false,
    rules: [{
      key: '__proto__/../../etc/passwd/1m/a1',
      alert: {
        id: 'a1',
        scope: { exchange: '__proto__', symbol: '../../etc/passwd', interval: '1m' },
        source: { kind: 'price', price: 100 },
        state: 'armed',
      },
    }],
    history: [],
  }));
  const monitor1 = createMonitor(async () => [], file, 60000, { notify: () => {} });
  assert.equal(monitor1.snapshot().rules.length, 0, 'Malicious exchange/symbol rule in alerts.json must be quarantined');
  assert.ok(monitor1.snapshot().recoveredFrom, 'Corrupt malicious alerts.json should be backed up');
  monitor1.close();

  // Excessive rules count (>500)
  const file2 = join(dir, 'alerts-many.json');
  const manyRules = Array.from({ length: 505 }, (_, i) => ({
    key: `crypto/BTCUSDT/1m/r${i}`,
    alert: {
      id: `r${i}`,
      scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 100 + i },
      state: 'armed',
    },
  }));
  writeFileSync(file2, JSON.stringify({ enabled: true, desktop: false, rules: manyRules, history: [] }));
  const monitor2 = createMonitor(async () => [], file2, 60000, { notify: () => {} });
  assert.equal(monitor2.snapshot().rules.length, 0, 'Excessive rules (>500) must be rejected/recovered');
  monitor2.close();

  // notifyDesktop must not pass raw process.env with API keys to child process
  const alertsSrc = readFileSync(join(ROOT, 'feeds/alerts.mjs'), 'utf8');
  assert.doesNotMatch(alertsSrc, /env:\s*\{\s*\.\.\.process\.env/, 'notifyDesktop should not spread full process.env to powershell');
});

test('W09-7: redactSecrets covers ?code=, JSON Basic auth, URL creds, X-MBX-APIKEY; secret/log files use 0600 permissions', async () => {
  const samples = [
    ['http://127.0.0.1:4123/launch?code=LaunchSecret123', 'LaunchSecret123'],
    ['{"Authorization": "Basic dXNlcjpzZWNyZXRwYXNz"}', 'dXNlcjpzZWNyZXRwYXNz'],
    ['https://myuser:MySuperPass99@api.broker.example/v1/orders', 'MySuperPass99'],
    ['X-MBX-APIKEY: binanceSecretKeyABC123', 'binanceSecretKeyABC123'],
  ];
  for (const [input, secret] of samples) {
    assert.ok(!serverRedactSecrets(input).includes(secret), `server redactSecrets must mask ${secret}`);
    assert.ok(!trayRedactSecrets(input).includes(secret), `tray redactSecrets must mask ${secret}`);
  }

  if (process.platform !== 'win32') {
    const dir = mkdtempSync(join(tmpdir(), 'md-w09-perms-'));
    const store = createSecretsStore({
      userDataDir: dir,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    await store.saveSecretUpdates({ kiwoomAppKey: 'test-key-1234' });
    const secMode = statSync(join(dir, 'secrets.enc')).mode & 0o777;
    assert.equal(secMode, 0o600, `secrets.enc should have 0600 permissions, got ${secMode.toString(8)}`);

    const logger = createRotatingLogger({ logDir: dir, fileName: 'audit.log' });
    logger.log('info', 'test', 'hello');
    const logMode = statSync(join(dir, 'audit.log')).mode & 0o777;
    assert.equal(logMode, 0o600, `log file should have 0600 permissions, got ${logMode.toString(8)}`);
  }
});

test('W09-7b: WS app-call errors are redacted before sending to client', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-w09-wsredact-'));
  const service = await startDeskService({ port: 0, dataDir, envPath: join(dataDir, '.env'), open: false });
  t.after(() => service.close());

  const wsSrc = readFileSync(join(ROOT, 'server/server.mjs'), 'utf8');
  assert.match(wsSrc, /onAppCall:\s*async[\s\S]{0,250}redactSecrets\(error\?\.message/, 'server.mjs should redact error messages returned by app-call');
});
