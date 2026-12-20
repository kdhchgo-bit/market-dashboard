import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PATH = join(ROOT_DIR, 'electron', 'main.mjs');

/**
 * Extracts and compiles the pure URL/CSP security helpers from electron/main.mjs
 * without importing Electron or triggering app lifecycle side effects.
 */
function loadMainSecurityHelpers() {
  const source = readFileSync(MAIN_PATH, 'utf8');
  const startMarker = "const types = { '.html': 'text/html'";
  const endMarker = '\nlet window, engine, appIcon, trayManager;';

  const startIdx = source.indexOf(startMarker);
  const endIdx = source.indexOf(endMarker, startIdx);
  assert.notEqual(startIdx, -1, 'Could not locate types/security block start in electron/main.mjs');
  assert.notEqual(endIdx, -1, 'Could not locate security block end in electron/main.mjs');

  const block = source.slice(startIdx, endIdx);
  const factory = new Function(
    'createHash',
    'readFile',
    'extname',
    'join',
    'root',
    'here',
    'protoMode',
    `${block}\nreturn { ALLOWED_EXTERNAL_PATHS, ALLOWED_CBOE_BOOK_PATH, isAllowedExternalUrl, locate, pageCsp, buildDocumentCsp, serve };`
  );

  return factory(
    createHash,
    readFile,
    extname,
    join,
    ROOT_DIR,
    join(ROOT_DIR, 'electron'),
    false
  );
}

function parseCspDirectives(cspHeader) {
  assert.equal(typeof cspHeader, 'string');
  const directives = new Map();
  for (const part of cspHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const name = tokens[0];
    assert.equal(directives.has(name), false, `Duplicate CSP directive: ${name}`);
    directives.set(name, tokens.slice(1));
  }
  return directives;
}

function computeImportMapSha256(htmlText) {
  const match = htmlText.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(match, 'HTML must contain <script type="importmap">');
  const normalized = match[1].replace(/\r\n/g, '\n');
  return `'sha256-${createHash('sha256').update(normalized).digest('base64')}'`;
}

test('HTML document CSP includes CRLF-normalized importmap SHA-256 and enforces strict directives without unsafe-eval', async () => {
  const { buildDocumentCsp, serve } = loadMainSecurityHelpers();

  const pages = [
    { file: 'index.html', routes: ['/'] },
    { file: 'detached.html', routes: ['/detached', '/detached.html'] },
  ];

  for (const { file, routes } of pages) {
    const rawBuffer = readFileSync(join(ROOT_DIR, file));
    const rawText = rawBuffer.toString('utf8');
    const expectedHash = computeImportMapSha256(rawText);

    const lfText = rawText.replace(/\r\n/g, '\n');
    const crlfText = lfText.replace(/\n/g, '\r\n');
    const cspFromDisk = buildDocumentCsp(rawBuffer);
    const cspFromLf = buildDocumentCsp(Buffer.from(lfText, 'utf8'));
    const cspFromCrlf = buildDocumentCsp(Buffer.from(crlfText, 'utf8'));

    assert.equal(cspFromCrlf, cspFromLf, `${file}: CRLF must normalize to LF in importmap SHA-256 hash`);
    assert.equal(cspFromDisk, cspFromLf, `${file}: buildDocumentCsp output must match LF-normalized importmap hash`);

    for (const route of routes) {
      const response = await serve(new Request(`app://desk${route}`));
      assert.equal(response.status, 200, `${route} should respond with 200`);
      assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');

      const csp = response.headers.get('Content-Security-Policy');
      assert.equal(csp, cspFromDisk, `${route} CSP header must match buildDocumentCsp`);
      assert.equal(csp.includes("'unsafe-eval'"), false, `${route} CSP must forbid 'unsafe-eval'`);

      const directives = parseCspDirectives(csp);
      assert.deepEqual(directives.get('default-src'), ["'none'"]);
      assert.deepEqual(directives.get('script-src'), ["'self'", expectedHash]);
      assert.deepEqual(directives.get('style-src'), ["'self'", "'unsafe-inline'"]);
      assert.deepEqual(directives.get('img-src'), ["'self'", 'data:', 'blob:']);
      assert.deepEqual(directives.get('font-src'), ["'self'", 'data:']);
      assert.deepEqual(directives.get('worker-src'), ["'self'"]);
      assert.deepEqual(directives.get('connect-src'), ["'none'"]);
      assert.deepEqual(directives.get('object-src'), ["'none'"]);
      assert.deepEqual(directives.get('base-uri'), ["'none'"]);
      assert.deepEqual(directives.get('form-action'), ["'none'"]);
    }
  }

  const noImportMapCsp = buildDocumentCsp(Buffer.from('<!doctype html><html><body></body></html>', 'utf8'));
  const noImportMapDirectives = parseCspDirectives(noImportMapCsp);
  assert.deepEqual(noImportMapDirectives.get('script-src'), ["'self'"]);
  assert.equal(noImportMapCsp.includes("'unsafe-eval'"), false);
});

