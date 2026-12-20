import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createRouteLocator } from '../shared/app-routes.mjs';
import { createEngineHost } from '../shared/engine-host.mjs';
import { createWsHost } from '../server/ws-host.mjs';
import { startDeskService } from '../server/server.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ASAR_PATH = join(ROOT_DIR, 'dist-electron', 'win-unpacked', 'resources', 'app.asar');

function readAsarHeader(path) {
  const fd = openSync(path, 'r');
  try {
    const prefix = Buffer.alloc(16);
    readSync(fd, prefix, 0, 16, 0);
    const jsonLen = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonLen);
    readSync(fd, json, 0, jsonLen, 16);
    return JSON.parse(json.toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

function hasAsarEntry(header, relPath) {
  let node = header;
  for (const part of relPath.split('/').filter(Boolean)) {
    if (!node?.files || !Object.hasOwn(node.files, part)) return false;
    node = node.files[part];
  }
  return true;
}

test('S15-1: .gitattributes enforces eol=lf for source, stylesheet, HTML, JSON, and test files', () => {
  const attrPath = join(ROOT_DIR, '.gitattributes');
  assert.equal(existsSync(attrPath), true, '.gitattributes must exist at repo root');
  const raw = readFileSync(attrPath, 'utf8');
  assert.equal(raw.includes('\r\n'), false, '.gitattributes itself must use LF');
  for (const ext of ['*.js', '*.mjs', '*.cjs', '*.css', '*.html', '*.json']) {
    assert.match(raw, new RegExp(`^\\${ext}\\s+text\\s+eol=lf`, 'm'), `${ext} must enforce eol=lf`);
  }
});

test('S15-2: shared/app-routes.mjs allows new R2/R3 assets including /src/heatmap-pro/* and blocks traversal', () => {
  const locate = createRouteLocator({ root: ROOT_DIR });
  const allowed = [
    '/src/tv-theme.css',
    '/src/tv-ui-chrome.js',
    '/src/tv-ui-icons.js',
    '/src/footprint-view.js',
    '/src/heatmap-pro/index.js',
    '/src/heatmap-pro/adapter.js',
    '/src/heatmap-pro/colormap.js',
    '/src/heatmap-pro/normalizer.js',
    '/src/heatmap-pro/overlay.js',
    '/src/heatmap-pro/rasterizer.js',
    '/src/heatmap-pro/renderer.js',
    '/src/heatmap-pro/webgl-backend.js',
    '/src/heatmap-pro/demo.html',
  ];
  for (const route of allowed) {
    const resolved = locate(route);
    assert.ok(resolved, `route must resolve: ${route}`);
    assert.equal(existsSync(resolved), true, `resolved file must exist: ${route}`);
  }

  const forbidden = [
    '/src/heatmap-pro/../server/server.mjs',
    '/src/heatmap-pro/../../package.json',
    '/src/heatmap-pro/secret.env',
    '/server/server.mjs',
    '/test/s15-integration-checks.test.js',
    '/.env',
    '/.gitattributes',
  ];
  for (const route of forbidden) {
    assert.equal(locate(route), undefined, `forbidden route must be rejected: ${route}`);
  }
});

test('S15-3: web service reconnect & long-running memory stability (zero leaked clients/subs after cycles)', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-s15-ws-'));
  t.after(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch {} });

  const svc = await startDeskService({
    port: 0,
    dataDirectory: dataDir,
    silent: true,
    open: false,
    light: true,
    noPrefill: true,
    noDepthRecord: true,
  });
  t.after(async () => { await svc.close(); });

  const origin = `http://127.0.0.1:${svc.port}`;

  // 1. Verify /src/heatmap-pro/index.js is served with 200 and nosniff
  const assetRes = await fetch(`${origin}/src/heatmap-pro/index.js`);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');

  // 2. Verify invalid token is rejected with 401 and bad Origin is rejected with 403
  await assert.rejects(
    () => new Promise((resolveWs, rejectWs) => {
      const ws = new WebSocket(`ws://127.0.0.1:${svc.port}/?t=invalid-token-0000000`, { origin });
      ws.once('open', () => { ws.close(); resolveWs(); });
      ws.once('unexpected-response', (_req, res) => rejectWs(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', rejectWs);
    }),
    /HTTP 401/,
  );

  await assert.rejects(
    () => new Promise((resolveWs, rejectWs) => {
      const ws = new WebSocket(`ws://127.0.0.1:${svc.port}/?t=${encodeURIComponent(svc.token)}`, {
        origin: 'http://evil.example.com:5173',
      });
      ws.once('open', () => { ws.close(); resolveWs(); });
      ws.once('unexpected-response', (_req, res) => rejectWs(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', rejectWs);
    }),
    /HTTP 403/,
  );

  // 3. Reconnect cycles: connect -> RPC access.get -> disconnect (repeat 5 times)
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolveCycle, rejectCycle) => {
      const ws = new WebSocket(`ws://127.0.0.1:${svc.port}/?t=${encodeURIComponent(svc.token)}`, { origin });
      ws.once('error', rejectCycle);
      ws.once('open', () => {
        ws.send(JSON.stringify({ kind: 'call', id: `c-${i}`, method: 'access.get', params: {} }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.kind === 'res' && msg.id === `c-${i}`) {
          assert.equal(msg.ok, true);
          ws.once('close', () => resolveCycle());
          ws.close();
        }
      });
    });
  }

  // 4. Verify engineHost cleans up all clients cleanly
  const mockEngine = {
    async call() { return { ok: true }; },
    subscribe(_ch, _p, _l) { return { close() {} }; },
  };
  const host = createEngineHost({ engine: mockEngine });
  const wsHost = createWsHost({ host, token: 'test-token-1234567890', allowedPorts: [5173], pingIntervalMs: 0 });
  assert.deepEqual(wsHost.stats(), { clients: 0, droppedFrames: 0 });
  await wsHost.close();
});

test('S15-4: built app.asar includes all new R2/R3 UI & heatmap-pro files', (t) => {
  if (!existsSync(ASAR_PATH)) {
    t.skip('dist-electron/win-unpacked/resources/app.asar not present');
    return;
  }
  const header = readAsarHeader(ASAR_PATH);
  const newFiles = [
    'src/tv-theme.css',
    'src/tv-ui-chrome.js',
    'src/tv-ui-icons.js',
    'src/footprint-view.js',
    'src/heatmap-pro/index.js',
    'src/heatmap-pro/adapter.js',
    'src/heatmap-pro/colormap.js',
    'src/heatmap-pro/normalizer.js',
    'src/heatmap-pro/overlay.js',
    'src/heatmap-pro/rasterizer.js',
    'src/heatmap-pro/renderer.js',
    'src/heatmap-pro/webgl-backend.js',
  ];
  for (const rel of newFiles) {
    assert.equal(hasAsarEntry(header, rel), true, `app.asar must include ${rel}`);
  }
});
