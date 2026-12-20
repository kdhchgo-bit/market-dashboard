import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';

export const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
});

export const STUDY_WORKER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'; worker-src 'none'; child-src 'none'";

export const SVG_CSP = "default-src 'none'; frame-ancestors 'none'";

function isContainedPath(baseDir, candidate) {
  if (!baseDir || !candidate) return false;
  const base = resolve(baseDir);
  const target = resolve(candidate);
  return target === base || target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`);
}

/**
 * Create a static route locator matching the desktop app's allowed paths.
 * @param {{ root: string, here?: string, protoMode?: boolean }} options
 * @returns {(pathname: string) => string | undefined}
 */
export function createRouteLocator({ root, here, protoMode = false }) {
  const contain = (baseDir, relPath) => {
    const joined = join(baseDir, relPath);
    return isContainedPath(baseDir, joined) ? joined : undefined;
  };
  return function locate(pathname) {
    if (typeof pathname !== 'string' || pathname.includes('\0') || pathname.includes('\\') || pathname.includes('..') || /(?:%2e|%2f|%5c|%00)/i.test(pathname)) {
      return undefined;
    }
    if (pathname === '/') return protoMode ? contain(here, 'proto/index.html') : contain(root, 'index.html');
    if (pathname === '/detached' || pathname === '/detached.html') return contain(root, 'detached.html');
    if (pathname === '/favicon.ico') return contain(root, 'build/icon.ico');
    if (pathname === '/icon.png') return contain(root, 'build/icon.png');
    if (pathname === '/icon.svg') return contain(root, 'build/icon.svg');
    if (pathname === '/THIRD_PARTY_LICENSES.txt') return contain(root, 'THIRD_PARTY_LICENSES.txt');
    if (protoMode && pathname === '/proto.js') return contain(here, 'proto/proto.js');
    if (/^\/src\/[a-z][a-z\d-]*\.(js|css)$/.test(pathname)) return contain(root, pathname);
    if (/^\/src\/heatmap-pro\/[a-z][a-z\d-]*\.(js|css|html)$/.test(pathname)) return contain(root, pathname);
    if (pathname === '/vendor/pinets.mjs') return contain(root, 'node_modules/pinets/dist/pinets.min.browser.es.js');
    const chart = pathname.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
    if (chart) return contain(join(root, 'node_modules/openalgo-charts/dist'), chart[1]);
    const dom = pathname.match(/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/);
    if (dom) return contain(join(root, 'vendor/open-dom-heatmap'), dom[1]);
    const flowmapGl = pathname.match(/^\/vendor\/flowmap-gl\/((?:shaders\/)?[A-Za-z0-9_-]+\.mjs)$/);
    if (flowmapGl) return contain(join(root, 'vendor/flowmap-gl'), flowmapGl[1]);
    const oakscript = pathname.match(/^\/vendor\/oakscript\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs)$/);
    if (oakscript) return contain(join(root, 'vendor/oakscript'), oakscript[1]);
    const lwcIndicators = pathname.match(/^\/vendor\/lwc-indicators\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs)$/);
    if (lwcIndicators) return contain(join(root, 'vendor/lwc-indicators'), lwcIndicators[1]);
  };
}

/**
 * Build the Content-Security-Policy header for an HTML document, hashing any inline importmap.
 * @param {Buffer | string} body
 * @param {{ connectSrc?: string }} [options]
 * @returns {string}
 */
export function buildDocumentCsp(body, { connectSrc = "'none'" } = {}) {
  const match = body.toString().match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const hashSource = match
    ? `'sha256-${createHash('sha256').update(match[1].replace(/\r\n/g, '\n')).digest('base64')}'`
    : '';
  const scriptSrc = hashSource ? `'self' ${hashSource}` : "'self'";
  return `default-src 'none'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self'; connect-src ${connectSrc}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}