test('/src/study-worker.js gets isolated eval CSP and no other route receives unsafe-eval', async () => {
  const { serve } = loadMainSecurityHelpers();

  const workerRes = await serve(new Request('app://desk/src/study-worker.js'));
  assert.equal(workerRes.status, 200);
  assert.equal(workerRes.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
  assert.equal(workerRes.headers.get('X-Content-Type-Options'), 'nosniff');

  const workerCsp = workerRes.headers.get('Content-Security-Policy');
  assert.equal(
    workerCsp,
    "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'; worker-src 'none'; child-src 'none'"
  );

  const workerDirectives = parseCspDirectives(workerCsp);
  assert.deepEqual(workerDirectives.get('default-src'), ["'none'"]);
  assert.deepEqual(workerDirectives.get('script-src'), ["'self'", "'unsafe-eval'"]);
  assert.deepEqual(workerDirectives.get('connect-src'), ["'none'"]);
  assert.deepEqual(workerDirectives.get('worker-src'), ["'none'"]);
  assert.deepEqual(workerDirectives.get('child-src'), ["'none'"]);

  const nonWorkerRoutes = [
    '/',
    '/detached',
    '/detached.html',
    '/src/main.js',
    '/src/detached.js',
    '/src/style.css',
  ];

  for (const route of nonWorkerRoutes) {
    const res = await serve(new Request(`app://desk${route}`));
    assert.equal(res.status, 200, `${route} should respond with 200`);
    const csp = res.headers.get('Content-Security-Policy');
    if (csp !== null) {
      assert.equal(csp.includes("'unsafe-eval'"), false, `${route} must never receive 'unsafe-eval'`);
    }
    if (route.startsWith('/src/')) {
      assert.equal(csp, null, `${route} should not receive worker or document CSP`);
    }
  }

  const rejectedRequests = [
    new Request('app://desk/src/study-worker.mjs'),
    new Request('app://desk/src/study-worker.js/', { method: 'GET' }),
    new Request('app://other/src/study-worker.js'),
    new Request('app://desk/src/study-worker.js', { method: 'POST' }),
  ];

  for (const req of rejectedRequests) {
    const res = await serve(req);
    assert.equal(res.status, 404, `${req.method} ${req.url} must return 404`);
  }
});

test('isAllowedExternalUrl allows only exact Cboe book-viewer/book HTTPS URLs and rejects unsafe variants', () => {
  const { isAllowedExternalUrl } = loadMainSecurityHelpers();

  const allowedUrls = [
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL/',
    'https://www.cboe.com/us/equities/market_statistics/book/BRK.B/',
  ];

  for (const url of allowedUrls) {
    assert.equal(isAllowedExternalUrl(url), true, `Expected allowed URL: ${url}`);
  }

  const rejectedUrls = [
    // Non-HTTPS protocols & malformed URLs
    'http://www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'http://www.cboe.com/us/equities/market_statistics/book/AAPL',
    'ftp://www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'file:///C:/Windows/System32/cmd.exe',
    'javascript:alert(1)',
    'app://desk/',
    '',
    'not-a-valid-url',

    // Non-www.cboe.com hosts
    'https://cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'https://api.cboe.com/us/equities/market_statistics/book/AAPL',
    'https://sub.www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'https://www.cboe.com.evil.com/markets/us/equities/market-statistics/book-viewer/',
    'https://evil.com/us/equities/market_statistics/book/AAPL',

    // Explicit non-default ports
    'https://www.cboe.com:8443/markets/us/equities/market-statistics/book-viewer/',
    'https://www.cboe.com:8080/us/equities/market_statistics/book/AAPL',
    'https://www.cboe.com:80/markets/us/equities/market-statistics/book-viewer/',

    // Credentials
    'https://user@www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'https://user:pass@www.cboe.com/markets/us/equities/market-statistics/book-viewer/',
    'https://:pass@www.cboe.com/us/equities/market_statistics/book/AAPL',

    // Query strings
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/?next=https://evil.com',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL?foo=bar',

    // Hashes / fragments
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/#frag',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL#top',

    // Path traversal & disallowed paths
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/../',
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/../../admin',
    'https://www.cboe.com/us/equities/market_statistics/book/..',
    'https://www.cboe.com/us/equities/market_statistics/book/.',
    'https://www.cboe.com/us/equities/market_statistics/book/../../etc/passwd',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL/../../secret',
    'https://www.cboe.com/us/equities/market_statistics/book/AAPL/extra',
    'https://www.cboe.com/us/equities/market_statistics/book/',
    'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer',
    'https://www.cboe.com/',
  ];

  for (const url of rejectedUrls) {
    assert.equal(isAllowedExternalUrl(url), false, `Expected rejected URL: ${url}`);
  }
});
